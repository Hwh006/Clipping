import type { EditorCore } from "@/core";
import { readWorkTrack } from "@/lib/ad-timeline/production-track";
import { publishSemanticRevision } from "@/lib/ad-timeline/semantic-revision";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { projectTimelineWriteLock } from "@/lib/ad-timeline/write-lock";
import type { SceneTracks } from "@/timeline/types";
import type { SemanticArrangement } from "../../../../../../rust/ad-script/semantic-cut";
import {
	activeWorkChange,
	workPublicationId,
	type UndoSkip,
} from "../../../../../../rust/ad-script/production-track";
import {
	publishSemanticVersion,
	readLatestSemanticVersion,
	readSemanticPublication,
	saveSemanticRun,
	type SemanticRun,
} from "./semantic-ledger";
import type { PiExecutionAttempt } from "./pi-recovery";

export async function readChangeBaseline(
	run: SemanticRun,
	editor: EditorCore,
	attempt: PiExecutionAttempt,
) {
	const track = run.track!;
	const publicationId = workPublicationId(run);
	const live = await readWorkTrack({
		editor,
		projectId: run.projectId,
		sceneId: run.sceneId,
	});
	const previousChange = activeWorkChange(track);
	// A later draft may replace a provisional correction before its first native write.
	if (!live && previousChange?.forkPending && previousChange.baseline) {
		const base = previousChange.baseline;
		const sourceArrangement =
			previousChange.baselineArrangement ?? track.arrangement;
		const scene = await readWorkTrack({
			editor,
			projectId: run.projectId,
			sceneId: base.sceneId,
		});
		const latest = await readLatestSemanticVersion(run);
		if (
			!scene ||
			!sourceArrangement ||
			(latest?.number ?? 0) !== previousChange.baselineVersion ||
			readSemanticTimeline({
				scene,
				arrangement: sourceArrangement,
				operationId: base.operationId,
			}).revision !== base.revision
		)
			throw new Error("原工作轨基线已变化，请核对当前版本和待办。");
		track.pending = undefined;
		return {
			saved: undefined,
			latest,
			baseline: base,
			baseSceneId: base.sceneId,
			inheritedFork: true,
			sourceArrangement,
		};
	}
	const marker = live?.tracks.main.adSemanticGeneration;
	if (track.pending) {
		const pending = track.pending;
		if (live && marker?.operationId === pending.operationId) {
			const receipt = readSemanticTimeline({
				scene: live,
				arrangement: pending.arrangement,
				operationId: pending.operationId,
			});
			track.writes.push({
				operationId: pending.operationId,
				segmentId: pending.segmentId,
				revision: receipt.revision,
			});
			track.arrangement = pending.arrangement;
			if (previousChange) previousChange.forkPending = false;
		} else if (marker?.operationId !== track.writes.at(-1)?.operationId)
			throw new Error("原写入的结果尚未查明，请先按原操作核对工作轨。");
		track.pending = undefined;
	}
	// A final native write may have completed before its version receipt reached the conversation.
	if (
		track.finalizing &&
		live &&
		marker?.operationId === publicationId &&
		run.arrangement &&
		!(await readSemanticPublication({ ...run, operationId: publicationId }))
	) {
		const receipt = readSemanticTimeline({
			scene: live,
			arrangement: run.arrangement,
			operationId: publicationId,
		});
		await publishSemanticVersion({
			sourceOperationId: run.operationId,
			run: { ...run, operationId: publicationId, arrangement: run.arrangement },
			snapshot: { scene: live, settings: marker.settings },
			revision: receipt.revision,
			segmentElements: receipt.segmentElements,
			attempt,
		});
	}
	const saved = await readSemanticPublication({
		...run,
		operationId: publicationId,
	});
	const latest = await readLatestSemanticVersion(run);
	if (
		latest &&
		!saved &&
		latest.sceneId !== activeWorkChange(track)?.baseline?.sceneId
	)
		throw new Error("本任务已有其他制作结果，请先核对当前交付版本。");
	if (saved && latest) track.arrangement = latest.arrangement;
	const baseSceneId = saved && latest ? latest.sceneId : run.sceneId;
	const sourceScene =
		baseSceneId === run.sceneId
			? live
			: await readWorkTrack({
					editor,
					projectId: run.projectId,
					sceneId: baseSceneId,
				});
	const sourceOperation =
		saved && latest ? latest.operationId : track.writes.at(-1)?.operationId;
	const sourceRevision =
		saved && latest ? latest.revision : track.writes.at(-1)?.revision;
	let baseline;
	if (sourceScene && sourceOperation && sourceRevision && track.arrangement) {
		const receipt = readSemanticTimeline({
			scene: sourceScene,
			arrangement: track.arrangement,
			operationId: sourceOperation,
		});
		if (receipt.revision !== sourceRevision)
			throw new Error("当前时间轴已有手动修改，请核对要恢复的段与现有元素。");
		baseline = {
			sceneId: baseSceneId,
			revision: receipt.revision,
			operationId: sourceOperation,
		};
	} else if (sourceScene || sourceOperation || sourceRevision)
		throw new Error("当前工作轨与原操作回执不一致，请先恢复原操作核对结果。");
	return {
		saved,
		latest,
		baseline,
		baseSceneId,
		inheritedFork: false,
		sourceArrangement: track.arrangement,
	};
}

export async function restoreSkippedCheckpoint(
	run: SemanticRun,
	request: UndoSkip,
	editor: EditorCore,
	attempt: PiExecutionAttempt,
) {
	const track = run.track;
	const prepared = run.prepared;
	if (
		run.taskId !== request.taskId ||
		run.projectId !== request.projectId ||
		!track ||
		!prepared ||
		!request.userMessageId ||
		!request.originalMessageId
	)
		throw new Error("改口所指的任务或原答复不存在。");
	if (
		track.skipRestorations?.some(
			(r) => r.userMessageId === request.userMessageId,
		)
	)
		return;
	const segment = prepared.segments.find((s) => s.id === request.segmentId);
	if (segment?.criteriaRevision !== request.criteriaRevision)
		throw new Error("该段已改稿，请按最新文案指定要恢复的段和画面目标。");
	const skip = track.skips.find(
		(s) =>
			s.segmentId === request.segmentId &&
			s.userMessageId === request.originalMessageId &&
			s.criteriaRevision === request.criteriaRevision,
	);
	const originalDecision =
		track.decision?.userMessageId === request.originalMessageId &&
		track.decision?.segmentId === request.segmentId;
	if (
		!skip &&
		!originalDecision &&
		!(
			track.gap?.segmentId === request.segmentId &&
			track.gap.criteriaRevision === request.criteriaRevision
		)
	)
		throw new Error(
			"原跳过未在此段的工作轨中读回，请打开该任务的最近一次选择。",
		);
	const {
		saved,
		latest,
		baseline,
		baseSceneId,
		inheritedFork,
		sourceArrangement,
	} = await readChangeBaseline(run, editor, attempt);
	if (
		latest &&
		saved &&
		(latest.arrangement.copy.text !== prepared.copy.text ||
			latest.arrangement.copy.revision !== prepared.copy.revision ||
			latest.arrangement.segments.some((s) => s.id === segment.id))
	)
		throw new Error(
			"当前版本已改稿或恢复了该段，请在最新版本中指定要保留的文案和画面。",
		);
	// A retracted choice reopens only its scoped segment. Earlier/later footage receipts remain evidence.
	const fork = Boolean(
		baseline &&
		(saved ||
			inheritedFork ||
			prepared.segments
				.slice(prepared.segments.indexOf(segment) + 1)
				.some((s) => track.writes.some((w) => w.segmentId === s.id))),
	);
	track.latestChangeId = request.userMessageId;
	track.skipRestorations = [
		...(track.skipRestorations ?? []),
		{
			...request,
			priorSkip: skip,
			baselineVersion: latest?.number ?? 0,
			baseline,
			forkPending: fork,
			baselineArrangement: inheritedFork ? sourceArrangement : undefined,
		},
	];
	if (fork) {
		run.sceneId = crypto.randomUUID();
		if (
			run.generationApproval?.sceneId === baseSceneId &&
			run.generationApproval.copyRevision === run.copyRevision
		)
			run.generationApproval = {
				...run.generationApproval,
				sceneId: run.sceneId,
				eventId: request.userMessageId,
			};
	}
	if (skip?.impact?.duration) run.durationConstraint = skip.impact.duration;
	segment.criteriaRevision =
		1 + Math.max(...prepared.segments.map((s) => s.criteriaRevision));
	track.skips = track.skips.filter((s) => s !== skip);
	track.verifiedVersion = undefined;
	track.finalizing = false;
	track.gap = undefined;
	track.decision = undefined;
	track.repair = undefined;
	run.workbenchWait = undefined;
	run.selections = run.selections?.filter((s) => s.segmentId !== segment.id);
	await saveSemanticRun(run, attempt);
}

/** Build the corrected scene from the current verified baseline. Retain its original scene, source ranges and edits. */
export async function writeRestoredTrack(
	run: SemanticRun,
	editor: EditorCore,
	arrangement: SemanticArrangement,
	operationId: string,
	verify: () => Promise<void>,
	signal: AbortSignal,
	audioTracks?: SceneTracks["audio"],
) {
	const correction = activeWorkChange(run.track)!;
	const base = correction.baseline!;
	const before = correction.baselineArrangement ?? run.track!.arrangement!;
	return navigator.locks.request(
		projectTimelineWriteLock(run.projectId),
		{ signal },
		async () => {
			await verify();
			const scene = await readWorkTrack({
				editor,
				projectId: run.projectId,
				sceneId: base.sceneId,
			});
			if (!scene) throw new Error("原工作轨已不可读，请打开保存版本核对。");
			const readback = readSemanticTimeline({
				scene,
				arrangement: before,
				operationId: base.operationId,
			});
			if (readback.revision !== base.revision)
				throw new Error("工程修订已变化，请再次核对本段的恢复范围。");
			const source = {
				format: before.format,
				number: correction.baselineVersion,
				operationId: base.operationId,
				sceneId: base.sceneId,
				revision: base.revision,
				createdAt: 0,
				arrangement: before,
				snapshot: { scene, settings: readback.generation.settings },
				segmentElements: readback.segmentElements,
			};
			await publishSemanticRevision({
				editor,
				baseline: base,
				source,
				arrangement,
				sceneId: run.sceneId,
				operationId,
				mediaTaskId: run.taskId,
				signal,
				correction: { verify, audioTracks },
				title: "文案直剪 · 恢复原段",
			});
			const saved = await readWorkTrack({
				editor,
				projectId: run.projectId,
				sceneId: run.sceneId,
			});
			if (!saved) throw new Error("正在核对恢复操作的时间轴回执。");
			return {
				scene: saved,
				receipt: readSemanticTimeline({
					scene: saved,
					arrangement,
					operationId,
					assets: editor.media.getAssets(),
				}),
			};
		},
	);
}
