import type { QueryIntentTask } from "./intent-recognition";
import type { TaskCheckpoint } from "./query-rewrite";
import type { SemanticSegment } from "./semantic-cut";

export type ContinuationTurn = {
	messageId: string;
	rawText: string;
	source?: "verified-worker-fact";
	intent: string;
	checkpoint: TaskCheckpoint;
	action: "resume" | "add_search_clue" | "adopt_draft" | "answer";
	terms?: string[];
};

export function canRefreshTaskContinuation(action: unknown, before: TaskCheckpoint, after: TaskCheckpoint) {
	if (before.projectId !== after.projectId || before.taskId !== after.taskId ||
		before.operationId !== after.operationId || before.productionId !== after.productionId) return false;
	if (action === "resume") return true;
	return (action === "add_search_clue" || action === "update_conditions") && !!after.segmentId && !!after.targetId &&
		before.segmentId === after.segmentId && before.targetId === after.targetId;
}

export function bindTaskContinuation(task: QueryIntentTask, checkpoints: TaskCheckpoint[], explicitProjectIds: string[]) {
	const ref = task.continuation;
	if (!ref) return;
	const checkpoint = checkpoints.find(c => c.taskId === ref.taskId && c.operationId === ref.operationId);
	if (!checkpoint || (explicitProjectIds.length && !explicitProjectIds.includes(checkpoint.projectId)) ||
		(ref.action === "add_search_clue" && ref.targetId && checkpoint.targetId !== ref.targetId))
		throw new Error("所指任务与当前项目、待办或检查点不符，请核对要继续的任务。");
	if (ref.action === "add_search_clue" && (!checkpoint.targetId || !checkpoint.segmentId ||
		!ref.terms?.some(term => typeof term === "string" && term.trim())))
		throw new Error("补充检索需要有效的画面目标和检索线索。");
	return checkpoint;
}

export interface SearchClue {
	messageId: string;
	targetId: string;
	previousRevision: number;
	terms: string[];
}

export function supplementTarget(segment: SemanticSegment, turn: ContinuationTurn) {
	const { checkpoint, terms } = turn;
	if (segment.searchClues?.some(c => c.messageId === turn.messageId)) return segment;
	if (segment.id !== checkpoint.segmentId ||
		!segment.targets.some(t => t.id === checkpoint.targetId) || !terms?.length)
		throw new Error("待查目标已变化，请核对当前任务。");
	const clue = { messageId: turn.messageId, targetId: checkpoint.targetId!, previousRevision: segment.criteriaRevision, terms };
	return { ...segment, criteriaRevision: segment.criteriaRevision + 1, searchClues: [...(segment.searchClues ?? []), clue] };
}
