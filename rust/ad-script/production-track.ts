import { sameGapImpact, type GapImpact } from "./gap-impact";
import type { SemanticArrangement, SemanticSegment } from "./semantic-cut";

export interface GapReference {
	segmentId: string;
	targetId?: string;
	queryId?: string;
	criteriaRevision: number;
}

export interface GapDecision extends GapReference {
	type: "skip" | "revise";
	acceptedImpact?: GapImpact;
	text?: string;
	userMessageId: string;
}

export interface UndoSkip {
	projectId: string;
	taskId: string;
	segmentId: string;
	criteriaRevision: number;
	originalMessageId: string;
	userMessageId: string;
}

export interface SegmentWrite {
	operationId: string;
	segmentId: string;
	revision: string;
}

interface WorkChange {
	userMessageId: string;
	baselineVersion: number;
	baseline?: { sceneId: string; revision: string; operationId: string };
	forkPending?: boolean;
	baselineArrangement?: SemanticArrangement;
}
export interface SkipRestoration extends UndoSkip, WorkChange { priorSkip?: ProductionTrack["skips"][number] }
export interface ManuscriptAdoption extends WorkChange {
	source: import("./task-manuscript").DraftReference;
	previousSource?: import("./task-manuscript").DraftReference;
	previousRevision: number;
	copyRevision: number;
	affected: string[];
	retainedWrites: SegmentWrite[];
	supersededWrites: SegmentWrite[];
	supersededSkips: ProductionTrack["skips"];
}
export function activeWorkChange(track?: ProductionTrack): WorkChange | undefined {
	return track?.manuscriptAdoptions?.find(row => row.userMessageId === track.latestChangeId) ?? track?.skipRestorations?.at(-1);
}
export function workPublicationId(run: { operationId: string; track?: ProductionTrack; slotChangeId?: string }) {
	const correction = activeWorkChange(run.track);
	if (!correction) return run.slotChangeId ? `${run.operationId}/slots/${run.slotChangeId}` : run.operationId;
	const kind = run.track?.manuscriptAdoptions?.some(row => row.userMessageId === correction.userMessageId) ? "manuscript" : "restore";
	return `${run.operationId}/${kind}/${correction.userMessageId}`;
}

export interface ProductionTrack {
	skipRestorations?: SkipRestoration[];
	manuscriptAdoptions?: ManuscriptAdoption[];
	latestChangeId?: string;
	writes: SegmentWrite[];
	skips: (GapReference & { userMessageId: string; reason: string; impact?: GapImpact })[];
	arrangement?: SemanticArrangement;
	pending?: { operationId: string; segmentId: string; arrangement: SemanticArrangement };
	gap?: GapReference & { canSkip: boolean; reason: string; impact?: GapImpact };
	decision?: GapDecision;
	revisions?: { segmentId: string; before: string; after: string; userMessageId: string }[];
	verifiedVersion?: number;
	/** Check the original save operation after a missing acknowledgement. */
	finalizing?: boolean;
	runs?: { sequence: number; events: unknown[]; used: unknown; reason: string; error?: string }[];
	repair?: { segmentId: string; reason: string; cues: { targetId: string; startSec: number; endSec: number }[] };
	calls?: { callId: string; name: string; stage: string; target?: string; available: string[]; status: string; nextStage?: string; elapsedMs: number; args?: Record<string, unknown>; value: unknown }[];
}

export function nextTrackSegment(segments: SemanticSegment[], track: ProductionTrack) {
	const done = new Set([...track.writes, ...track.skips].map(({ segmentId }) => segmentId));
	return segments.find(({ id }) => !done.has(id));
}

export function validateGapDecision(track: ProductionTrack, decision: GapDecision) {
	const gap = track.gap;
	if (!gap || !decision.userMessageId.trim() || decision.segmentId !== gap.segmentId ||
		decision.targetId !== gap.targetId || decision.queryId !== gap.queryId || decision.criteriaRevision !== gap.criteriaRevision)
		throw new Error("这条补答对应的查片位置或修订已变化，请核对当前问题。");
	if (decision.type === "skip" && (!gap.canSkip && !gap.impact || !sameGapImpact(gap.impact, decision.acceptedImpact)))
		throw new Error("跳过会影响配音、字幕或硬时长，请先确认这些限制的处理方式。");
	if (decision.type === "revise" && (!decision.text?.trim() || decision.text.length > 20000))
		throw new Error("请给出当前段的完整替换文案。");
}

export const productionReadTools = ["context_get", "project_memory_list", "product_list", "product_lookup", "asset_list", "asset_get", "manuscript_get", "timeline_get"] as const;
export const productionActions = {
	adopt: "manuscript_adopt",
	analyze: "analyze_manuscript",
	narration: "narration_generate",
	align: "narration_align",
	search: "select_semantic_segment",
	write: "timeline_write_segment",
	decision: "task_segment_update",
	save: "timeline_save",
	verify: "timeline_get",
} as const;
export type ProductionStage = keyof typeof productionActions;
export function eligibleProductionTools(stage: ProductionStage): string[] {
	return [...new Set([...productionReadTools, "task_report_memory_conflict", productionActions[stage],
		...(stage === "search" ? ["task_search_clue"] : []), ...(stage === "narration" ? ["narration_voices"] : [])])];
}
