import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import type { TScene } from "@/timeline/types";
import { getElementVolume, isElementMuted } from "@/timeline/audio-state";
import { TICKS_PER_SECOND } from "@/wasm";
import { storageService } from "@/services/storage/service";
import { describeScene } from "@/lib/ad-timeline/receipt";
import type { ToolOutcome } from "@/lib/ad-runtime/host";
import { parseTimelineReadInput, projectSavedTimeline, type SourceAvailability } from "../../../../../../rust/ad-script/timeline-read";
import type { SemanticLocation } from "../../../../../../rust/ad-script/semantic-edit-request";
import { locateSemanticPictureEdit } from "../../../../../../rust/ad-script/semantic-picture-edit";
import { api, ApiError } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import {
	readLatestSemanticVersion,
	readSemanticVersion,
	type SavedSemanticVersion,
	type SemanticCard,
} from "./semantic-ledger";

type SavedRead = ReturnType<typeof projectSavedTimeline>;
type SavedPicture = SavedRead["segments"][number]["pictures"][number];
type ReadPicture = SavedPicture & { sourceAvailability: SourceAvailability };
type SavedReceipt = Omit<SavedRead, "segments"> & {
	locatedByManuscript?: boolean;
	audioTracks: ReturnType<typeof readAudioTracks>;
	segments: (Omit<SavedRead["segments"][number], "pictures"> & {
		pictures: ReadPicture[];
	})[];
};

type ReadValue = string | SavedReceipt | {
	kind: "available-versions";
	projectId: string;
	tasks: { taskId: string; versions: { number: number; sceneId: string }[] }[];
} | {
	kind: "live-timeline";
	projectId: string;
	taskId?: string;
	sceneId: string;
	name: string;
	revision: string;
	shots: ReturnType<typeof describeScene>["shots"];
	audioTracks: ReturnType<typeof readAudioTracks>;
} | {
	id: string;
	name: string;
	updatedAt: TScene["updatedAt"];
	tracks: TScene["tracks"];
};

type ReadOptions = {
	projectId: string;
	input: Record<string, unknown>;
	editor?: EditorCore;
	cards?: readonly SemanticCard[];
	allowedTaskId?: string;
	signal?: AbortSignal;
	location?: SemanticLocation;
};

type SceneReader = {
	scenes: TScene[];
	active?: TScene | null;
	assets: () => Promise<MediaAsset[]>;
};

interface TimelineReader {
	sceneReader: () => Promise<SceneReader | undefined>;
	version: typeof readSemanticVersion;
	latest: typeof readLatestSemanticVersion;
	source: (assetId: string) => Promise<SourceAvailability>;
}

export async function readWorkbenchTimeline(options: ReadOptions): Promise<ToolOutcome<ReadValue>> {
	const { editor, projectId, signal } = options;
	return resolveWorkbenchTimeline(options, {
		sceneReader: async () => {
			if (editor?.project.getActiveOrNull()?.metadata.id === projectId)
				return {
					scenes: editor.scenes.getScenes(),
					active: editor.scenes.getActiveSceneOrNull(),
					assets: async () => editor.media.getAssets(),
				};
			const project = (await storageService.loadProject({ id: projectId }))?.project;
			if (!project) return;
			return {
				scenes: project.scenes,
				active: project.scenes.find(({ id }) => id === project.currentSceneId),
				assets: () => storageService.loadAllMediaAssets({ projectId }),
			};
		},
		version: readSemanticVersion,
		latest: readLatestSemanticVersion,
		source: (assetId) => originalAvailability({ projectId, assetId, signal }),
	});
}

export async function resolveWorkbenchTimeline({ projectId, input, cards = [], allowedTaskId, location, signal }: ReadOptions, reader: TimelineReader): Promise<ToolOutcome<ReadValue>> {
	const fail = (value: string): ToolOutcome<string> => ({ result: "error", value });
	const request = parseTimelineReadInput(input);
	if (!request || request.projectId !== projectId) return fail("时间线读取范围与本次项目不符，或指定的版本无效。");
	signal?.throwIfAborted();
	if (request.selector === undefined) {
		const scene = (await reader.sceneReader())?.scenes.find(({ id }) => id === request.sceneId);
		signal?.throwIfAborted();
		if (!scene) return fail("场景不属于此项目。");
		const { id, name, updatedAt, tracks } = scene;
		return { result: "success", value: { id, name, updatedAt, tracks } };
	}
	const scoped = allowedTaskId ? cards.filter(({ taskId }) => taskId === allowedTaskId) : cards;
	const tasks = new Set(scoped.map(({ taskId }) => taskId));
	if (allowedTaskId) tasks.add(allowedTaskId);
	const { taskId } = request;
	if (taskId && !tasks.has(taskId)) return fail("该制作任务不属于当前查询范围。");
	if (request.selector === "available") {
		const values = [...tasks].filter((id) => !taskId || id === taskId);
		return {
			result: values.length ? "success" : "empty",
			value: {
				kind: "available-versions",
				projectId,
				tasks: values.map((id) => ({
					taskId: id,
					versions: scoped.filter((card) => card.taskId === id)
						.map(({ number, sceneId }) => ({ number, sceneId }))
						.sort((a, b) => a.number - b.number),
				})),
			},
		};
	}
	if (request.selector === "live") {
		const liveReader = await reader.sceneReader();
		const scene = liveReader?.active;
		if (!liveReader || !scene) return fail("当前项目没有可读的工作轨道。");
		const marker = scene.tracks.main.adSemanticGeneration;
		const card = scoped.find((entry) => entry.sceneId === scene.id);
		if (allowedTaskId && marker?.taskId !== allowedTaskId && card?.taskId !== allowedTaskId)
			return fail("当前工作轨道不属于该制作任务。请先打开该任务的场景。");
		if (taskId && marker?.taskId !== taskId && card?.taskId !== taskId)
			return fail("当前工作轨道不属于该制作任务。请先打开该任务的场景。");
		const assets = await liveReader.assets();
		signal?.throwIfAborted();
		const { shots, revision } = describeScene({ scene, assets });
		return {
			result: "success",
			value: { kind: "live-timeline", projectId, taskId: taskId ?? marker?.taskId ?? card?.taskId, sceneId: scene.id, name: scene.name, revision, shots, audioTracks: readAudioTracks(scene) },
		};
	}
	if (!taskId) return fail("请指定制作任务。");
	let version: SavedSemanticVersion | undefined;
	let expected: number | undefined;
	if (request.selector === "current") {
		const active = (await reader.sceneReader())?.active;
		expected = scoped.find((card) => card.sceneId === active?.id && card.taskId === taskId)?.number;
		if (expected === undefined) return fail("当前未打开该任务的保存版。请指定保存版号或查询工作轨道。");
	} else if (request.selector === "version") expected = request.version;
	version = expected === undefined
		? await reader.latest({ projectId, taskId })
		: await reader.version({ projectId, taskId, number: expected });
	signal?.throwIfAborted();
	if (!version || version.arrangement.projectId !== projectId || version.arrangement.taskId !== taskId ||
		(version.snapshot.scene.id !== version.sceneId) || (expected !== undefined && version.number !== expected))
		return fail(expected === undefined ? "该制作任务找不到已保存的视频版本。" : `该制作任务找不到 V${expected}。`);
	const snapshot = projectSavedTimeline(version);
	const selected = location && new Set(locateSemanticPictureEdit({
		version,
		kind: "replace",
		query: location.query,
		atSec: location.atSec,
		segmentId: location.segmentNumber === undefined
			? undefined : version.arrangement.segments[location.segmentNumber - 1]?.id ?? "unavailable-segment",
	}).flatMap((entry) => entry.kind === "replace" ? [entry.elementId] : []));
	// The stored manuscript can identify a segment even when the picture's
	// evidence description uses a different wording. Keep that fallback to a
	// unique segment with one actual picture and no competing time selector.
	const phrase = location?.query?.trim();
	let locatedByManuscript = false;
	if (!selected?.size && selected && phrase && phrase.length >= 2 &&
		location?.atSec === undefined && location?.segmentNumber === undefined) {
		const matches = snapshot.segments.filter(({ text }) => text.includes(phrase));
		if (matches.length === 1 && matches[0].pictures.length === 1 && !matches[0].gaps.length) {
			selected.add(matches[0].pictures[0].elementId);
			locatedByManuscript = true;
		}
	}
	const segments = selected ? snapshot.segments.map((segment) => ({
		...segment,
		pictures: segment.pictures.filter(({ elementId }) => selected.has(elementId)),
	})) : snapshot.segments;
	const ids = [...new Set(segments.flatMap(({ pictures }) => pictures.map(({ assetId }) => assetId)))];
	const availability = new Map<string, SourceAvailability>();
	for (let start = 0; start < ids.length; start += 4) {
		const states = await Promise.all(ids.slice(start, start + 4).map(async (id) => [id, await reader.source(id)] as const));
		signal?.throwIfAborted();
		for (const [id, state] of states) availability.set(id, state);
	}
	return {
		result: [...availability.values()].some((state) => state !== "available") ? "partial" : "success",
		value: {
			...snapshot,
			audioTracks: readAudioTracks(version.snapshot.scene),
			...(locatedByManuscript && { locatedByManuscript: true }),
			segments: segments.map((segment) => ({
				...segment,
				pictures: segment.pictures.map((picture) => ({
					...picture,
					sourceAvailability: availability.get(picture.assetId) ?? "unknown",
				})),
			})),
		},
	};
}

function readAudioTracks(scene: TScene) {
	return scene.tracks.audio.map(track => ({
		trackId: track.id,
		name: track.name,
		muted: track.muted,
		clips: track.elements.map(element => ({
			elementId: element.id,
			name: element.name,
			sourceType: element.sourceType,
			...(element.sourceType === "upload" && {
				mediaId: element.mediaId,
				...(element.sourceVideoElementId && { sourceVideoElementId: element.sourceVideoElementId }),
			}),
			startSec: element.startTime / TICKS_PER_SECOND,
			durationSec: element.duration / TICKS_PER_SECOND,
			trimStartSec: element.trimStart / TICKS_PER_SECOND,
			trimEndSec: element.trimEnd / TICKS_PER_SECOND,
			speed: element.retime?.rate ?? 1,
			muted: isElementMuted({ element }),
			volumeDb: getElementVolume({ element }),
		})),
	}));
}

async function originalAvailability({ projectId, assetId, signal }: { projectId: string; assetId: string; signal?: AbortSignal }): Promise<SourceAvailability> {
	try {
		const asset = await api.command<Asset>({ projectId, name: "asset_get", input: { assetId }, signal });
		if (asset.assetId !== assetId || !asset.mediaRef) return "unknown";
		const url = api.mediaUrl(asset.mediaRef) + "&projectId=" + encodeURIComponent(projectId);
		const response = await fetch(url, { method: "HEAD", cache: "no-store", signal });
		if (response.status === 404 || response.status === 403) return "unavailable";
		return response.ok ? "available" : "unknown";
	} catch (error) {
		signal?.throwIfAborted();
		if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return "unavailable";
		return "unknown";
	}
}
