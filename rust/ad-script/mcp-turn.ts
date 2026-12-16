import type { IntentDispatchReceipt } from "./multi-intent-dispatch";

type Row = {
	id: string;
	role: "user" | "assistant";
	state: "running" | "done" | "stopped" | "error";
	text: string;
	projectId: string;
	sourceMessageId?: string;
	continuationParentId?: string;
	projectBatch?: { parent: string };
	queryTask?: { parentId: string; task: { query_task_id: string }; receipt?: IntentDispatchReceipt };
	projectTurn?: {
		clarification?: { question: string };
		receipts: { name: string; status: string }[];
	};
	projectAgentReview?: { text: string };
	semanticCard?: { number: number; taskId: string; sceneId: string; operationId: string };
	semanticWaiting?: boolean;
	semanticProposal?: string;
	waitingSlot?: unknown;
	pendingProject?: unknown;
	pendingBrief?: unknown;
};

// A finished main turn may still have queued work. Only an actual worker
// receipt or a published card is evidence of a delivered operation.
export function mcpTurnStatus(messages: Row[], messageId: string) {
	const rows = messages.filter(row => row.role === "assistant" && (
		row.sourceMessageId === messageId || row.continuationParentId === messageId ||
		row.queryTask?.parentId === messageId || row.projectBatch?.parent === messageId
	));
	const steps = rows.map(row => {
		const receipt = row.queryTask?.receipt;
		const state = row.state === "error" ? "failed" : row.state === "stopped" ? "stopped" :
			row.state === "running" ? "running" : receipt?.state ?? (row.queryTask ? "queued" :
			row.semanticWaiting || row.waitingSlot || row.pendingProject || row.pendingBrief ||
			row.projectTurn?.clarification || row.semanticProposal ? "waiting" :
			row.semanticCard ? "succeeded" : "replied");
		return {
			messageId: row.id, projectId: row.projectId, stepId: row.queryTask?.task.query_task_id,
			operationId: row.sourceMessageId, state, text: row.text, review: row.projectAgentReview?.text,
			tools: row.projectTurn?.receipts.map(({ name, status }) => ({ name, status })),
			result: receipt?.result, delivery: row.semanticCard ?? receipt?.result?.delivery,
		};
	});
	const states = new Set(steps.map(step => step.state));
	const state = !steps.length ? "unknown" : states.has("running") || states.has("queued") ? "running" :
		states.has("stopped") ? "stopped" : states.has("failed") ? "failed" : states.has("waiting") ? "waiting" :
		states.has("blocked") ? "blocked" : states.has("succeeded") ? "completed" :
		states.has("skipped") ? "skipped" : "replied";
	return { messageId, state, steps };
}
