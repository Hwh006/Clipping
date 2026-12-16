import type { PauseKind, RollingState } from "./rolling-core";
import type { RequestUnderstanding } from "./request-understanding";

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

/** A routing hint only. The main agent must still decide and bind against the live checkpoint. */
export function rollingResumeTarget(
	understanding: RequestUnderstanding | undefined, offered: readonly RollingHandoff[], chatId: string,
) {
	const intent = understanding?.intent;
	if (understanding?.rewrite.need_clarification || intent?.status !== "recognized" ||
		intent.tasks.length !== 1 || intent.relations.length) return;
	const { intent: action, continuation } = intent.tasks[0];
	if (action !== "script_generate" || continuation?.action !== "resume") return;
	const matches = offered.filter(item => item.chatId === chatId && item.taskId === continuation.taskId &&
		item.checkpointId === continuation.operationId);
	const task = matches[0];
	if (matches.length !== 1 || task.kind !== "blocked" || task.stage !== "executing" || task.retry) return;
	return { projectId: task.projectId, checkpointId: task.checkpointId };
}

/** Only reconsider a read-only detour. Never retry a control, handoff or side effect. */
export function reviewRollingResume(receipts: readonly { name: string }[]) {
	if (receipts.some(({ name }) => !["context_get", "worker_executions", "project_locate", "project_read",
		"asset_list", "asset_get", "project_search_assets", "manuscript_get", "rule_list", "rule_read"].includes(name))) return;
	return "本轮尚未向 rollingResume 对应的原任务请求恢复。独立查片不能恢复该任务，旧错误也不能证明本轮取帧失败。" +
		"重新核对 userMessage、授权和 rollingTasks。若确实要求继续且没有新的阻碍，用 worker_control 交还原检查点。" +
		"若不应恢复，说明本轮未发出恢复请求和具体理由。";
}

export function misplacedResumeSearch(
	target: ReturnType<typeof rollingResumeTarget>, args: Record<string, unknown>,
) {
	if (!target || args.operationId !== target.checkpointId || args.ref ||
		args.projectId !== undefined && args.projectId !== target.projectId) return;
	return {
		...target, code: "rolling_checkpoint",
		detail: "这是原制作的 Execute 检查点。本次没有取帧。确认继续时用 worker_control，传以上 projectId、checkpointId、" +
			"action=resume、resumeMode=continue 和本轮原话 quote。仅需独立查片时不要绑定该 operationId。",
	};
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
