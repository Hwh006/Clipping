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

export function bindTaskContinuation(task: QueryIntentTask, checkpoints: TaskCheckpoint[], explicitProjectIds: string[]) {
	const ref = task.continuation;
	if (!ref) return;
	if (/(?:只|仅)(?:想|要|需|用)?(?:查询?|看|找)(?:一下|些)?(?:素材|原片|画面)|(?:另做|另剪|新做|新剪)(?:一条|一个|一支)/u.test(task.user_request))
		throw new Error("本轮明确指定了独立查询或新制作，请重新核对任务归属。");
	const checkpoint = checkpoints.find(c => c.taskId === ref.taskId && c.operationId === ref.operationId);
	if (!checkpoint || (explicitProjectIds.length && !explicitProjectIds.includes(checkpoint.projectId)) ||
		(ref.targetId && checkpoint.targetId !== ref.targetId))
		throw new Error("所指任务与当前项目、待办或检查点不符，请核对要继续的任务。");
	if (ref.action === "add_search_clue" && (!checkpoint.targetId || !checkpoint.segmentId ||
		!["footage", "index-or-frames", "paused"].includes(checkpoint.stage) || !ref.terms?.length ||
		ref.terms.length > 8 || ref.terms.some(term => !task.user_request.includes(term))))
		throw new Error("查片线索需要对应原话和一个可核实的待查画面目标。");
	return checkpoint;
}

export interface SearchClue {
	messageId: string;
	targetId: string;
	previousRevision: number;
	terms: string[];
}

export function supplementTarget(segment: SemanticSegment, turn: ContinuationTurn) {
	const prior = segment as SemanticSegment & { searchClues?: SearchClue[] };
	const { checkpoint, terms } = turn;
	if (prior.searchClues?.some(c => c.messageId === turn.messageId)) return prior;
	if (segment.id !== checkpoint.segmentId || segment.criteriaRevision !== checkpoint.criteriaRevision ||
		!segment.targets.some(t => t.id === checkpoint.targetId) || !terms?.length)
		throw new Error("待查目标或筛选修订已变化，请核对当前任务。");
	const clue = { messageId: turn.messageId, targetId: checkpoint.targetId!, previousRevision: segment.criteriaRevision, terms };
	return { ...segment, criteriaRevision: segment.criteriaRevision + 1, searchClues: [...(prior.searchClues ?? []), clue] };
}
