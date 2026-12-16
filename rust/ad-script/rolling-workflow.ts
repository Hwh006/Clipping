import { startRolling, stepRolling, type PauseKind, type RollingEvent, type RollingInput, type RollingState } from "./rolling-core";
import type { CurrentPlan } from "./rolling-plan";
import type { RollingSession, ExecutionReply, ReflectReply } from "./rolling-agent";
import type { SemanticArrangement, SemanticCopy, ArrangedSegment, SegmentSelection, TimelineWindow } from "./semantic-cut";
import type { SpeechWord } from "./audio/alignment";
import { assembleSemanticTimeline, type SemanticTimelineInput } from "./semantic-timeline";

export type AudioWindow = NonNullable<SemanticTimelineInput["audioAlignment"]>[number];
export interface RollingCheckpoint {
	core: RollingState;
	current?: CurrentPlan;
	session?: RollingSession;
	sessions: RollingSession[];
	feedback?: string;
	replan?: string;
	elapsedMs: number;
	audio?: { words: SpeechWord[]; durationSec: number; assetId: string };
	preview?: SemanticArrangement;
}

export class RollingWait extends Error {
	constructor(readonly kind: PauseKind, reason: string, readonly targetId?: string) {
		super(reason);
	}
}

export const taskTimeout = 30 * 60_000;
export const toolTimeout = 5 * 60_000;

export function advance(cp: RollingCheckpoint, event: RollingEvent) {
	cp.core = stepRolling(cp.core, event);
}

export function resumeWorkflow(
	cp: RollingCheckpoint | undefined, input: RollingInput, answer?: string, restart = false,
): RollingCheckpoint {
	if (!cp) return { core: startRolling(input), sessions: [], elapsedMs: 0 };
	const state = cp.core;
	if (state.projectId !== input.projectId || state.taskId !== input.taskId || state.sceneId !== input.sceneId ||
		state.runId !== input.runId || state.mode !== input.mode || state.copyRevision !== input.copyRevision ||
		state.manuscript !== input.manuscript || JSON.stringify(state.targets ?? []) !== JSON.stringify(input.targets ?? []))
		throw new Error("当前任务、目标场景或稿件与恢复点不符。");
	if (state.wait) {
		if (state.wait.kind === "timeout" && !restart) throw new RollingWait("timeout", state.wait.reason);
		advance(cp, { type: "resume", attempt: input.attempt, answer });
		if (state.wait.kind === "timeout" && restart) {
			cp.elapsedMs = 0;
			if (cp.session) {
				cp.sessions.push(cp.session);
				cp.session = { ...cp.session, sessionId: crypto.randomUUID(), budget: { main: {}, editor: {} } };
			}
		}
		if (answer) cp.feedback = [cp.feedback, state.wait.reason, "用户答复：" + answer].filter(Boolean).join("\n");
	} else if (state.phase !== "completed" && state.attempt !== input.attempt) {
		advance(cp, { type: "takeover", attempt: input.attempt });
	}
	return cp;
}

export function reportProgress(cp: RollingCheckpoint, reply: ExecutionReply | ReflectReply) {
	cp.session = reply.state;
	cp.feedback = reply.detail;
	switch (reply.status) {
		case "revise_plan": cp.replan = reply.detail; break;
		case "missing": throw new RollingWait("missing", reply.detail, reply.targetId);
		case "pending": case "blocked": throw new RollingWait("blocked", reply.detail);
		case "timeout": throw new RollingWait("timeout", reply.detail);
		case "exhausted": throw new RollingWait("budget", reply.detail);
		case "passed": case "failed": case "needs_evidence":
			advance(cp, { type: "reflect", actor: "main", fingerprint: reply.fingerprint,
				result: reply.status, reason: reply.detail, evidence: reply.evidence });
			if (reply.status === "needs_evidence") throw new RollingWait("blocked", reply.detail);
	}
}

/** Only the existing cut is authorized. Never treat retained images as proof of additional targets. */
export function retainedCut(
	input: Pick<import("./rolling-agent").CurrentInput, "projectId" | "taskId" | "skuId" | "segment" | "copyRevision" | "allowedAssetIds" | "excludedAssetIds">,
	saved?: Pick<SegmentSelection, "pictures" | "publishRevision">, window?: TimelineWindow,
): SegmentSelection {
	const { projectId, taskId, skuId, segment, copyRevision, allowedAssetIds, excludedAssetIds } = input;
	if (!saved?.pictures.length || saved.pictures.some(({ source }) => excludedAssetIds?.includes(source.assetId) ||
		allowedAssetIds && !allowedAssetIds.includes(source.assetId)))
		throw new Error("需保留的画面不可读或已不在当前项目的授权范围内。");
	if (segment.targets.length !== 1) throw new Error("保留区间未获授权增加新的画面目标。");
	const duration = saved.pictures.reduce((sum, { source }) => sum + (source.sourceOut - source.sourceIn), 0);
	if (window && Math.abs(duration - (window.endSec - window.startSec)) > 1 / 120000)
		throw new Error("原画面合计 " + duration.toFixed(3) + " 秒，当前时间窗需要 " +
			(window.endSec - window.startSec).toFixed(3) + " 秒。请确认是否允许调整本段画面。");
	const targetId = segment.targets[0].id;
	return { ...saved, projectId, taskId, skuId, protocol: "v3.6.2", mode: "generate", segmentId: segment.id,
		criteriaRevision: segment.criteriaRevision, copyRevision, outputWindowSec: duration,
		pictures: saved.pictures.map(p => ({ ...p, targetIds: [targetId], ...(p.sourceDurationSec === undefined && { retainedLegacyProof: true }) })),
		coverage: [{ targetId, status: "covered", pictureIds: saved.pictures.map(p => p.id) }] };
}

/** The saved work track contains exactly the validated prefix. Full text stays in the plan context. */
export function prepareCurrentCut(
	copy: SemanticCopy, current: CurrentPlan, selection: SegmentSelection,
	previous?: SemanticArrangement, audio?: AudioWindow, mediaTaskId?: string,
): SemanticArrangement {
	const { segment, captions } = current;
	const prior = previous?.segments ?? [];
	if ((prior.at(-1)?.range.end ?? 0) !== segment.range.start ||
		previous && (previous.copy.revision !== copy.revision || previous.copy.text !== copy.text.slice(0, segment.range.start)))
		throw new Error("工作轨已写原文与当前采用稿不一致。");
	const rows = [...prior, segment];
	const arrangement = assembleSemanticTimeline({
		projectId: selection.projectId, taskId: selection.taskId, revision: copy.revision,
		copy: { ...copy, text: copy.text.slice(0, segment.range.end) },
		segments: rows, selections: [...prior.map(row => row.selection), selection],
		captions: [...prior.map(row => ({ segmentId: row.id, ranges: row.subtitles.map(card => card.range) })),
			{ segmentId: segment.id, ranges: audio?.subtitles.map(card => card.range) ?? captions }],
		...(audio && { hasNarration: true, audioAlignment: [
			...prior.map(row => ({ segmentId: row.id, timeline: row.timeline, subtitles: row.subtitles })), audio,
		] }),
	});
	// Only append. Never overwrite the saved timings, observations or subtitles of an earlier segment.
	arrangement.segments.splice(0, prior.length, ...prior);
	if (mediaTaskId) arrangement.mediaTaskId = mediaTaskId;
	return arrangement;
}

export function pictureProjection(rows: ArrangedSegment[]) {
	return rows.flatMap(row => row.pictures.map(({ timeline }, index) => {
		const { assetId, publishedRunId, sourceFingerprint, sourceIn, sourceOut } = row.selection.pictures[index].source;
		return { segmentId: row.id, assetId, publishedRunId, sourceFingerprint, sourceIn, sourceOut, timeline };
	}));
}

export function proposalView({ timeline, pictures, subtitles }: ArrangedSegment) {
	return { timeline, pictures, subtitles };
}

export function confirmWrite(cp: RollingCheckpoint, revision: string) {
	const pending = cp.core.pending;
	if (!pending) throw new Error("找不到待核对的写入意图。");
	advance(cp, { type: "receipt", result: "success", operationId: pending.operationId,
		fingerprint: pending.fingerprint, revision });
	if (cp.session) cp.sessions.push(cp.session);
	cp.session = undefined;
	cp.feedback = undefined;
	cp.preview = undefined;
	cp.current = undefined;
	cp.replan = undefined;
}
