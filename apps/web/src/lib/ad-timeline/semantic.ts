import { api } from "@/components/editor/ad-library/client";
import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import {
	buildElementFromMedia,
	buildTextElement,
} from "@/timeline/element-utils";
import { buildDefaultScene } from "@/timeline/scenes";
import type {
	SceneTracks,
	TextElement,
	TScene,
	VideoElement,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { mediaTimeFromSeconds, roundMediaTime, TICKS_PER_SECOND } from "@/wasm";
import {
	validateSemanticArrangement,
	type SemanticArrangement,
	type SemanticVideoVersion,
	type VerifiedPicture,
} from "../../../../../rust/ad-script/semantic-cut";
import {
	durationConflict,
	type DurationConstraint,
} from "../../../../../rust/ad-script/duration-constraint";
import { validateSemanticReady } from "../../../../../rust/ad-script/semantic-timeline";
import { publishAdTimeline } from "./index";
import { checkProject, importAdClip } from "./media";
import { describeScene, timelineRevision } from "./receipt";
import type {
	AdTimelineClip,
	AdTimelineReceipt,
	SemanticGenerationMarker,
} from "./types";

export type SemanticTimelineReceipt = Omit<AdTimelineReceipt, "generation"> & {
	generation: SemanticGenerationMarker;
	segmentElements: SemanticVideoVersion<unknown>["segmentElements"];
};

const tick = 1 / TICKS_PER_SECOND;
const timingTolerance = 1.5 * tick;
const mediaTime = (seconds: number) => mediaTimeFromSeconds({ seconds });

export function readSemanticTimeline({
	scene,
	arrangement,
	operationId,
	assets = [],
}: {
	scene: TScene;
	arrangement: SemanticArrangement;
	operationId: string;
	assets?: MediaAsset[];
}): SemanticTimelineReceipt {
	const marker = scene.tracks.main.adSemanticGeneration;
	const revision = timelineRevision(scene.tracks);
	if (
		!marker ||
		marker.projectId !== arrangement.projectId ||
		marker.taskId !== arrangement.taskId ||
		marker.copyRevision !== arrangement.copy.revision ||
		marker.arrangementRevision !== arrangement.revision ||
		marker.operationId !== operationId ||
		marker.revision !== revision ||
		scene.tracks.main.adSkuId !== arrangement.copy.skuId
	)
		throw new Error("已保存时间线的操作、编排或修订不匹配，请核对生成结果。");
	const text = scene.tracks.overlay.flatMap((track) =>
		track.type === "text"
			? track.elements.filter((element) => element.ad?.role === "subtitle")
			: [],
	);
	const pictureCount = arrangement.segments.reduce(
		(sum, segment) => sum + segment.pictures.length,
		0,
	);
	const subtitleCount = arrangement.segments.reduce(
		(sum, segment) => sum + segment.subtitles.length,
		0,
	);
	if (
		scene.tracks.main.elements.length !== pictureCount ||
		text.length !== subtitleCount
	)
		throw new Error("已保存时间线的素材或字幕数量与编排不一致。");
	const seen = new Set<string>();
	const segmentElements = arrangement.segments.map((segment) => {
		const pictures = segment.pictures.map((picture, index) => {
			const selected = segment.selection.pictures[index];
			const element = scene.tracks.main.elements.find(
				(item) =>
					item.ad?.rowId === segment.id &&
					item.ad.pictureId === picture.pictureId,
			);
			if (
				!element ||
				element.type !== "video" ||
				element.ad?.clipId !== selected.source.clipId ||
				seen.has(element.id)
			)
				throw new Error(
					`未能核对采用片段 ${picture.pictureId} 的实际时间线元素。`,
				);
			const asset = assets.find(({ id }) => id === element.mediaId);
			if (
				asset &&
				(asset.adSource?.sourceAssetId !== selected.source.assetId ||
					asset.adSource?.offset !== 0)
			)
				throw new Error(
					`采用片段 ${picture.pictureId} 的实际原片身份与编排不一致。`,
				);
			const sourceIn = element.trimStart / TICKS_PER_SECOND;
			const sourceOut =
				(element.trimStart + element.duration) / TICKS_PER_SECOND;
			const startSec = element.startTime / TICKS_PER_SECOND;
			const endSec = (element.startTime + element.duration) / TICKS_PER_SECOND;
			if (
				Math.abs(sourceIn - selected.source.sourceIn) > timingTolerance ||
				Math.abs(sourceOut - selected.source.sourceOut) > timingTolerance ||
				Math.abs(startSec - picture.timeline.startSec) > timingTolerance ||
				Math.abs(endSec - picture.timeline.endSec) > timingTolerance ||
				selected.evidence.some(
					({ frameAtSec }) =>
						frameAtSec < sourceIn - tick || frameAtSec >= sourceOut,
				)
			)
				throw new Error(
					`采用片段 ${picture.pictureId} 的实际区间无效或遗漏证据。`,
				);
			seen.add(element.id);
			return {
				pictureId: picture.pictureId,
				elementId: element.id,
				source: { ...selected.source, sourceIn, sourceOut },
				timeline: { startSec, endSec },
			};
		});
		const subtitles = segment.subtitles.map((card) => {
			const element = text.find(
				(item) =>
					item.ad?.rowId === segment.id &&
					item.ad.copyRange?.start === card.range.start &&
					item.ad.copyRange.end === card.range.end,
			);
			if (
				!element ||
				seen.has(element.id) ||
				element.params.content !==
					arrangement.copy.text.slice(card.range.start, card.range.end)
			)
				throw new Error(`未能核对文案段 ${segment.id} 的实际字幕原文。`);
			const startSec = element.startTime / TICKS_PER_SECOND;
			const endSec = (element.startTime + element.duration) / TICKS_PER_SECOND;
			if (
				Math.abs(startSec - card.timeline.startSec) > timingTolerance ||
				Math.abs(endSec - card.timeline.endSec) > timingTolerance
			)
				throw new Error(`文案段 ${segment.id} 的字幕时间线位置已变化。`);
			seen.add(element.id);
			return {
				range: card.range,
				timeline: { startSec, endSec },
				elementId: element.id,
			};
		});
		return { segmentId: segment.id, pictures, subtitles };
	});
	const actual = describeScene({ scene, assets });
	const shots = arrangement.segments.map((segment, index) => {
		const shot = actual.shots.find(({ id }) => id === segment.id);
		return {
			id: segment.id,
			start: segment.timeline.startSec,
			duration: segment.timeline.endSec - segment.timeline.startSec,
			gap: !segment.pictures.length,
			queryFailed: false,
			segments:
				shot?.segments.map((el, i) => ({
					...el,
					sourceName: segment.selection.pictures[i].source.sourceName,
				})) ?? [],
			subtitles: segmentElements[index].subtitles.map(
				({ elementId, range, timeline }) => ({
					elementId,
					text: arrangement.copy.text.slice(range.start, range.end),
					start: timeline.startSec,
					duration: timeline.endSec - timeline.startSec,
				}),
			),
		};
	});
	return {
		sceneId: scene.id,
		revision,
		generation: marker,
		segmentElements,
		shots,
	};
}

interface GenerateSemanticTimelineInput {
	editor: EditorCore;
	sceneId: string;
	operationId: string;
	arrangement: SemanticArrangement;
	expected: {
		projectId: string;
		taskId: string;
		copyRevision: number;
		arrangementRevision: number;
		durationConstraint?: DurationConstraint;
	};
	mediaTaskId: string;
	excludedAssetIds?: string[];
	title?: string;
	audioTracks?: SceneTracks["audio"];
	signal?: AbortSignal;
	resolveClip?: (picture: VerifiedPicture) => Promise<AdTimelineClip>;
}

const pending = new Map<
	string,
	{ operationId: string; job: Promise<SemanticTimelineReceipt> }
>();

export async function generateSemanticTimeline(
	input: GenerateSemanticTimelineInput,
): Promise<SemanticTimelineReceipt> {
	const { editor, sceneId, operationId, arrangement, expected } = input;
	if (
		!sceneId ||
		!operationId ||
		arrangement.projectId !== expected.projectId ||
		arrangement.taskId !== expected.taskId ||
		arrangement.copy.revision !== expected.copyRevision ||
		arrangement.revision !== expected.arrangementRevision
	)
		throw new Error("文案直剪的项目、任务或编排修订已改变，请重新核对。");
	checkProject({ editor, projectId: arrangement.projectId });
	const key = JSON.stringify([arrangement.projectId, sceneId]);
	const existing = pending.get(key);
	if (existing) {
		if (existing.operationId !== operationId)
			throw new Error("该场景正在由另一项操作写入。");
		return existing.job;
	}
	const job = writeSemanticTimeline(input).finally(() => pending.delete(key));
	pending.set(key, { operationId, job });
	return job;
}

async function writeSemanticTimeline({
	editor,
	sceneId,
	operationId,
	arrangement,
	expected,
	mediaTaskId,
	excludedAssetIds = [],
	title,
	audioTracks = [],
	signal,
	resolveClip,
}: GenerateSemanticTimelineInput) {
	signal?.throwIfAborted();
	validateSemanticArrangement(arrangement);
	validateSemanticReady({
		...arrangement,
		selections: arrangement.segments.map(({ selection }) => selection),
	});
	const { projectId, copy } = arrangement;
	const conflict = durationConflict(
		[{ duration: arrangement.segments.at(-1)!.timeline.endSec }],
		expected.durationConstraint,
	);
	if (conflict) throw new Error(conflict);
	const previous = editor.scenes
		.getScenes()
		.find((scene) => scene.id === sceneId);
	if (previous)
		return readSemanticTimeline({
			scene: previous,
			arrangement,
			operationId,
			assets: editor.media.getAssets(),
		});
	const aligned = arrangement.segments.every(
		(segment) => segment.timeline.basis === "audio-aligned",
	);
	if (
		aligned !== audioTracks.some((track) => track.elements.length > 0) ||
		(!aligned &&
			arrangement.segments.some(
				(segment) => segment.timeline.basis === "audio-aligned",
			))
	)
		throw new Error("当前编排的配音时间窗与实际音轨不一致。");
	const settings = structuredClone(editor.project.getActive().settings);
	const canvas = settings.canvasSize;
	const pictures: VideoElement[] = [];
	const subtitles: TextElement[] = [];
	for (const segment of arrangement.segments) {
		for (const [index, planned] of segment.pictures.entries()) {
			const picture = segment.selection.pictures[index];
			const { source } = picture;
			const clip = resolveClip
				? await resolveClip(picture)
				: (
						await api.command<{ clip: AdTimelineClip }>({
							projectId,
							name: "inspect_semantic_picture",
							input: {
								taskId: mediaTaskId,
								skuId: copy.skuId,
								excludedAssetIds,
								source,
							},
							signal,
						})
					).clip;
			if (
				!clip ||
				clip.outputKind !== "clip_index" ||
				!clip.sourceUrl ||
				clip.id !== source.clipId ||
				clip.skuId !== source.skuId ||
				clip.sourceAssetId !== source.assetId ||
				clip.sourceIn !== source.sourceIn ||
				clip.sourceOut !== source.sourceOut
			)
				throw new Error(`采用片段 ${picture.id} 的原片、时码或规格已改变。`);
			const asset = await importAdClip({ editor, projectId, clip, signal });
			if (
				asset.adSource?.offset !== 0 ||
				asset.adSource.sourceAssetId !== source.assetId ||
				!asset.duration
			)
				throw new Error(`未能核对「${source.sourceName}」的完整已导入原片。`);
			const sourceDuration = mediaTime(asset.duration);
			const trimStart = mediaTime(source.sourceIn);
			const startTime = mediaTime(planned.timeline.startSec);
			const duration = roundMediaTime({
				time: mediaTime(planned.timeline.endSec) - startTime,
			});
			const trimEnd = roundMediaTime({
				time: sourceDuration - trimStart - duration,
			});
			if (
				duration <= 0 ||
				trimEnd < 0 ||
				picture.evidence.some(
					({ frameAtSec }) =>
						frameAtSec < trimStart / TICKS_PER_SECOND - tick ||
						frameAtSec >= (trimStart + duration) / TICKS_PER_SECOND,
				)
			)
				throw new Error(
					`「${source.sourceName}」的可解码区间无法保留采用片段及证据。`,
				);
			const base = buildElementFromMedia({
				mediaId: asset.id,
				mediaType: "video",
				name: picture.description,
				duration: sourceDuration,
				startTime,
			});
			if (base.type !== "video") throw new Error("视频轨元素无效。");
			pictures.push({
				...base,
				id: generateUUID(),
				trimStart,
				trimEnd,
				duration,
				ad: {
					role: "picture",
					rowId: segment.id,
					pictureId: picture.id,
					clipId: clip.id,
					tags: clip.tags,
				},
			});
		}
		for (const { range, timeline } of segment.subtitles) {
			const content = copy.text.slice(range.start, range.end);
			const startTime = mediaTime(timeline.startSec);
			const duration = roundMediaTime({
				time: mediaTime(timeline.endSec) - startTime,
			});
			if (duration <= 0)
				throw new Error(`文案段 ${segment.id} 的字幕时间窗过短。`);
			const subtitle = buildTextElement({
				startTime,
				raw: {
					name: `字幕 · ${content}`,
					duration,
					params: {
						content,
						fontSize: Math.min(4.5, (canvas.width / canvas.height) * 6.2),
						fontFamily: "Arial",
						color: "#ffffff",
						fontWeight: "bold",
						"background.enabled": true,
						"background.color": "#151515",
						"transform.positionY": canvas.height * 0.31,
					},
				},
			});
			if (subtitle.type !== "text") throw new Error("字幕轨元素无效。");
			subtitles.push({
				...subtitle,
				id: generateUUID(),
				ad: { role: "subtitle", rowId: segment.id, copyRange: range },
			});
		}
	}
	signal?.throwIfAborted();
	checkProject({ editor, projectId });
	const late = editor.scenes.getScenes().find((scene) => scene.id === sceneId);
	if (late)
		return readSemanticTimeline({
			scene: late,
			arrangement,
			operationId,
			assets: editor.media.getAssets(),
		});
	const scene = buildDefaultScene({ name: title || "文案直剪", isMain: false });
	scene.id = sceneId;
	scene.tracks.main = {
		...scene.tracks.main,
		adSkuId: copy.skuId,
		elements: pictures,
	};
	scene.tracks.overlay = [
		{
			id: generateUUID(),
			name: "广告字幕",
			type: "text",
			hidden: false,
			elements: subtitles,
		},
	];
	scene.tracks.audio = audioTracks;
	const revision = timelineRevision(scene.tracks);
	scene.tracks = {
		...scene.tracks,
		main: {
			...scene.tracks.main,
			adSemanticGeneration: {
				projectId,
				taskId: arrangement.taskId,
				copyRevision: copy.revision,
				arrangementRevision: arrangement.revision,
				operationId,
				revision,
				settings,
			},
		},
	};
	const assets = editor.media.getAssets();
	const receipt = readSemanticTimeline({
		scene,
		arrangement,
		operationId,
		assets,
	});
	await publishAdTimeline({ editor, scene, seek: 0 });
	return receipt;
}
