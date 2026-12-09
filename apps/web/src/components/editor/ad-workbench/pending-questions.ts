import {
	acceptQuestion, captureQuestion, claimQuestionDecision, recordQuestionResult, routeQuestions, syncQuestions,
	type QuestionAction, type QuestionDecision, type QuestionLedger, type QuestionObservation, type SentQuestionMessage,
} from "../../../../../../rust/ad-script/pending-questions";
import type { Chat } from "./chat-sidebar";
import type { SemanticRun } from "./semantic-ledger";

type Conversation = Chat & { questionLedger?: QuestionLedger };
type Message = Chat["messages"][number] & { semanticSegmentNumber?: number; semanticQuestionRevision?: number };
function questionFromMessage(chat: Conversation, m: Message): QuestionObservation | undefined {
	if (m.role !== "assistant" || m.continuedBy || m.semanticCard || m.state !== "done") return;
	const production = m.productionId ? chat.productions?.[m.productionId] : undefined;
	if (production && (production.targetProjectId ?? production.projectId) !== m.projectId) return;
	const taskId = m.semanticTaskId ?? production?.taskId ?? m.taskId;
	const gap = m.semanticGap;
	const kind = gap ? "gap" : m.semanticApproval ? "approval" : m.semanticDurationChoice ? "duration" : m.waitingSlot ? "slot" : undefined;
	if (!kind) return;
	let revision: unknown;
	if (kind === "slot") {
		const binding = chat.bindings[m.projectId];
		const wait = [production?.pending, binding?.pending, ...(binding?.suspended ?? [])].find(p => p?.runId === m.runId && p.slot?.field === m.waitingSlot?.field);
		if (!wait) return;
		revision = [m.id, m.waitingSlot?.field, m.waitingSlot?.choices, m.waitingSlot?.resource, m.waitingSlot?.semanticChoice];
	} else {
		if (!m.semanticWaiting || !taskId || !m.sourceMessageId) return;
		revision = gap ? [gap.segmentId, gap.targetId, gap.criteriaRevision, gap.queryId, gap.canSkip,
			gap.impact?.duration, gap.impact?.narration, gap.impact?.retainSubtitles] : [m.semanticQuestionRevision ?? m.text];
	}
	const sourceId = m.sourceMessageId ?? m.runId;
	const id = JSON.stringify([m.projectId, taskId ?? m.runId, sourceId, kind, revision, ...(m.continuationParentId ? [m.id] : [])]);
	const number = m.semanticSegmentNumber ?? Number(m.text.match(/第\s*(\d+)\s*段/u)?.[1]);
	return { id, messageId: m.id, projectId: m.projectId, taskId: taskId ?? m.runId, productionId: m.productionId, sourceId,
		kind, prompt: m.text, ...(Number.isInteger(number) && number > 0 && { segmentNumber: number }), ...(gap && { gap }) };
}
export function syncChatQuestions(chat: Conversation) {
	const observations = chat.messages.flatMap(m => questionFromMessage(chat, m) ?? []);
	return { ...chat, questionLedger: syncQuestions(chat.questionLedger, observations) };
}
function ledgerFor(chat: Conversation) {
	return chat.questionLedger ?? syncChatQuestions(chat).questionLedger;
}
export function currentChatQuestion(chat: Conversation) {
	return ledgerFor(chat).questions.find(q => q.status === "asked");
}
export function chatQuestionForMessage(chat: Conversation, messageId: string) {
	return ledgerFor(chat).questions.findLast(q => q.messageId === messageId);
}
export function captureQuestionMessage(chat: Conversation, input: SentQuestionMessage) {
	return { ...chat, questionLedger: captureQuestion(ledgerFor(chat), input) };
}
export function routeQuestionReply(chat: Conversation, messageId: string, projects: { id: string; name: string }[]) {
	return routeQuestions(ledgerFor(chat), messageId, projects);
}
export function acceptQuestionReply(chat: Conversation, messageId: string, action: QuestionAction, observedByAgent = false) {
	const { ledger, decision, dispatch } = acceptQuestion(ledgerFor(chat), messageId, action, observedByAgent);
	return { chat: { ...chat, questionLedger: ledger }, decision, dispatch };
}
export function claimChatDecision(chat: Conversation, operationId: string) {
	const { ledger, claimed } = claimQuestionDecision(ledgerFor(chat), operationId);
	return { chat: { ...chat, questionLedger: ledger }, claimed };
}
export function settleChatDecision(chat: Conversation, operationId: string, status: "applied" | "unknown" | "not-applied", receipt: string) {
	return { ...chat, questionLedger: recordQuestionResult(ledgerFor(chat), operationId, status, receipt) };
}
/** Read the exact persisted user decision; unrelated progress never acknowledges it. */
export function readGapDecisionResult(run: SemanticRun | undefined, q: QuestionObservation, decision: QuestionDecision) {
	const gap = q.gap;
	if (!run?.track || run.projectId !== q.projectId || run.taskId !== q.taskId || run.operationId !== q.sourceId || !gap) return;
	const receipt = decision.type === "update-segment"
		? run.track.visualCriteriaChanges?.find(change => change.userMessageId === decision.messageId &&
			change.segmentId === gap.segmentId && change.targetId === gap.targetId && change.criteriaRevision === gap.criteriaRevision + 1)
		: [...run.track.skips, ...(run.track.revisions ?? []), ...(run.track.skipRestorations ?? []).flatMap(r => r.priorSkip ?? [])]
			.find(r => r.userMessageId === decision.messageId && r.segmentId === gap.segmentId);
	if (receipt) return { status: "applied" as const, receipt: JSON.stringify(receipt) };
	if (run.track.decision?.userMessageId === decision.messageId) return { status: "unknown" as const, receipt: "该操作已进入制作检查点，正在等待业务回执。" };
	return { status: "not-applied" as const, receipt: "已核对制作检查点，尚无此消息对应的段落变更回执。" };
}
