import type { EditorCore } from "@/core";
import { addAutoSourceAudio, prepareAutoSourceAudio, replaceNarrationTracks } from "@/timeline/audio-separation/automatic";
import type { TProjectSettings } from "@/project/types";
import type {
	SceneTracks,
	TextElement,
	TextTrack,
	TScene,
	VideoElement,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { TICKS_PER_SECOND } from "@/wasm";
import {
	durationConflict,
	type DurationConstraint,
} from "../../../../../rust/ad-script/duration-constraint";
import {
	SEMANTIC_CUT_FORMAT,
	semanticSubtitleText,
	validateSemanticArrangement,
	validateDistinctSemanticSources,
	type SemanticArrangement,
	type SemanticVideoVersion,
	type TimelineWindow,
	type VerifiedPicture,
} from "../../../../../rust/ad-script/semantic-cut";
import {
	validateContinuousSemanticFootage,
	validateSemanticCuePlacement,
	validateSemanticReady,
} from "../../../../../rust/ad-script/semantic-timeline";
import { canonical } from "../../../../../rust/ad-script/tool-registry";
import { canvasSceneIds, sameRenderSettings } from "./index";
import { checkProject } from "./media";
import { timelineRevision } from "./receipt";
import { applyNativeEditPatch, NativeEditConflict, nativeWindow, verifyNativeEditTarget, type NativeEditPatch, type NativeEditTarget } from "./native-project-edit";
import {
	buildSemanticPicture,
	buildSemanticSubtitle,
	importSemanticPicture,
	availableSemanticMedia,
	mediaTime,
	type SemanticClipProvider,
} from "./semantic-elements";
import {
	publishSemanticScene,
	readSemanticTimeline,
	runSemanticSceneOperation,
} from "./semantic";

type SavedVersion = SemanticVideoVersion<{
	scene: TScene;
	settings: TProjectSettings;
}>;
type RevisionScope =
	| {
			kind: "picture";
			segmentId: string;
			elementId?: string;
			segmentPictureIds?: string[];
			expandedEndSec?: number;
	  }
	| { kind: "subtitle"; segmentId: string }
	| { kind: "copy"; segmentIds: string[] };

interface PublishRevision extends Omit<
	SemanticClipProvider,
	"projectId" | "updateProjectFrameRate"
> {
	baseline: { sceneId: string; revision: string };
	correction?: { verify: () => Promise<void>; audioTracks?: SceneTracks["audio"] };
	source: SavedVersion;
	reference?: SavedVersion;
	arrangement: SemanticArrangement;
	sceneId: string;
	operationId: string;
	kind?: "edit" | "restore";
	scope?: RevisionScope;
	durationConstraint?: DurationConstraint;
	authorizedSettingsScenes?: string[];
	title?: string;
	nativeEdit?: {
		target?: NativeEditTarget;
		patch?: NativeEditPatch;
		text?: string;
		verify?: () => Promise<void>;
		record: (patch: NativeEditPatch) => Promise<void>;
	};
}

export async function publishSemanticRevision(input: PublishRevision) {
	const {
		editor,
		sceneId,
		operationId,
		arrangement,
		baseline,
		source,
		kind = "edit",
		reference,
	} = input;
	if (
		!sceneId ||
		!operationId ||
		!baseline.sceneId ||
		!baseline.revision ||
		sceneId === baseline.sceneId ||
		sceneId === source.sceneId ||
		(kind === "edit" && source.sceneId !== baseline.sceneId)
	)
		throw new Error("视频修改须绑定当前版本并保存到独立场景。");
	for (const version of reference ? [source, reference] : [source]) {
		if (
			version.format !== SEMANTIC_CUT_FORMAT ||
			version.arrangement.projectId !== arrangement.projectId ||
			version.arrangement.taskId !== arrangement.taskId ||
			version.arrangement.copy.skuId !== arrangement.copy.skuId
		)
			throw new Error("引用的视频版本不属于当前项目、任务或规格。");
	}
	return runSemanticSceneOperation({
		editor,
		projectId: arrangement.projectId,
		sceneId,
		operationId,
		execute: () => writeSemanticRevision(input),
	});
}

function verifiedSnapshot(source: SavedVersion) {
	const scene = source.snapshot.scene;
	const actual = readSemanticTimeline({
		scene,
		arrangement: source.arrangement,
		operationId: source.operationId,
	});
	if (
		scene.id !== source.sceneId ||
		actual.revision !== source.revision ||
		canonical(actual.segmentElements) !== canonical(source.segmentElements)
	)
		throw new Error("历史版本记录与保存的时间线快照不一致。");
	return actual;
}

function compareSource({
	before,
	after,
}: {
	before: VerifiedPicture["source"];
	after: VerifiedPicture["source"];
}) {
	return canonical(before) === canonical(after);
}

function compareWindow({
	before,
	after,
}: {
	before: TimelineWindow;
	after: TimelineWindow;
}) {
	return (
		mediaTime(before.startSec) === mediaTime(after.startSec) &&
		mediaTime(before.endSec) === mediaTime(after.endSec)
	);
}

export function semanticPictureExpansionImpact({
	scene,
	elementId,
	window,
}: {
	scene: TScene;
	elementId: string;
	window: TimelineWindow;
}) {
	const { main, overlay, audio } = scene.tracks;
	const addedStart = mediaTime(window.startSec);
	const addedEnd = mediaTime(window.endSec);
	return [main, ...overlay, ...audio].flatMap((track) =>
		track.elements.flatMap((element) => {
			const { id, name, startTime, duration, type } = element;
			const endTime = startTime + duration;
			if (id === elementId || startTime >= addedEnd || endTime <= addedStart)
				return [];
			return [
				{
					main: track === main,
					type: type === "text" ? "字幕" : type === "audio" ? "音轨" : "画面",
					name,
					timeline: {
						startSec: startTime / TICKS_PER_SECOND,
						endSec: endTime / TICKS_PER_SECOND,
					},
				},
			];
		}),
	);
}

function appliedScope({
	source,
	arrangement,
	scope,
	live,
}: Pick<PublishRevision, "source" | "arrangement" | "scope"> & {
	live: TScene;
}) {
	if (!scope) return;
	const previous = source.arrangement;
	const affected = new Set(
		scope.kind === "copy" ? scope.segmentIds : [scope.segmentId],
	);
	if (
		!affected.size ||
		[...affected].some(
			(id) => !previous.segments.some((segment) => segment.id === id),
		)
	)
		throw new Error("此次调整的文案段已变化，请重新确认。");
	for (const segment of previous.segments) {
		const next = arrangement.segments.find(({ id }) => id === segment.id);
		if (
			!next ||
			!compareWindow({ before: segment.timeline, after: next.timeline }) ||
			segment.timeline.basis !== next.timeline.basis
		)
			throw new Error("调整会移动文案段时间窗，请核对影响范围后再执行。");
		const before = {
			text: segment.text,
			pictures: segment.pictures,
			selection: segment.selection.pictures,
			subtitles: segment.subtitles.map(({ timeline }) => timeline),
		};
		const after = {
			text: next.text,
			pictures: next.pictures,
			selection: next.selection.pictures,
			subtitles: next.subtitles.map(({ timeline }) => timeline),
		};
		if (!affected.has(segment.id) && canonical(before) !== canonical(after))
			throw new Error("调整计划会修改未确认的文案段、画面或字幕。");
	}
	if (arrangement.segments.length !== previous.segments.length)
		throw new Error("调整计划会新增或删除原有文案段，请重新核对影响范围。");
	if (scope.kind === "subtitle") {
		const stripSubtitle = (version: SemanticArrangement) => ({
			...version, revision: 0,
			segments: version.segments.map((segment) =>
				segment.id === scope.segmentId ? { ...segment, subtitles: [] } : segment),
		});
		if (canonical(stripSubtitle(previous)) !== canonical(stripSubtitle(arrangement)))
			throw new Error("字幕调整会改动指定字幕以外的内容。");
		return;
	}
	if (scope.kind !== "picture") return;
	const prior = previous.segments.find(({ id }) => id === scope.segmentId)!;
	const next = arrangement.segments.find(({ id }) => id === scope.segmentId)!;
	if (
		canonical(previous.copy) !== canonical(arrangement.copy) ||
		canonical(prior.subtitles) !== canonical(next.subtitles)
	)
		throw new Error("画面调整会修改采用稿或字幕，请先明确调整范围。");
	if (scope.segmentPictureIds) {
		const actual = source.segmentElements.find(item => item.segmentId === scope.segmentId)?.pictures.map(item => item.elementId);
		if (!actual?.length || canonical(actual) !== canonical(scope.segmentPictureIds) || scope.elementId || scope.expandedEndSec)
			throw new Error("目标文案段的画面成员已经变化，请重新定位。");
		return;
	}
	const target = scope.elementId
		? source.segmentElements
				.find(({ segmentId }) => segmentId === scope.segmentId)
				?.pictures.find(({ elementId }) => elementId === scope.elementId)
		: undefined;
	if (scope.elementId && !target)
		throw new Error("已确认的目标画面不存在，请重新定位。");
	const keeping = prior.pictures.filter(
		({ pictureId }) => pictureId !== target?.pictureId,
	);
	for (const picture of keeping) {
		const retained = next.pictures.find(
			({ pictureId }) => pictureId === picture.pictureId,
		);
		const sourcePicture = prior.selection.pictures.find(
			({ id }) => id === picture.pictureId,
		);
		const nextPicture = next.selection.pictures.find(
			({ id }) => id === picture.pictureId,
		);
		if (
			!retained ||
			!compareWindow({ before: picture.timeline, after: retained.timeline }) ||
			canonical(sourcePicture) !== canonical(nextPicture)
		)
			throw new Error("调整计划会改动其他已采用画面。");
	}
	const remaining = next.pictures.filter(
		({ pictureId }) =>
			!keeping.some((picture) => picture.pictureId === pictureId),
	);
	const expanded = scope.expandedEndSec;
	if (expanded !== undefined && !Number.isFinite(expanded))
		throw new Error("确认的延长时间无效，请重新查看方案。");
	if (
		target &&
		(remaining.length !== 1 ||
			mediaTime(remaining[0].timeline.startSec) !==
				mediaTime(target.timeline.startSec) ||
			mediaTime(remaining[0].timeline.endSec) >
				mediaTime(expanded ?? target.timeline.endSec))
	)
		throw new Error("替换画面放不进原时间窗，请核对受影响画面和时间。");
	if (
		expanded !== undefined &&
		(!target ||
			mediaTime(expanded) <= mediaTime(target.timeline.endSec) ||
			mediaTime(remaining[0].timeline.endSec) !== mediaTime(expanded) ||
			semanticPictureExpansionImpact({
				scene: live,
				elementId: target.elementId,
				window: { startSec: target.timeline.endSec, endSec: expanded },
			}).some(({ main }) => main))
	)
		throw new Error("确认的延长时间范围或主轨空间已变化，请重新查看方案。");
}

function preservedShape(arrangement: SemanticArrangement) {
	const { copy, segments } = arrangement;
	return {
		copy: { ...copy, revision: 0 },
		segments: segments.map((segment) => ({
			...segment,
			selection: { ...segment.selection, copyRevision: 0 },
		})),
	};
}

function nativeMediaMissing({
	editor,
	scene,
}: {
	editor: EditorCore;
	scene: TScene;
}) {
	const available = new Set(editor.media.getAssets().map(({ id }) => id));
	const missing = [
		scene.tracks.main,
		...scene.tracks.overlay,
		...scene.tracks.audio,
	].flatMap(({ elements }) =>
		elements.flatMap((element) =>
			"mediaId" in element && !available.has(element.mediaId)
				? [
						`${element.name}（${(element.startTime / TICKS_PER_SECOND).toFixed(2)} 秒）`,
					]
				: [],
		),
	);
	if (missing.length)
		throw new Error(
			`以下素材在工程中无法播放：${missing.join("、")}。请补回原片后重试。`,
		);
}

function originalPictures({
	version,
	scene,
	includeOverlay = false,
}: {
	version: SavedVersion;
	scene: TScene;
	includeOverlay?: boolean;
}) {
	const elements = includeOverlay
		? [scene.tracks.main, ...scene.tracks.overlay].flatMap(track => track.type === "video" ? track.elements : [])
		: scene.tracks.main.elements;
	return version.arrangement.segments.flatMap((segment, segmentIndex) =>
		segment.pictures.flatMap((placement, index) => {
			const identity = version.segmentElements[segmentIndex].pictures.find(({ pictureId }) => pictureId === placement.pictureId);
			const element = elements.find(({ id }) => id === identity?.elementId);
			if ((!identity || !element || element.type !== "video") && version.snapshot.scene.tracks.main.adSemanticGeneration?.nativeEdit)
				return [];
			if (!element || element.type !== "video")
				throw new Error(`文案段 ${segment.id} 的原画面元素已变化。`);
			return [{
				rowId: segment.id,
				placement,
				picture: segment.selection.pictures[index],
				element,
			}];
		}),
	);
}

async function editNativeTracks({
	input,
	live,
	provider,
}: {
	input: PublishRevision;
	live: TScene;
	provider: SemanticClipProvider;
}) {
	const { editor, arrangement, source, reference, scope, signal } = input;
	const originals = originalPictures({ version: source, scene: live });
	const historic = reference
		? originalPictures({ version: reference, scene: reference.snapshot.scene, includeOverlay: true })
		: [];
	const managedPictureIds = new Set(originals.map(({ element }) => element.id));
	const untouchedMain = live.tracks.main.elements.filter(
		({ id }) => !managedPictureIds.has(id),
	);
	const nextPictures: VideoElement[] = [];
	const newPictureIds: string[] = [];
	const usedElements = new Set<string>();
	const canvas = editor.project.getActive().settings.canvasSize;
	const priorSubtitles = live.tracks.overlay.flatMap((track) =>
		track.type === "text"
			? track.elements
					.filter(({ ad }) => ad?.role === "subtitle" && ad.copyRange)
					.map((element) => ({ track, element }))
			: [],
	);
	const pendingSubtitles = new Map<string, TextElement[]>();
	const titleTrack = priorSubtitles[0]?.track ?? {
		id: generateUUID(),
		name: "广告字幕",
		type: "text",
		hidden: false,
		elements: [] as TextElement[],
	};
	for (const segment of arrangement.segments) {
		const nativeSource = source.snapshot.scene.tracks.main.adSemanticGeneration?.nativeEdit;
		const unaffected = scope && (scope.kind === "copy" ? !scope.segmentIds.includes(segment.id) : scope.segmentId !== segment.id);
		if (nativeSource && unaffected) {
			for (const { element } of originals.filter(({ rowId }) => rowId === segment.id)) nextPictures.push(element);
			const prior = source.arrangement.segments.find(({ id }) => id === segment.id);
			for (const { track, element } of priorSubtitles.filter(({ element }) => element.ad?.rowId === segment.id)) {
				const index = prior?.subtitles.findIndex(card => canonical(card.range) === canonical(element.ad?.copyRange)) ?? -1;
				const range = segment.subtitles[index]?.range;
				const retained = range && element.ad ? { ...element, ad: { ...element.ad, copyRange: range } } : element;
				pendingSubtitles.set(track.id, [...(pendingSubtitles.get(track.id) ?? []), retained]);
			}
			continue;
		}
		for (const [index, placement] of segment.pictures.entries()) {
			signal?.throwIfAborted();
			const next = segment.selection.pictures[index];
			const slot =
				originals.find(
					(item) =>
						item.rowId === segment.id &&
						item.picture.id === next.id &&
						!usedElements.has(item.element.id),
				) ??
				originals.find(
					(item) =>
						item.rowId === segment.id &&
						compareSource({
							before: item.picture.source,
							after: next.source,
						}) &&
						compareWindow({
							before: item.placement.timeline,
							after: placement.timeline,
						}) &&
						!usedElements.has(item.element.id),
				) ??
				(scope?.kind === "picture" &&
				scope.segmentId === segment.id &&
				scope.elementId
					? originals.find(
							({ element }) =>
								element.id === scope.elementId && !usedElements.has(element.id),
						)
					: undefined);
			const keptSource =
				slot &&
				compareSource({ before: slot.picture.source, after: next.source });
			const oldAsset = keptSource
				? availableSemanticMedia({
						asset: editor.media
							.getAssets()
							.find(({ id }) => id === slot.element.mediaId),
						picture: next,
					})
				: undefined;
			if (
				slot &&
				oldAsset &&
				compareWindow({
					before: slot.placement.timeline,
					after: placement.timeline,
				}) &&
				slot.picture.id === next.id
			) {
				nextPictures.push(slot.element);
				usedElements.add(slot.element.id);
				continue;
			}
			const range = placement.timeline;
			if (
				untouchedMain.some(
					({ startTime, duration }) =>
						startTime < mediaTime(range.endSec) &&
						startTime + duration > mediaTime(range.startSec),
				)
			)
				throw new Error(
					`文案段 ${segment.id} 的新画面与工程中的其他元素重叠。`,
				);
			const historical = historic.find(({ picture }) =>
				compareSource({ before: picture.source, after: next.source }),
			);
			const historicalAsset =
				historical && !provider.excludedAssetIds?.includes(next.source.assetId)
					? availableSemanticMedia({
							asset: editor.media
								.getAssets()
								.find(({ id }) => id === historical.element.mediaId),
							picture: next,
						})
					: undefined;
			const material = oldAsset
				? { asset: oldAsset, tags: slot?.element.ad?.tags ?? [] }
				: historicalAsset
					? { asset: historicalAsset, tags: historical?.element.ad?.tags ?? [] }
					: await importSemanticPicture({ provider, picture: next });
			const element = buildSemanticPicture({
				...material,
				picture: next,
				rowId: segment.id,
				timeline: placement.timeline,
				previous:
					slot && !usedElements.has(slot.element.id) ? slot.element : undefined,
			});
			nextPictures.push(element);
			if (!slot || !keptSource) newPictureIds.push(element.id);
			usedElements.add(element.id);
		}
		for (const card of segment.subtitles) {
			const content = semanticSubtitleText(arrangement.copy, card);
			const matched = priorSubtitles.find(
				({ element }) =>
					element.ad?.rowId === segment.id &&
					!usedElements.has(element.id) &&
					element.startTime === mediaTime(card.timeline.startSec) &&
					element.startTime + element.duration ===
						mediaTime(card.timeline.endSec),
			) ?? (scope?.kind === "subtitle" ? priorSubtitles.find(({ element }) =>
				element.ad?.rowId === segment.id && !usedElements.has(element.id) && element.startTime === mediaTime(card.timeline.startSec)
			) : undefined) ?? (input.correction && priorSubtitles.find(({ element }) => element.ad?.rowId === segment.id && !usedElements.has(element.id) &&
				element.ad.copyRange?.start === card.range.start && element.ad.copyRange?.end === card.range.end));
			const track = matched?.track ?? titleTrack;
			const previous = matched?.element;
			const unchanged =
				previous && previous.startTime === mediaTime(card.timeline.startSec) && previous.startTime + previous.duration === mediaTime(card.timeline.endSec) &&
				previous.params.content === content &&
				previous.ad?.copyRange?.start === card.range.start &&
				previous.ad.copyRange.end === card.range.end;
			const element = unchanged
				? previous
				: buildSemanticSubtitle({
						card,
						content,
						rowId: segment.id,
						canvas,
						previous,
					});
			pendingSubtitles.set(track.id, [
				...(pendingSubtitles.get(track.id) ?? []),
				element,
			]);
			usedElements.add(element.id);
		}
	}
	const main = {
		...live.tracks.main,
		elements: [...untouchedMain, ...nextPictures].sort(
			(a, b) => a.startTime - b.startTime,
		),
	};
	const subtitleIds = new Set(priorSubtitles.map(({ element }) => element.id));
	const overlay = live.tracks.overlay.map((track) => {
		const edited = pendingSubtitles.get(track.id);
		if (
			track.type !== "text" ||
			(!edited && !track.elements.some(({ id }) => subtitleIds.has(id)))
		)
			return track;
		pendingSubtitles.delete(track.id);
		return {
			...track,
			elements: [
				...track.elements.filter(({ id }) => !subtitleIds.has(id)),
				...(edited ?? []),
			].sort((a, b) => a.startTime - b.startTime),
		};
	});
	const extra = pendingSubtitles.get(titleTrack.id);
	if (extra?.length)
		overlay.push({ ...titleTrack, elements: extra } satisfies TextTrack);
	return addAutoSourceAudio({ tracks: { ...live.tracks, main, overlay }, videoIds: newPictureIds, assets: editor.media.getAssets() });
}

export async function prepareNativeEditPatch({ input, provider }: {
	input: Pick<PublishRevision, "nativeEdit" | "arrangement" | "reference" | "editor">;
	provider: SemanticClipProvider;
}): Promise<NativeEditPatch> {
	const { nativeEdit: edit, arrangement } = input;
	if (edit?.patch) return edit.patch;
	const { target, text } = edit ?? {};
	if (!target) throw new Error("缺少已核对的工作轨对象。");
	const targetRow = arrangement.segments.find(row => row.id === target.segmentId);
	if (!targetRow) throw new Error("工作轨目标段已变化，请重新定位。");
	const { before } = target;
	if (target.kind === "subtitle") {
		const first = before[0];
		if (first.element.type !== "text" || text === undefined) throw new Error("缺少指定字幕或新文字。");
		const sameElement = target.elementId || before.length === 1;
		const last = before.at(-1)!.element;
		const element = { ...first.element, params: { ...first.element.params, content: text } };
		if (!sameElement) {
			element.duration = mediaTime(nativeWindow(last).endSec - nativeWindow(first.element).startSec);
			element.ad = { ...first.element.ad, role: "subtitle", rowId: target.segmentId, copyRange: targetRow.range };
		}
		return { before, after: [{ trackId: first.trackId, element }] };
	}
	const current = before[0];
	const priorPictureId = current.element.ad?.pictureId;
	const pictures = targetRow.pictures.filter(picture => !target.elementId || picture.pictureId === priorPictureId);
	if (!pictures.length || (target.elementId && pictures.length !== 1)) throw new Error("未核对到本次替换的实际素材。");
	const duration = target.elementId ? nativeWindow(current.element) : target.window;
	const offset = duration.startSec - (target.elementId ? pictures[0].timeline.startSec : targetRow.timeline.startSec);
	const historic = input.reference ? originalPictures({ version: input.reference, scene: input.reference.snapshot.scene, includeOverlay: true }) : [];
	const oldAsset = (next: VerifiedPicture) => historic.find(({ picture }) => compareSource({ before: picture.source, after: next.source }));
	const after: NativeEditPatch["after"] = [];
	const sourceAudio: NonNullable<NativeEditPatch["sourceAudio"]> = [];
	for (const { pictureId, timeline } of pictures) {
		const picture = targetRow.selection.pictures.find(({ id }) => id === pictureId)!;
		const place = { startSec: timeline.startSec + offset, endSec: timeline.endSec + offset };
		if (mediaTime(place.startSec) < mediaTime(duration.startSec) || mediaTime(place.endSec) > mediaTime(duration.endSec) ||
			(target.elementId && mediaTime(place.endSec) !== mediaTime(duration.endSec)))
			throw new Error(`已查证的原片长 ${(place.endSec - place.startSec).toFixed(3)} 秒，目标工作轨时窗需 ${(duration.endSec - duration.startSec).toFixed(3)} 秒，请查证能覆盖本次实际时窗的片段。`);
		const historical = oldAsset(picture);
		const asset = historical && availableSemanticMedia({ picture,
			asset: historical && input.editor.media.getAssets().find(item => item.id === historical.element.mediaId) });
		const material = asset && !provider.excludedAssetIds?.includes(picture.source.assetId)
			? { asset, tags: historical?.element.ad?.tags ?? [] } : await importSemanticPicture({ provider, picture });
		const previous = target.elementId && current.element.type === "video" ? current.element : undefined;
		const element = buildSemanticPicture({ ...material, picture, timeline: place, rowId: target.segmentId,
			previous: previous && { ...previous, retime: undefined } });
		const { video, audio } = prepareAutoSourceAudio({ element, asset: material.asset });
		after.push({ trackId: current.trackId, element: video });
		if (audio) sourceAudio.push(audio);
	}
	return { before, after, ...(sourceAudio.length && { sourceAudio }) };
}

async function writeSemanticRevision(input: PublishRevision) {
	const {
		editor,
		baseline,
		source,
		reference,
		arrangement,
		sceneId,
		operationId,
		mediaTaskId,
		excludedAssetIds,
		signal,
		kind = "edit",
		title,
		durationConstraint,
		authorizedSettingsScenes,
		resolveClip,
		scope,
		nativeEdit,
	} = input;
	signal?.throwIfAborted();
	validateSemanticArrangement(arrangement);
	if (kind === "edit") {
		validateDistinctSemanticSources(arrangement.segments.map(({ selection }) => selection));
		if (source.arrangement.continuousFootage) {
			validateContinuousSemanticFootage(arrangement);
			validateSemanticCuePlacement(arrangement);
		}
	}
	validateSemanticReady({
		...arrangement,
		selections: arrangement.segments.map(({ selection }) => selection),
	});
	const conflict = durationConflict(
		[{ duration: arrangement.segments.at(-1)!.timeline.endSec }],
		durationConstraint,
	);
	if (conflict) throw new Error(conflict);
	const saved = () =>
		editor.scenes.getScenes().find(({ id }) => id === sceneId);
	const completed = saved();
	if (completed)
		return readSemanticTimeline({
			scene: completed,
			arrangement,
			operationId,
			assets: editor.media.getAssets(),
		});
	const checkedBaseline = () => {
		checkProject({ editor, projectId: arrangement.projectId });
		const live = editor.scenes
			.getScenes()
			.find(({ id }) => id === baseline.sceneId);
		const marker = live?.tracks.main.adSemanticGeneration;
		if (
			!live ||
			!marker ||
			marker.projectId !== arrangement.projectId ||
			marker.taskId !== arrangement.taskId ||
			(!nativeEdit && timelineRevision(live.tracks) !== baseline.revision) ||
			(nativeEdit && editor.scenes.getActiveSceneOrNull()?.id !== live.id)
		)
			throw new Error("当前视频时间线已被修改，请重新核对目标和影响范围。");
		return live;
	};
	const live = checkedBaseline();
	verifiedSnapshot(source);
	if (reference) verifiedSnapshot(reference);
	const currentSettings = structuredClone(editor.project.getActive().settings);
	const provider = {
		editor,
		projectId: arrangement.projectId,
		mediaTaskId,
		excludedAssetIds,
		signal,
		resolveClip,
		updateProjectFrameRate: false,
	};
	const sourceScene = kind === "restore" ? source.snapshot.scene : live;
	const scene = {
		...sourceScene,
		id: sceneId,
		name: title ?? sourceScene.name,
		isMain: false,
		createdAt: new Date(),
		updatedAt: new Date(),
		bookmarks: structuredClone(sourceScene.bookmarks),
	};
	if (kind === "restore") {
		if (
			canonical(preservedShape(source.arrangement)) !==
			canonical(preservedShape(arrangement))
		)
			throw new Error("整版恢复的画面、字幕或文案关系与历史版本不一致。");
		scene.tracks = structuredClone(sourceScene.tracks);
		const originals = originalPictures({ version: source, scene, includeOverlay: true });
		for (const { picture, element } of originals) {
			if (editor.media.getAssets().some(({ id }) => id === element.mediaId))
				continue;
			try {
				const { asset } = await importSemanticPicture({ provider, picture });
				const priorMediaId = element.mediaId;
				element.mediaId = asset.id;
				for (const track of scene.tracks.audio) {
					for (const sound of track.elements) {
						if (sound.sourceType === "upload" && sound.mediaId === priorMediaId && sound.sourceVideoElementId)
							sound.mediaId = asset.id;
					}
				}
			} catch (cause) {
				signal?.throwIfAborted();
				const where = (element.startTime / TICKS_PER_SECOND).toFixed(2);
				throw new Error(
					`无法恢复 ${where} 秒处的「${picture.source.sourceName}」，请补回此原片后重试。`,
					{ cause },
				);
			}
		}
	} else if (!nativeEdit) {
		const readback = readSemanticTimeline({
			scene: live,
			arrangement: source.arrangement,
			operationId: source.operationId,
			liveRevision: baseline.revision,
			assets: editor.media.getAssets(),
		});
		if (
			canonical(readback.segmentElements) !== canonical(source.segmentElements)
		)
			throw new Error("已采用画面或字幕的位置与确认目标不同，请重新核对。");
		appliedScope({ source, arrangement, scope, live });
		scene.tracks = await editNativeTracks({ input, live, provider });
		if (input.correction?.audioTracks) scene.tracks.audio = replaceNarrationTracks(scene.tracks, input.correction.audioTracks);
	}
	const patch = nativeEdit ? await prepareNativeEditPatch({ input, provider }) : undefined;
	if (patch) await nativeEdit!.record(patch);
	signal?.throwIfAborted();
	if (!patch) {
		checkedBaseline();
		nativeMediaMissing({ editor, scene });
	}
	const late = saved();
	if (late)
		return readSemanticTimeline({
			scene: late,
			arrangement,
			operationId,
			assets: editor.media.getAssets(),
		});
	if (
		!sameRenderSettings({
			left: editor.project.getActive().settings,
			right: currentSettings,
		})
	)
		throw new Error("工程渲染设置已改变，请重新核对目标和影响范围。");
	const renderSettings = source.snapshot.settings;
	const restoreSettings =
		kind === "restore" &&
		!sameRenderSettings({ left: currentSettings, right: renderSettings });
	if (restoreSettings) {
		const targeted = authorizedSettingsScenes ?? [baseline.sceneId];
		if (
			canvasSceneIds({ editor, sceneId: baseline.sceneId }).some(
				(id) => !targeted.includes(id),
			)
		)
			throw new Error(
				"历史画布、帧率或背景与当前工程不同，恢复会影响其他场景，请先确认整项目设置。",
			);
		await editor.project.updateSettings({
			settings: {
				canvasSize: renderSettings.canvasSize,
				fps: renderSettings.fps,
				background: renderSettings.background,
			},
			pushHistory: false,
		});
	}
	try {
		await input.correction?.verify();
		await nativeEdit?.verify?.();
		const current = checkedBaseline();
		if (patch) {
			if (nativeEdit?.target) verifyNativeEditTarget(current, nativeEdit.target);
			scene.tracks = applyNativeEditPatch(current, patch, nativeEdit?.target?.segmentId ??
				patch.before[0]?.element.ad?.rowId ?? "工作轨");
			scene.bookmarks = structuredClone(current.bookmarks);
			const media = new Set(editor.media.getAssets().map(({ id }) => id));
			if (patch.after.some(({ element }) => "mediaId" in element && !media.has(element.mediaId)))
				throw new NativeEditConflict(nativeEdit?.target?.segmentId ?? "工作轨", [], "此次编辑所需的原片已不在当前工程中，请补回原片。");
		}
		return await publishSemanticScene({
			editor,
			scene,
			arrangement,
			operationId,
			settings: structuredClone(editor.project.getActive().settings),
			nativeEdit: nativeEdit || sourceScene.tracks.main.adSemanticGeneration?.nativeEdit ? true : undefined,
		});
	} catch (error) {
		if (
			restoreSettings &&
			editor.project.getActiveOrNull()?.metadata.id === arrangement.projectId &&
			sameRenderSettings({
				left: editor.project.getActive().settings,
				right: renderSettings,
			})
		)
			await editor.project.updateSettings({
				settings: currentSettings,
				pushHistory: false,
			});
		throw error;
	}
}
