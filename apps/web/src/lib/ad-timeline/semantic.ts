import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import type { TProjectSettings } from "@/project/types";
import { addAutoSourceAudio } from "@/timeline/audio-separation/automatic";
import { buildDefaultScene } from "@/timeline/scenes";
import type {
	SceneTracks,
	TextElement,
	TScene,
	VideoElement,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { TICKS_PER_SECOND } from "@/wasm";
import {
	semanticSubtitleText,
	validateSemanticArrangement,
	validateDistinctSemanticSources,
	type SemanticArrangement,
	type SemanticVideoVersion,
} from "../../../../../rust/ad-script/semantic-cut";
import {
	durationConflict,
	type DurationConstraint,
} from "../../../../../rust/ad-script/duration-constraint";
import {
	validateContinuousSemanticFootage,
	validateSemanticCuePlacement,
	validateSemanticReady,
} from "../../../../../rust/ad-script/semantic-timeline";
import { publishAdTimeline } from "./index";
import { checkProject } from "./media";
import {
	buildSemanticPicture,
	buildSemanticSubtitle,
	importSemanticPicture,
	semanticTick,
	type SemanticClipProvider,
} from "./semantic-elements";
import { describeScene, timelineRevision } from "./receipt";
import { nativeSegmentElements } from "./native-project-edit";
import type { AdTimelineReceipt, SemanticGenerationMarker } from "./types";

export type SemanticTimelineReceipt = Omit<AdTimelineReceipt, "generation"> & {
	generation: SemanticGenerationMarker;
	segmentElements: SemanticVideoVersion<unknown>["segmentElements"];
};

const timingTolerance = 1.5 * semanticTick;

export function readSemanticTimeline({
	scene,
	arrangement,
	operationId,
	assets = [],
	liveRevision,
}: {
	scene: TScene;
	arrangement: SemanticArrangement;
	operationId: string;
	assets?: MediaAsset[];
	liveRevision?: string;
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
		(liveRevision ?? marker.revision) !== revision ||
		scene.tracks.main.adSkuId !== arrangement.copy.skuId
	)
		throw new Error("已保存时间线的操作、编排或修订不匹配，请核对生成结果。");
	if (marker.nativeEdit)
		return { ...describeScene({ scene, assets }), revision, generation: marker,
			segmentElements: nativeSegmentElements(scene, arrangement) };
	const text = scene.tracks.overlay.flatMap((track) =>
		track.type === "text"
			? track.elements.filter(
					(element) => element.ad?.role === "subtitle" && element.ad.copyRange,
				)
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
		scene.tracks.main.elements.filter(
			(element) => element.ad?.role === "picture" && element.ad.pictureId,
		).length !== pictureCount ||
		text.length !== subtitleCount
	)
		throw new Error("已保存时间线的素材或字幕数量与编排不一致。");
	const seen = new Set<string>();
	const segmentElements = arrangement.segments.map((segment) => {
		const pictures = segment.pictures.map((picture, index) => {
			const selected = segment.selection.pictures[index];
			const element = scene.tracks.main.elements.find(
				(item) =>
					item.ad?.role === "picture" &&
					item.ad.rowId === segment.id &&
					item.ad.pictureId === picture.pictureId,
			);
			if (
				!element ||
				element.type !== "video" ||
				element.ad?.clipId !== selected.source.clipId ||
				(element.retime && element.retime.rate !== 1) ||
				seen.has(element.id)
			)
				throw new Error(
					`未能核对采用片段 ${picture.pictureId} 的实际时间线元素。`,
				);
			const asset = assets.find(({ id }) => id === element.mediaId);
			if (
				asset &&
				(asset.adSource?.sourceAssetId !== selected.source.assetId ||
					asset.adSource?.skuId !== selected.source.skuId ||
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
					({ frameAtSec, playbackRole }) => playbackRole !== "reference" &&
						(frameAtSec < sourceIn - semanticTick || frameAtSec >= sourceOut),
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
					semanticSubtitleText(arrangement.copy, card)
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
				...(card.text !== undefined && { text: card.text }),
				...(card.timing && { timing: card.timing }),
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
			segments: segmentElements[index].pictures.flatMap(
				({ elementId, source }) => {
					const actualPicture = shot?.segments.find(
						(element) => element.elementId === elementId,
					);
					return actualPicture
						? [{ ...actualPicture, sourceName: source.sourceName }]
						: [];
				},
			),
			subtitles: segmentElements[index].subtitles.map(
				(card) => ({
					elementId: card.elementId,
					text: semanticSubtitleText(arrangement.copy, card),
					start: card.timeline.startSec,
					duration: card.timeline.endSec - card.timeline.startSec,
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
		...(actual.sourceAudioWarnings && { sourceAudioWarnings: actual.sourceAudioWarnings }),
	};
}

interface GenerateSemanticTimelineInput extends Omit<
	SemanticClipProvider,
	"projectId" | "updateProjectFrameRate"
> {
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
	title?: string;
	audioTracks?: SceneTracks["audio"];
	beforePublish?: () => void | Promise<void>;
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
	return runSemanticSceneOperation({
		editor,
		projectId: arrangement.projectId,
		sceneId,
		operationId,
		execute: () => writeSemanticTimeline(input),
	});
}

export function runSemanticSceneOperation({
	editor,
	projectId,
	sceneId,
	operationId,
	execute,
}: {
	editor: EditorCore;
	projectId: string;
	sceneId: string;
	operationId: string;
	execute: () => Promise<SemanticTimelineReceipt>;
}): Promise<SemanticTimelineReceipt> {
	checkProject({ editor, projectId });
	const key = JSON.stringify([projectId, sceneId]);
	const existing = pending.get(key);
	if (existing) {
		if (existing.operationId !== operationId)
			throw new Error("该场景正在由另一项操作写入。");
		return existing.job;
	}
	const job = execute().finally(() => pending.delete(key));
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
	beforePublish,
	signal,
	resolveClip,
}: GenerateSemanticTimelineInput) {
	signal?.throwIfAborted();
	validateSemanticArrangement(arrangement);
	validateDistinctSemanticSources(arrangement.segments.map(({ selection }) => selection));
	validateContinuousSemanticFootage(arrangement);
	validateSemanticCuePlacement(arrangement);
	validateSemanticReady({
		...arrangement,
		selections: arrangement.segments.map(({ selection }) => selection),
	});
	const { projectId, copy } = arrangement;
	const endSec = Math.max(
		arrangement.segments.at(-1)!.timeline.endSec,
		...audioTracks.flatMap(({ elements }) =>
			elements.map(
				({ startTime, duration }) => (startTime + duration) / TICKS_PER_SECOND,
			),
		),
	);
	const conflict = durationConflict(
		[{ duration: endSec }],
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
	const provider = {
		editor,
		projectId,
		mediaTaskId,
		excludedAssetIds,
		signal,
		resolveClip,
	};
	for (const segment of arrangement.segments) {
		for (const [index, placement] of segment.pictures.entries()) {
			const picture = segment.selection.pictures[index];
			const { asset, tags } = await importSemanticPicture({
				provider,
				picture,
			});
			pictures.push(
				buildSemanticPicture({
					picture,
					rowId: segment.id,
					timeline: placement.timeline,
					asset,
					tags,
				}),
			);
		}
		for (const card of segment.subtitles)
			subtitles.push(
				buildSemanticSubtitle({
					card,
					content: semanticSubtitleText(copy, card),
					rowId: segment.id,
					canvas,
				}),
			);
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
	scene.tracks = addAutoSourceAudio({
		tracks: scene.tracks, videoIds: pictures.map(({ id }) => id), assets: editor.media.getAssets(),
	});
	await beforePublish?.();
	return publishSemanticScene({
		editor,
		scene,
		arrangement,
		operationId,
		settings,
	});
}

export async function publishSemanticScene({
	editor,
	scene,
	arrangement,
	operationId,
	settings,
	nativeEdit,
}: {
	editor: EditorCore;
	scene: TScene;
	arrangement: SemanticArrangement;
	operationId: string;
	settings: TProjectSettings;
	nativeEdit?: true;
}) {
	const { projectId, taskId, copy } = arrangement;
	const revision = timelineRevision(scene.tracks);
	scene.tracks = {
		...scene.tracks,
		main: {
			...scene.tracks.main,
			adSemanticGeneration: {
				projectId,
				taskId,
				copyRevision: copy.revision,
				arrangementRevision: arrangement.revision,
				operationId,
				revision,
				settings,
				...(nativeEdit && { nativeEdit }),
			},
		},
	};
	const receipt = readSemanticTimeline({
		scene,
		arrangement,
		operationId,
		assets: editor.media.getAssets(),
	});
	await publishAdTimeline({ editor, scene, seek: 0 });
	return receipt;
}
