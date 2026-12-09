import type {
	QuestionAction,
	QuestionDecision,
	QuestionLedger,
	QuestionRouteItem,
	WorkQuestion,
} from "./pending-questions";

const actionNames: Record<QuestionAction["type"], string> = {
	skip: "跳过该段",
	revise: "替换该段文案",
	retry: "重新查片",
	defer: "暂缓该待办",
	reopen: "重新处理该待办",
	"undo-skip": "撤回该段的跳过决定",
	approve: "确认制作",
	"relax-duration": "取消时长限制并继续制作",
	"update-segment": "更新该段画面要求并继续制作",
};

/** Persist the same scoped request for typed replies and choices on a question card. */
export function rewriteQuestionReply(
	ledger: QuestionLedger,
	messageId: string,
	items: QuestionRouteItem[],
	decisions: QuestionDecision[],
	projects: { id: string; name: string }[],
) {
	const message = ledger.messages.find((m) => m.id === messageId);
	if (!message) throw new Error("找不到待答消息发送时的原话。");
	function scope(q: WorkQuestion) {
		return {
			questionId: q.id,
			questionMessageId: q.messageId,
			projectId: q.projectId,
			taskId: q.taskId,
			projectName: projects.find((p) => p.id === q.projectId)?.name ?? q.projectId,
			productionOperationId: q.sourceId,
			productionId: q.productionId,
			segmentId: q.gap?.segmentId,
			segmentNumber: q.segmentNumber,
			targetId: q.gap?.targetId,
			criteriaRevision: q.gap?.criteriaRevision,
			queryId: q.gap?.queryId,
		};
	}
	return {
		sourceMessageId: messageId,
		originalQuery: message.text,
		shownQuestionId: message.shownQuestionId,
		cardQuestionId: message.cardQuestionId,
		items: items.map((item, index) => {
			const question = ledger.questions.find((q) => q.id === item.questionId);
			const decision = decisions.find((d) => d.questionId === item.questionId);
			const target = question && scope(question);
			const nextQuestion =
				decision?.nextQuestionId && ledger.questions.find((q) => q.id === decision.nextQuestionId);
			const nextScope = nextQuestion && scope(nextQuestion);
			const label =
				target &&
				[
					target.projectName,
					"任务 " + target.taskId,
					target.segmentNumber ? "第 " + target.segmentNumber + " 段" : target.segmentId,
				]
					.filter(Boolean)
					.join("，");
			const request = item.type === "revise" ? "将文案替换为「" + item.text + "」" : actionNames[item.type];
			return {
				queryTaskId: messageId + "/" + (index + 1),
				sourceMessageId: messageId,
				sourceText: item.sourceText,
				selector: item.selector,
				...target,
				action: item.type,
				decisionOperationId: decision?.operationId,
				previousOperationId: decision?.previousOperationId,
				...(nextScope && { nextQuestion: nextScope }),
				rewrittenRequest:
					[label || item.selector, request].filter(Boolean).join("，") +
					(decision?.acceptImpact ? "，并接受当前问题列出的跳过影响" : "") +
					(nextScope ? "，先问" + nextScope.projectName + "的待办" : ""),
				clarification: item.clarification,
				status: item.clarification ? ("needs_clarification" as const) : ("accepted" as const),
				...(item.candidateIds && {
					candidates: ledger.questions.filter((q) => item.candidateIds!.includes(q.id)).map(scope),
				}),
			};
		}),
	};
}
