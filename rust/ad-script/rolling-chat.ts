import type { PauseKind, RollingState } from "./rolling-core";

/** A negative receipt may only unlock a decision for this particular intent. */
export function retryableWrite(core?: RollingState) {
	const intent = core?.retry;
	if (!core || !intent || core.pending) return;
	const phase = core.wait?.from ?? core.phase;
	if (intent.final ? phase !== "finalizing" :
		phase !== "ready" || core.proposal?.fingerprint !== intent.fingerprint || core.proposal.baseline !== intent.baseline) return;
	return {
		operationId: intent.operationId, fingerprint: intent.fingerprint, baseline: intent.baseline, final: intent.final,
		attempt: intent.attempt, runId: core.runId, currentAttempt: core.attempt, eventCount: core.history.length,
	};
}

export type RetryPermission = {
	retryWrite?: boolean;
	retryIntent?: ReturnType<typeof retryableWrite>;
};

function sameRetry(a: RetryPermission["retryIntent"], b: RetryPermission["retryIntent"]) {
	return a?.operationId === b?.operationId && a?.fingerprint === b?.fingerprint && a?.baseline === b?.baseline &&
		a?.final === b?.final && a?.attempt === b?.attempt && a?.runId === b?.runId &&
		a?.currentAttempt === b?.currentAttempt && a?.eventCount === b?.eventCount;
}

export function verifyRetryPermission(permission: RetryPermission, core?: RollingState) {
	if (permission.retryWrite && (!permission.retryIntent || !sameRetry(permission.retryIntent, retryableWrite(core))))
		throw new Error("原写入意图或核对结果已变化，请先核对当前操作。");
}

/** A main-agent handoff is valid for one observed checkpoint in its original chat. */
export interface RollingHandoff {
	chatId: string;
	messageId: string;
	projectId: string;
	projectName: string;
	taskId: string;
	checkpointId: string;
	attempt: number;
	stage: RollingState["phase"];
	planId?: string;
	revision?: number;
	reason: string;
	kind: PauseKind;
	retry?: ReturnType<typeof retryableWrite>;
}

export function bindRollingHandoff(
	offered: RollingHandoff | undefined, current: RollingHandoff | undefined,
	args: Record<string, unknown>, input: string,
): { answer?: string; restart: boolean } & RetryPermission {
	if (!offered || !current || offered.chatId !== current.chatId || offered.projectId !== current.projectId ||
		offered.messageId !== current.messageId || offered.taskId !== current.taskId ||
		offered.checkpointId !== current.checkpointId || offered.attempt !== current.attempt ||
		offered.planId !== current.planId || offered.revision !== current.revision ||
		!sameRetry(offered.retry, current.retry) ||
		offered.kind !== current.kind || offered.reason !== current.reason || offered.stage !== current.stage ||
		args.checkpointId !== current.checkpointId || args.projectId !== current.projectId)
		throw new Error("该项目的任务或待答已经变化，请核对当前对话中的待办。");
	const decision = args.resumeMode;
	const quote = typeof args.quote === "string" && input.includes(args.quote) ? args.quote.trim() : "";
	const owner = "「" + current.projectName + "」";
	if (decision !== "continue" && decision !== "answer" && decision !== "restart")
		throw new Error(owner + "请明确本轮是继续、答复待办，还是超时后重新开始。");
	if (!quote) throw new Error(owner + "交接需要本轮对应的用户原话。");
	if (current.kind === "missing" && decision !== "answer")
		throw new Error(owner + "仍待补充必需画面或明确调整要求。" + current.reason);
	if ((current.kind === "timeout") !== (decision === "restart"))
		throw new Error(owner + "仅在超时且用户明确要求重新开始时可重置本段额度。");
	if (args.retryWrite === true) {
		if (!current.retry || current.retry.runId !== current.checkpointId || current.retry.currentAttempt !== current.attempt ||
			current.stage !== (current.retry.final ? "finalizing" : "ready") || decision !== "continue")
			throw new Error(owner + "仅可对已核明确实未写入、仍沿用原方案的操作选择重试。");
		return { restart: false, retryWrite: true, retryIntent: current.retry };
	}
	return { answer: decision === "continue" && current.kind !== "budget" ? undefined : quote, restart: decision === "restart" };
}

export function offeredChatTasks(
	tasks: RollingHandoff[],
	binding: { explicit: string[]; ambiguous: unknown[]; unknown?: boolean },
) {
	if (binding.unknown || binding.ambiguous.length) return [];
	return tasks.filter(task => !binding.explicit.length || binding.explicit.includes(task.projectId));
}
