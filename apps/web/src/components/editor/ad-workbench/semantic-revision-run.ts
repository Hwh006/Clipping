import type { EditorCore } from "@/core";
import { adjustMusicVolume } from "./music-volume";
import type { MediaAsset } from "@/media/types";
import type { TScene } from "@/timeline/types";
import { issueEditorConfirmation, runEditorTool } from "@/lib/ad-runtime/host";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { availableSemanticMedia } from "@/lib/ad-timeline/semantic-elements";
import {
	publishSemanticRevision,
	semanticPictureExpansionImpact,
} from "@/lib/ad-timeline/semantic-revision";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { NativeEditConflict, nativeWindow, verifyNativeEditTarget, type NativeEditTarget } from "@/lib/ad-timeline/native-project-edit";
import { storageService } from "@/services/storage/service";
import {
	SEMANTIC_CUT_FORMAT,
	usedSemanticSources,
	type SemanticSegment,
	type SegmentSelection,
	type TimelineWindow,
	type UsedSemanticSource,
} from "../../../../../../rust/ad-script/semantic-cut";
import {
	assembleSemanticCopyEdit,
	completeSemanticCopyEdit,
	planSemanticCopyEdit,
	semanticCopyPictureKey,
	type SemanticCopyRevision,
} from "../../../../../../rust/ad-script/semantic-copy-edit";
import {
	historicalPictureSelection,
	locateSemanticPictureEdit,
	planSemanticPictureEdit,
	semanticPictureEditSearch,
	SemanticPictureEditError,
} from "../../../../../../rust/ad-script/semantic-picture-edit";
import type { SemanticCaptionPlan } from "../../../../../../rust/ad-script/semantic-timeline";
import { api, ApiError } from "../ad-library/client";
import {
	publishSemanticVersion,
	readLatestSemanticVersion,
	readSemanticPublication,
	readSemanticVersion,
	saveSemanticRun,
	type SavedSemanticVersion,
	type SemanticRun,
} from "./semantic-ledger";
import { delivered, piSelectSegment, semanticCall } from "./semantic-io";
import { readSemanticEdits, selectSemanticEdit } from "./semantic-edit-history";
import { SemanticUndoConflict, undoSemanticArrangement } from "../../../../../../rust/ad-script/semantic-undo";
import { arrangeSubtitleEdit } from "../../../../../../rust/ad-script/semantic-subtitle-edit";
import { canonical } from "../../../../../../rust/ad-script/tool-registry";
import { replacementRequirement, replaceProjectSegment, historicalProjectSegment, reuseProjectSegment } from "../../../../../../rust/ad-script/project-picture-edit";
import { visualDispatchCondition } from "../../../../../../rust/ad-script/visual-dispatch-condition";
import { playbackTick } from "../../../../../../rust/ad-script/semantic-window.mjs";
import { advance, confirmWrite, RollingWait, taskTimeout } from "../../../../../../rust/ad-script/rolling-workflow";
import { requireWriteRetry } from "../../../../../../rust/ad-script/rolling-adjustment";
import { bindAiOperation, bindModelLog } from "@/lib/ad-runtime/ai-settings-client";
import { approveAdjustment, persistAdjustment, ReviseCurrentPlan, selectAdjustment, startAdjustment, trackAdjustmentTime } from "./rolling-revision";

export const displaySecond = (seconds: number) =>
	Number(seconds.toFixed(3)).toString();

function nativePicturePlanBaseline(baseline: SavedSemanticVersion, scope?: NativeEditTarget): SavedSemanticVersion {
	if (!scope?.elementId || scope.kind !== "picture") return baseline;
	const { element } = scope.before[0];
	const source = baseline.arrangement.segments.find(({ id }) => id === scope.segmentId)!;
	const index = source.pictures.findIndex(({ pictureId }) => pictureId === element.ad?.pictureId);
	if (index < 0) throw new Error("目标镜头的文案关联待核对，请重新定位。");
	const original = source.pictures[index].timeline;
	const actual = nativeWindow(element);
	if (playbackTick(actual.startSec) === playbackTick(original.startSec) &&
		playbackTick(actual.endSec) === playbackTick(original.endSec)) return baseline;
	const length = actual.endSec - actual.startSec;
	const previousEnd = source.pictures[index - 1]?.timeline.endSec ?? source.timeline.startSec;
	const nextStart = source.pictures[index + 1]?.timeline.startSec ?? source.timeline.endSec;
	const actualStart = playbackTick(actual.startSec) === playbackTick(previousEnd) ? previousEnd : actual.startSec;
	const startSec = actualStart >= previousEnd && playbackTick(actual.endSec) <= playbackTick(nextStart) ? actualStart : original.startSec;
	const projectedEnd = startSec + length;
	const timeline = { startSec, endSec: playbackTick(projectedEnd) === playbackTick(nextStart) ? nextStart : projectedEnd };
	if (timeline.endSec > nextStart + 0.000001)
		throw new Error("目标镜头的最新时长已越过本段的可编排窗口，请核对该段的范围。");
	const matching = source.selection.pictures[index];
	const planned = { ...source,
		pictures: source.pictures.map((picture, slot) => slot === index ? { ...picture, timeline } : picture),
		selection: { ...source.selection, pictureOffsets: undefined, pictures: source.selection.pictures.map((picture, slot) => slot === index
			? { ...picture, source: { ...picture.source, sourceOut: picture.source.sourceIn + length } } : picture) },
	};
	return { ...baseline,
		arrangement: { ...baseline.arrangement, segments: baseline.arrangement.segments.map(row => row === source ? planned : row) },
		segmentElements: baseline.segmentElements.map(row => row.segmentId !== source.id ? row : {
			...row, pictures: planned.pictures.map(({ pictureId, timeline }, slot) => ({ pictureId, timeline,
				source: planned.selection.pictures[slot].source,
				elementId: pictureId === matching.id ? element.id : row.pictures.find(item => item.pictureId === pictureId)?.elementId ?? pictureId,
			})),
		}),
	};
}

export function nativeShotRequest(baseline: SavedSemanticVersion, scope: NativeEditTarget) {
	const version = nativePicturePlanBaseline(baseline, scope);
	const [target] = locateSemanticPictureEdit({ version, kind: "replace", segmentId: scope.segmentId, elementId: scope.elementId });
	if (!scope.elementId || !target) throw new Error("工作轨中的指定镜头和原片区间无法核对。");
	return { version, target, requestedSeconds: target.timeline.endSec - target.timeline.startSec };
}

function saveRevisionCheckpoint(run: SemanticRun) {
	if (run.workflow) return persistAdjustment(run);
	if (run.edit?.projectStep && run.edit.reviewOnly) return Promise.resolve();
	return saveSemanticRun(run);
}

async function scopedSelection({
	run,
	manuscript,
	segment,
	copyRevision,
	signal,
	window,
	replaceSource,
	usedSources,
}: {
	run: SemanticRun;
	manuscript: string;
	segment: SemanticSegment;
	copyRevision: number;
	signal: AbortSignal;
	window?: TimelineWindow & { requireFullCoverage?: true };
	usedSources: UsedSemanticSource[];
	replaceSource?: { assetId: string; sourceIn: number; sourceOut: number };
}) {
	if (run.workflow) return selectAdjustment({ run, segment, signal, copyRevision, window, usedSources, replaceSource });
	const receipt = await piSelectSegment<{
		selection: SegmentSelection;
		skillVersion: string;
		skillFingerprint: string;
		mediaModel?: unknown;
		trace: unknown;
		pi?: unknown;
	}>({
		projectId: run.projectId,
		signal,
		input: {
			taskId: run.mediaTaskId ?? run.taskId, productionTaskId: run.taskId, skuId: run.skuId, copyRevision, manuscript, segment,
			window, replaceSource, usedSources, selectionMode: "adjust",
		},
	});
	run.n4SkillFingerprint = receipt.skillFingerprint;
	run.n4SkillVersion = receipt.skillVersion;
	run.selectionTraces = {
		...run.selectionTraces,
		[segment.id]: {
			skillVersion: receipt.skillVersion,
			mediaModel: receipt.mediaModel,
			trace: receipt.trace,
			pi: receipt.pi,
			selection: receipt.selection,
		},
	};
	await saveRevisionCheckpoint(run);
	return receipt.selection;
}

async function prepareCopyEdit({
	run,
	baseline,
	signal,
	status,
}: {
	run: SemanticRun;
	baseline: SavedSemanticVersion;
	signal: AbortSignal;
	status: (message: string) => void;
}) {
	const edition = run.edit!;
	if (edition.request.kind !== "copy" || !edition.range)
		throw new Error("改稿缺少原文范围。");
	status("正在复核改稿范围和受影响文案段…");
	const fullRevision = await semanticCall<SemanticCopyRevision>({
		input: {
			action: "reanalyze",
			projectId: run.projectId,
			productId: run.productId,
			skuId: run.skuId,
			baseline: baseline.arrangement,
			copyRevision: run.copyRevision,
			criteriaRevision: Math.max(run.copyRevision, ...baseline.arrangement.segments.map(({ criteriaRevision }) => criteriaRevision + 1)),
			range: edition.range,
			replacement: edition.request.replacement,
		},
		signal,
	});
	const visible = new Set(baseline.arrangement.segments.map(({ id }) => id));
	const revision = baseline.arrangement.sourceSegments ? {
		...fullRevision, sourceSegments: fullRevision.segments,
		segments: fullRevision.segments.filter(({ id }) => visible.has(id)),
		changedTextSegmentIds: fullRevision.changedTextSegmentIds.filter((id) => visible.has(id)),
		affectedSegmentIds: fullRevision.affectedSegmentIds.filter((id) => visible.has(id)),
	} : fullRevision;
	const verified = new Set<string>();
	for (const segment of baseline.arrangement.segments) {
		if (!revision.affectedSegmentIds.includes(segment.id)) continue;
		for (const picture of segment.selection.pictures) {
			try {
				await api.command({
					projectId: run.projectId,
					name: "inspect_semantic_picture",
					signal,
					input: {
						taskId: baseline.arrangement.mediaTaskId ?? run.taskId,
						skuId: run.skuId,
						source: picture.source,
					},
				});
				verified.add(
					semanticCopyPictureKey({
						segmentId: segment.id,
						pictureId: picture.id,
					}),
				);
			} catch (cause) {
				signal.throwIfAborted();
				if (
					!(cause instanceof ApiError) ||
					!["QUERY_CHANGED", "INVALID_SELECTION"].includes(
						cause.body.code ?? "",
					)
				)
					throw cause;
			}
		}
	}
	const plan = planSemanticCopyEdit({
		baseline: baseline.arrangement,
		revision,
		verifiedPictures: verified,
	});
	const results: SegmentSelection[] = [];
	for (const segment of plan.searchSegments) {
		status("正在核对改稿新增的画面要求…");
		const original = baseline.arrangement.segments.find(
			({ id }) => id === segment.id,
		);
		const window = original && {
			startSec: 0,
			endSec: original.timeline.endSec - original.timeline.startSec,
		};
		results.push(
			await scopedSelection({
				run,
				manuscript: revision.copy.text,
				segment,
				copyRevision: revision.copy.revision,
				signal,
				window,
				usedSources: usedSemanticSources([
					...baseline.arrangement.segments
						.filter(({ id }) => !results.some(({ segmentId }) => segmentId === id))
						.map(({ selection }) => selection),
					...results,
				], segment.id),
			}),
		);
	}
	const selections = completeSemanticCopyEdit({
		baseline: baseline.arrangement,
		plan,
		results,
	});
	let captions: SemanticCaptionPlan[] = [];
	if (revision.changedTextSegmentIds.length) {
		status("正在更新受影响段的字幕…");
		const result = await semanticCall<{
			captions: SemanticCaptionPlan[];
		}>({
			input: {
				action: "captions",
				projectId: run.projectId,
				taskId: run.taskId,
				revision: baseline.arrangement.revision + 1,
				copy: revision.copy,
				segments: revision.segments,
				sourceSegments: revision.sourceSegments,
				selections,
				captionSegmentIds: revision.changedTextSegmentIds,
			},
			signal,
		});
		captions = result.captions;
	}
	edition.changedSegments = revision.affectedSegmentIds;
	edition.summary = `已复核 ${revision.affectedSegmentIds.length} 个文案段，复用了仍符合要求且来源有效的画面。`;
	run.arrangement = assembleSemanticCopyEdit({
		baseline: baseline.arrangement,
		edit: revision,
		selections,
		captions,
	});
}

async function preparePictureEdit({
	editor,
	run,
	baseline,
	reference,
	signal,
	status,
}: {
	editor: EditorCore;
	run: SemanticRun;
	baseline: SavedSemanticVersion;
	reference?: SavedSemanticVersion;
	signal: AbortSignal;
	status: (message: string) => void;
}) {
	const edit = run.edit!;
	baseline = nativePicturePlanBaseline(baseline, edit.nativeTarget);
	const command = edit.request;
	if (command.kind === "restore" || command.kind === "undo" || command.kind === "copy" || command.kind === "subtitle" ||
		command.kind === "music_volume" || !edit.target)
		throw new Error("缺少已定位的画面或待补项。");
	if (edit.segmentPictureIds) {
		const row = baseline.arrangement.segments.find(item => item.id === edit.target!.segmentId);
		if (!row) throw new Error("原文案段已变化。");
		if (command.kind === "reference" && reference && edit.sourceSegmentId) {
			const source = reference.arrangement.segments.find(s => s.id === edit.sourceSegmentId);
			const members = reference.segmentElements.find(s => s.segmentId === edit.sourceSegmentId)?.pictures;
			if (!source || !members || members.length !== source.selection.pictures.length)
				throw new Error("历史版目标段缺少完整入轨回执。");
			for (const picture of source.selection.pictures) {
				const identity = members.find(member => member.pictureId === picture.id);
				const placement = source.pictures.find(item => item.pictureId === picture.id);
				if (reference.snapshot.scene.tracks.main.adSemanticGeneration?.nativeEdit && (!identity || !placement ||
					Math.abs(identity.source.sourceIn - picture.source.sourceIn) > 0.00002 ||
					Math.abs(identity.source.sourceOut - picture.source.sourceOut) > 0.00002 ||
					Math.abs(identity.timeline.startSec - placement.timeline.startSec) > 0.00002 ||
					Math.abs(identity.timeline.endSec - placement.timeline.endSec) > 0.00002))
					throw new Error(`V${reference.number} 此段曾手动调整原片或时窗，请按该版本的实际片段重新查证。`);
				const element = reference.snapshot.scene.tracks.main.elements.find(el => el.id === identity?.elementId);
				const asset = element?.type === "video" ? editor.media.getAssets().find(a => a.id === element.mediaId) : undefined;
				if (availableSemanticMedia({asset,picture})) continue;
				try {
					await api.command({projectId:run.projectId, name:"inspect_semantic_picture", signal,
						input:{taskId:run.mediaTaskId ?? run.taskId,skuId:run.skuId,source:picture.source}});
				} catch (error) {
					if (error instanceof ApiError) throw new Error(
						`V${reference.number} 的文案段 ${source.id} 需要原片 ${picture.source.sourceName} 的 ${displaySecond(picture.source.sourceIn)}–${displaySecond(picture.source.sourceOut)} 秒。当前本地媒体和素材服务无法提供该区间（${error.message}）。`);
					throw error;
				}
			}
			const place = row.id === edit.sourceSegmentId ? historicalProjectSegment : reuseProjectSegment;
			run.arrangement = place(baseline.arrangement, row.id, reference.arrangement, edit.sourceSegmentId);
			edit.summary = `文案段「${row.text.trim()}」的画面已按 V${reference.number} 的实际入轨区间编排。`;
			return;
		}
		if (command.kind !== "replace" || !edit.requestedVisual) throw new Error("整段替换缺少已确认的画面要求。");
		const segment = replacementRequirement(row, edit.requestedVisual, row.criteriaRevision + 1);
		status("正在按新画面要求核对整段素材…");
		const selection = await scopedSelection({ run, segment, manuscript: baseline.arrangement.copy.text,
			copyRevision: baseline.arrangement.copy.revision, signal,
			window: { startSec: row.timeline.startSec, endSec: row.timeline.endSec, requireFullCoverage: true },
			usedSources: usedSemanticSources(baseline.arrangement.segments.map(item => item.selection), row.id),
		});
		const gaps = selection.coverage.filter(item => item.status !== "covered");
		if (gaps.length || !selection.pictures.length) {
			const missing = gaps.length > 0 && gaps.every(item => item.status === "missing");
			const detail = gaps.map(item => "detail" in item ? item.detail : "查证待完成").join("、") || "缺少已核验画面";
			run.workbenchWait = { reason: missing ? "footage" : "index-or-frames", detail, segments: [row.id] };
			await saveRevisionCheckpoint(run);
			return detail;
		}
		run.arrangement = replaceProjectSegment(baseline.arrangement, segment, selection);
		edit.summary = `文案段「${row.text.trim()}」使用 ${selection.pictures.length} 块新画面，保留原时间窗及字幕。
` +
			selection.pictures.map(picture => `${picture.source.sourceName} ${displaySecond(picture.source.sourceIn)}–${displaySecond(picture.source.sourceOut)} 秒 · ${picture.reason}`).join("\n");
		return;
	}
	const kind = command.kind === "fill" ? "fill" : "replace";
	const [target] = locateSemanticPictureEdit({
		version: baseline,
		kind,
		...edit.target,
		atSec: kind === "fill" ? command.target.atSec : undefined,
	});
	if (!target) throw new Error("所选画面或待补项已改变，请重新定位。");
	const requestedSeconds = edit.nativeTarget && target.kind === "replace" ? target.timeline.endSec - target.timeline.startSec :
		"requestedSeconds" in command ? command.requestedSeconds : undefined;
	const editInput = { version: baseline, target, requestedSeconds };
	const { segment, window } = semanticPictureEditSearch(editInput);
	const requestedVisual = edit.requestedVisual;
	const searchSegment = requestedVisual ? {
		...segment,
		targets: segment.targets.map((target) => ({
			...target, description: requestedVisual, tags: [], searchTerms: undefined,
		})),
	} : segment;
	const plan = ({
		selection,
		expandedEndSec,
	}: {
		selection: SegmentSelection;
		expandedEndSec?: number;
	}) => planSemanticPictureEdit({ ...editInput, selection, expandedEndSec });
	let selection: SegmentSelection;

	if (command.kind === "reference") {
		if (!reference || !edit.sourceElementId)
			throw new Error("找不到选定历史版本的原片区间。");
		const [sourceTarget] = locateSemanticPictureEdit({
			version: reference,
			kind: "replace",
			elementId: edit.sourceElementId,
		});
		if (
			!sourceTarget ||
			sourceTarget.kind !== "replace" ||
			target.kind !== "replace"
		)
			throw new Error("历史画面的来源身份待核对。");
		selection = historicalPictureSelection({
			current: baseline,
			target,
			source: reference,
			sourceTarget,
		});
	} else {
		status(
			kind === "fill"
				? "正在核对待补目标的最新原片…"
				: requestedSeconds === undefined
					? "正在查找原窗口内能放下的替换画面…"
					: "正在核对指定时长的替换画面…",
		);
		const replaced =
			target.kind === "replace"
				? baseline.arrangement.segments
						.find(({ id }) => id === target.segmentId)
						?.selection.pictures.find(({ id }) => id === target.pictureId)
				: undefined;
		const search = (window?: TimelineWindow) =>
			scopedSelection({
				run,
				segment: searchSegment,
				window: edit.nativeTarget && window ? { ...window, requireFullCoverage: true } : window,
				manuscript: baseline.arrangement.copy.text,
				copyRevision: baseline.arrangement.copy.revision,
				signal,
				usedSources: usedSemanticSources(
					baseline.arrangement.segments.map(({ selection }) => selection), segment.id,
				),
				replaceSource:
					requestedSeconds === undefined ? replaced?.source : undefined,
			});
		selection = await search(window);
	}
	let result: ReturnType<typeof plan>;
	try {
		result = plan({ selection });
	} catch (cause) {
		if (cause instanceof SemanticPictureEditError && (cause.code === "NO_CANDIDATE" || cause.code === "SEARCH_INCOMPLETE")) {
			const missing = cause.code === "NO_CANDIDATE";
			const detail = `文案段「${segment.text}」，画面目标「${requestedVisual ?? target.description}」：${cause.message}`;
			run.workbenchWait = { reason: missing ? "footage" : "index-or-frames", detail, segments: [segment.id] };
			await saveRevisionCheckpoint(run);
			return detail + (missing ? "。原轨已保留。可补充素材后继续，或指定新的替换条件。" : "。原轨已保留。恢复后可在同一调整里继续核对。");
		}

		if (
			!(cause instanceof SemanticPictureEditError) ||
			!cause.expansion ||
			target.kind !== "replace" || edit.nativeTarget
		)
			throw cause;
		const { picture, before, after } = cause.expansion;
		const range = ({ startSec, endSec }: TimelineWindow) =>
			`${displaySecond(startSec)}–${displaySecond(endSec)} 秒`;
		const impact = semanticPictureExpansionImpact({
			scene: baseline.snapshot.scene,
			elementId: target.elementId,
			window: { startSec: before.endSec, endSec: after.endSec },
		});
		const currentSegment = baseline.arrangement.segments.find(
			({ id }) => id === target.segmentId,
		)!;
		const details = [
			`原画面「${target.description}」占成片 ${range(before)}。替换候选「${picture.description}」来自 ${picture.source.sourceName} 原片 ${range({ startSec: picture.source.sourceIn, endSec: picture.source.sourceOut })}，将占成片 ${range(after)}，需要延长 ${displaySecond(after.endSec - before.endSec)} 秒。`,
			...impact.map(
				({ type, name, timeline, main }) =>
					`受影响${type}「${name.trim()}」在成片 ${range(timeline)}${main ? "（占用主轨）" : "（与延长画面同时播放）"}。`,
			),
			...(after.endSec > currentSegment.timeline.endSec
				? [
						`本段结束于 ${displaySecond(currentSegment.timeline.endSec)} 秒，延长会越过本段时间窗。`,
					]
				: []),
		].join("\n");
		if (
			after.endSec > currentSegment.timeline.endSec ||
			impact.some(({ main }) => main)
		) {
			return `${details}\n请先指明允许调整的范围，例如允许顺延哪段或应保留哪条音轨的位置。时间线等待你的决定。`;
		}
		result = plan({ selection, expandedEndSec: after.endSec });
		edit.request = { ...edit.request, preview: true };
		edit.expandedEndSec = after.endSec;
		edit.summary = details;
		run.arrangement = result.arrangement;
		return;
	}
	const revised = result.arrangement.segments.find(
		({ id }) => id === target.segmentId,
	)!;
	const details = revised.pictures
		.filter(({ pictureId }) => result.changes.pictureIds.includes(pictureId))
		.map(({ pictureId, timeline }) => {
			const picture = revised.selection.pictures.find(
				({ id }) => id === pictureId,
			)!;
			return `${picture.description}，${picture.source.sourceName} 原片 ${displaySecond(picture.source.sourceIn)}–${displaySecond(picture.source.sourceOut)} 秒，放在成片 ${displaySecond(timeline.startSec)}–${displaySecond(timeline.endSec)} 秒。`;
		});
	edit.summary = details.join("\n");
	run.arrangement = result.arrangement;
}

export async function recordSavedSemanticRevision(run: SemanticRun, scene: TScene, assets: MediaAsset[]) {
	const { arrangement, operationId, edit } = run;
	if (!edit || edit.request.preview || !arrangement)
		throw new Error("原调整缺少可核对的时间线编排。");
	const actual = readSemanticTimeline({ scene, arrangement, operationId, assets });
	return publishSemanticVersion({
		run: { ...run, arrangement },
		snapshot: { scene, settings: actual.generation.settings },
		revision: actual.revision,
		segmentElements: actual.segmentElements,
		sourceVersionNumber: "sourceVersion" in edit.request ? edit.request.sourceVersion : undefined,
	});
}

interface RevisionOptions {
	verifyProjectGrant?: () => Promise<void>;
	answer?: string;
	restart?: boolean;
	retryWrite?: boolean;
	run: SemanticRun;
	editor: EditorCore;
	signal: AbortSignal;
	status: (message: string) => void;
}

export async function executeSemanticRevision(options: RevisionOptions) {
	const { run, editor } = options;
	if (!run.workflow) return revise(options);
	const start = performance.now();
	const elapsed = options.restart && run.rolling?.core.wait?.kind === "timeout" ? 0 : run.rolling?.elapsedMs ?? 0;
	const signal = AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, taskTimeout - elapsed))]);
	bindAiOperation({ signal, operationId: run.operationId });
	bindModelLog(signal, { projectId: run.projectId, taskId: run.taskId, runId: run.operationId });
	const attempt = (run.rolling?.core.attempt ?? 0) + 1;
	const authorizedRetry = options.retryWrite === true ? run.rolling?.core.retry : undefined;
	return navigator.locks.request("rolling-edit/" + run.projectId + "/" + run.operationId, { signal }, async () => {
		const stopClock = trackAdjustmentTime({ run, elapsedMs: () => elapsed + Math.floor(performance.now() - start) });
		try {
			let retryWrite = !!authorizedRetry && authorizedRetry === run.rolling?.core.retry;
			for (;;) {
				try {
					signal.throwIfAborted();
					return await revise({ ...options, retryWrite, signal, attempt });
				} catch (error) {
					retryWrite = false;
					if (!(error instanceof ReviseCurrentPlan)) throw error;
					await persistAdjustment(run);
				}
			}
		} catch (error) {
			const cp = run.rolling;
			if (!cp || cp.core.phase === "completed") throw error;
			const timeout = signal.reason?.name === "TimeoutError";
			const detail = timeout ? "调整任务已超时，请确认是否重新开始。" : signal.aborted ? "调整已暂停。" :
				error instanceof Error ? error.message : String(error);
			const kind = timeout ? "timeout" : signal.aborted ? "user" : error instanceof RollingWait ? error.kind :
				detail.includes("额度耗尽") ? "budget" : "blocked";
			if (cp.core.phase !== "waiting") advance(cp, { type: "pause", kind, reason: detail });
			run.workbenchWait = { reason: kind === "missing" ? "footage" : "index-or-frames",
				detail, segments: run.edit?.target ? [run.edit.target.segmentId] : [] };
			const name = editor.project.getActiveOrNull()?.metadata.name ?? run.projectId;
			return { text: "「" + name + "」" + detail, semanticWaiting: true, semanticTaskId: run.taskId };
		} finally {
			try {
				if (run.rolling) await persistAdjustment(run);
			} finally { stopClock(); }
		}
	});
}

async function revise({ verifyProjectGrant, run, editor, signal, status, answer, restart, retryWrite, attempt }: RevisionOptions & { attempt?: number }) {
	const { projectId, taskId, operationId, sceneId, edit } = run;
	if (!edit) throw new Error("找不到原调整任务。");
	if (!edit.request.preview && edit.reviewOnly) throw new Error("本次调整为只读预览。");
	const already = await readSemanticPublication(run);
	if (already) {
		if (run.rolling?.core.pending) {
			const saved = await readSemanticVersion({ projectId, taskId, number: already.number });
			if (saved?.operationId !== operationId || saved.sceneId !== sceneId) throw new Error("调整结果与当前写入操作不符。");
			if (run.rolling.core.wait) advance(run.rolling, { type: "resume", attempt: attempt!, answer });
			confirmWrite(run.rolling, saved.revision);
		}
		return delivered({ projectId, card: already });
	}
	const baseline = await readSemanticVersion({
		projectId,
		taskId,
		number: edit.baselineVersion,
	});
	if (
		!baseline ||
		baseline.sceneId !== edit.baselineSceneId ||
		baseline.revision !== edit.baselineRevision
	)
		throw new Error("调整的原视频或修订已改变，请重新定位。");
	const reference =
		"sourceVersion" in edit.request
			? await readSemanticVersion({
					projectId,
					taskId,
					number: edit.request.sourceVersion,
				})
			: undefined;
	if ("sourceVersion" in edit.request && !reference)
		throw new Error(
			`该制作任务没有 V${edit.request.sourceVersion} 的保存记录。`,
		);
	if (edit.request.kind === "music_volume")
		return adjustMusicVolume({ run, editor, baseline, signal, status, answer, restart, attempt, retryWrite });
	const checkBaseline = async () => {
		if (edit.projectStep) {
			if (!verifyProjectGrant) throw new Error("工程编辑缺少当前回合的范围校验。");
			await verifyProjectGrant();
		}
		if (
			(await readLatestSemanticVersion({ projectId, taskId }))?.number !==
			baseline.number
		)
			throw new Error("此任务已保存更新的视频版本，请按最新版本重新定位。");
		if (edit.nativeTarget || edit.nativePatch) {
			const active = editor.scenes.getActiveSceneOrNull();
			if (editor.project.getActiveOrNull()?.metadata.id !== projectId || active?.id !== baseline.sceneId)
				throw new Error("原工作轨已经切换，请重新定位当前场景。");
			if (edit.nativeTarget) verifyNativeEditTarget(active, edit.nativeTarget);
			return;
		}
		const project = (await storageService.loadProject({ id: projectId }))
			?.project;
		const saved = project?.scenes.find(({ id }) => id === baseline.sceneId);
		const actual = editor.scenes
			.getScenes()
			.find(({ id }) => id === baseline.sceneId);
		if (
			editor.project.getActiveOrNull()?.metadata.id !== projectId ||
			!saved ||
			!actual ||
			timelineRevision(saved.tracks) !== baseline.revision ||
			timelineRevision(actual.tracks) !== baseline.revision
		)
			throw new Error("原时间线已在编辑器中更新，调整依据已失效。");
	};
	if (run.workflow) {
		if (!run.rolling?.core.pending) await checkBaseline();
		const cp = await startAdjustment({ run, baseline, signal, answer, restart, attempt });
		const pending = cp.core.pending;
		if (pending) {
			const project = (await storageService.loadProject({ id: projectId }))?.project;
			if (!project || pending.operationId !== operationId) throw new Error("调整操作待核对，原工程或写入意图不可用。");
			const scene = project.scenes.find(item => item.id === sceneId);
			if (scene) {
				const card = await recordSavedSemanticRevision(run, scene, editor.media.getAssets());
				confirmWrite(cp, timelineRevision(scene.tracks));
				return delivered({ projectId, card });
			}
			if (editor.scenes.getScenes().some(row => row.id === sceneId)) throw new Error("调整场景尚未完成持久化，不能重复写入。");
			await checkBaseline();
			advance(cp, { type: "receipt", operationId, result: "absent", fingerprint: pending.fingerprint });
		}
		requireWriteRetry(cp.core, retryWrite);
	}
	let undoSnapshot: SavedSemanticVersion | undefined;
	let undoMedia: SavedSemanticVersion | undefined;
	if (edit.request.kind === "undo" && (!run.arrangement || !edit.projectStep || !editor.scenes.getScenes().some(scene => scene.id === sceneId))) {
		const original = selectSemanticEdit(await readSemanticEdits({ projectId, taskId }), edit.request.ordinal, edit.request.filter);
		if (!original || original.operationId !== edit.request.operationId || original.undoneBy)
			return { text: "所选调整已撤销或范围已变化，请重新核对记录。" };
		const [before, after] = await Promise.all([original.baselineVersion, original.version].map((number) =>
			readSemanticVersion({ projectId, taskId, number })));
		if (!before || !after || after.operationId !== original.operationId ||
			after.edit?.baselineRevision !== before.revision || after.edit.baselineSceneId !== before.sceneId)
			throw new Error("该次调整的前后时间线回执不完整。");
		await checkBaseline();
		if (after.edit.request.kind === "music_volume") {
			const changes = after.edit.request.scope?.changes;
			if (!changes) throw new Error("原音量调整缺少实际音轨回执。");
			return adjustMusicVolume({ run, editor, baseline, signal, status, answer, restart, attempt, retryWrite,
				reverse: changes.map(change => ({ ...change, before: change.after, after: change.before })) });
		}
		if (after.edit.request.kind === "restore") {
			if (baseline.number !== after.number) return { semanticWaiting: true, semanticTaskId: taskId, text: "后续调整与整版恢复的影响范围重叠，请选择需保留的版本。" };
			undoSnapshot = before;
			run.arrangement = { ...before.arrangement, revision: baseline.arrangement.revision + 1 };
		} else {
			undoMedia = before;
			try {
				run.arrangement = undoSemanticArrangement({ before: before.arrangement, after: after.arrangement,
					current: baseline.arrangement, copyRevision: run.copyRevision });
			} catch (error) {
				if (!(error instanceof SemanticUndoConflict)) throw error;
				run.workbenchWait = { reason: "authorization", detail: error.message, segments: original.target ? [original.target.segmentId] : [] };
				await saveRevisionCheckpoint(run);
				return { semanticWaiting: true, semanticTaskId: taskId, text: error.message };
			}
		}
		const activeSources = new Set(baseline.arrangement.segments.flatMap(({ selection }) => selection.pictures.map(({ source }) => canonical(source))));
		for (const segment of run.arrangement.segments) {
			for (const { source } of segment.selection.pictures) {
				if (!activeSources.has(canonical(source))) await api.command({
					projectId, name: "inspect_semantic_picture", signal, input: {
						taskId: run.arrangement.mediaTaskId ?? taskId, skuId: run.arrangement.copy.skuId, source },
				});
			}
		}
		edit.summary = `已撤销第 ${original.ordinal} 次调整「${original.instruction}」。`;
		await saveRevisionCheckpoint(run);
	}
	if (!run.arrangement) {
		await checkBaseline();
		if (edit.request.kind === "restore") {
			run.arrangement = {
				...reference!.arrangement,
				revision: baseline.arrangement.revision + 1,
			};
			edit.summary = `已按 V${edit.request.sourceVersion} 的画面、字幕与原文恢复。`;
		} else if (edit.request.kind === "subtitle" && edit.target) {
			if (edit.nativeTarget?.elementId) {
				const { range, nativeSubtitleText: text } = edit;
				run.arrangement = { ...baseline.arrangement, revision: baseline.arrangement.revision + 1,
					segments: baseline.arrangement.segments.map(row => row.id === edit.target?.segmentId ? { ...row,
						subtitles: row.subtitles.map(card => range && range.start === card.range.start && range.end === card.range.end
							? { ...card, text } : card) } : row),
				};
			} else run.arrangement = arrangeSubtitleEdit({
				baseline: baseline.arrangement, request: edit.request, segmentId: edit.target.segmentId, range: edit.range,
			});
			edit.summary = edit.request.preview ? `字幕拟改为「${edit.request.replacement}」。` : "已更新指定字幕。";
		} else if (edit.request.kind === "copy")
			await prepareCopyEdit({ run, baseline, signal, status });
		else {
			const waiting = await preparePictureEdit({
				editor,
				run,
				baseline,
				reference,
				signal,
				status,
			});
			if (waiting) {
				await checkBaseline();
				if (run.workbenchWait?.reason === "footage" && run.originalMessage && visualDispatchCondition(run.originalMessage))
					return { text: waiting, visualConditionMatched: false };
				return { text: waiting, semanticWaiting: true, semanticTaskId: taskId };
			}
		}
		await saveRevisionCheckpoint(run);
	}
	delete run.workbenchWait;
	const arrangement = run.arrangement!;
	if (edit.request.preview) {
		await checkBaseline();
		const scope = edit.piProposal && edit.request.kind === "copy"
			? `原文「${edit.request.original}」${edit.request.replacement ? `拟改为「${edit.request.replacement}」` : "拟删除"}。\n`
			: "";
		const detail = edit.request.kind === "restore"
			? `拟恢复 V${edit.request.sourceVersion} 已保存的画面、字幕和原文。`
			: edit.summary ?? "已定位实际范围。";
		const summary = `V${baseline.number} 的调整方案\n${scope}${detail}`;
		if (edit.reviewOnly) return { text: summary, semanticTaskId: taskId };
		return {
			semanticProposal: operationId,
			...(edit.piProposal && { semanticTaskId: taskId }),
			text: `${summary}\n发送「确认执行方案」可保存新版本。`,
		};
	}
	if (run.workflow) {
		status("正在核对调整范围和实际画面变化…");
		await approveAdjustment({ run, editor, baseline, reference, signal, checkBaseline });
	}
	const name:
		| "timeline_restore"
		| "timeline_undo_edit"
		| "timeline_revise_copy"
		| "timeline_update_subtitle"
		| "timeline_replace_shot" =
		edit.request.kind === "undo" ? "timeline_undo_edit" : edit.request.kind === "restore"
			? "timeline_restore"
			: edit.request.kind === "copy"
				? "timeline_revise_copy"
				: edit.request.kind === "subtitle" ? "timeline_update_subtitle" : "timeline_replace_shot";
	const condition = run.originalMessage && visualDispatchCondition(run.originalMessage);
	const input = {
		projectId,
		taskId,
		format: SEMANTIC_CUT_FORMAT,
		sceneId,
		copyRevision: arrangement.copy.revision,
		arrangementRevision: arrangement.revision,
		baselineSceneId: baseline.sceneId,
		baselineVersion: baseline.number,
		expectedRevision: baseline.revision,
		...(edit.target && { target: edit.target }),
		...(edit.projectStep && { projectMessageId: edit.projectStep.messageId, projectStepId: edit.projectStep.stepId,
			projectStepSignature: edit.projectStep.signature, segmentPictureIds: edit.segmentPictureIds }),
		...(edit.request.kind === "undo" && { editOrdinal: edit.request.ordinal, originalOperationId: edit.request.operationId }),
		...(condition && { verifiedVisualCondition: { visual: edit.requestedVisual, shotNumber: condition.shotNumber } }),
		...(reference && { sourceVersion: reference.number }),
		...(edit.proposalId && { proposalId: edit.proposalId }),
		...(edit.piProposal && {
			authorizedEdit: edit.request,
			productionId: run.productionId,
			copyRange: edit.range,
			changedSegments: edit.changedSegments,
			sourceElementId: edit.sourceElementId,
		}),
		...(edit.expandedEndSec !== undefined && {
			expandedEndSec: edit.expandedEndSec,
		}),
	};
	const identity = {
		name,
		entry: "chat" as const,
		runId: operationId,
		input,
		projectId,
	};
	const reconcile = async () => {
		const prior = await readSemanticPublication(run);
		if (prior) return { result: "success" as const, value: prior };
		const project = (await storageService.loadProject({ id: projectId }))
			?.project;
		const scene = project?.scenes.find(({ id }) => id === sceneId);
		if (!scene) return;
		const value = await recordSavedSemanticRevision(run, scene, editor.media.getAssets());
		return { result: "success" as const, value };
	};
	const execute = async () => {
		const replay = await reconcile();
		if (replay) return replay;
		signal.throwIfAborted();
		try {
			await checkBaseline();
			status("正在保存调整后的视频版本…");
			await publishSemanticRevision({
				editor,
				baseline: { sceneId: baseline.sceneId, revision: baseline.revision },
				source: undoSnapshot ?? (edit.request.kind === "restore" ? reference! : baseline),
				kind: undoSnapshot || edit.request.kind === "restore" ? "restore" : "edit",
				reference: edit.request.kind === "reference" ? reference : undoMedia,
				arrangement,
				sceneId,
				operationId,
				mediaTaskId: arrangement.mediaTaskId ?? taskId,
				signal,
				durationConstraint: run.durationConstraint,
				...(edit.nativeTarget || edit.nativePatch ? { nativeEdit: {
					target: edit.nativeTarget, patch: edit.nativePatch, text: edit.nativeSubtitleText,
					verify: verifyProjectGrant,
					record: async patch => { edit.nativePatch = patch; await saveRevisionCheckpoint(run); },
				} } : {}),
				scope:
					edit.request.kind === "copy"
						? { kind: "copy", segmentIds: edit.changedSegments ?? [] }
						: edit.target
							? {
									kind: edit.request.kind === "subtitle" ? "subtitle" : "picture",
									segmentId: edit.target.segmentId,
									elementId: edit.target.elementId,
									segmentPictureIds: edit.segmentPictureIds,
									expandedEndSec: edit.expandedEndSec,
								}
							: undefined,
			});
		} catch (error) {
			if (!(error instanceof NativeEditConflict)) throw error;
			staleReason = error;
			return { result: "conflict" as const, value: null };
		}
		const result = await reconcile();
		if (!result) throw new Error("原生时间线的保存结果待核对。");
		return result;
	};
	const confirmation = issueEditorConfirmation({
		...identity,
		source: edit.projectStep && verifyProjectGrant
			? { kind: "project-turn", id: edit.projectStep.messageId, text: run.instruction }
			: { kind: "user-message", id: operationId, text: condition ? condition.source : run.instruction },
	});
	let staleReason: Error | undefined;
	const receipt = await runEditorTool({
		...identity,
		traceId: operationId,
		callId: operationId + "/timeline",
		operationId: "semantic-revision/" + operationId,
		confirmation,
		validateTarget: async () => {
			try {
				signal.throwIfAborted();
				await checkBaseline();
				return undefined;
			} catch (error) {
				staleReason = signal.aborted ? new Error("本次调整已取消。") :
					error instanceof Error ? error : new Error("调整的时间线修订已改变。");
				return { result: "conflict" as const, value: null };
			}
		},
		execute,
		reconcile,
		resumeAfterReconcile: !run.workflow || retryWrite === true ? execute : undefined,
	});
	if (receipt.status === "unknown" || receipt.status === "running") {
		const text = "正在核对是否写入。" + (receipt.message ?? "") + " 可继续核对本次调整。";
		if (run.rolling?.core.pending)
			advance(run.rolling, { type: "receipt", operationId, result: "unknown", fingerprint: run.rolling.core.pending.fingerprint });
		return { text, semanticWaiting: true, semanticTaskId: taskId };
	}
	if (receipt.status !== "completed" || !receipt.value)
		throw staleReason ?? new Error(receipt.message ?? "视频调整保存结果待核对。");
	if (run.rolling) {
		const version = await readSemanticVersion({ projectId, taskId, number: receipt.value.number });
		if (version?.operationId !== operationId || version.sceneId !== sceneId) throw new Error("调整版本仍待核对。");
		confirmWrite(run.rolling, version.revision);
	}
	const result = await delivered({ projectId, card: receipt.value });
	return {
		...result,
		text: [result.text, edit.summary].filter(Boolean).join("\n"),
	};
}
