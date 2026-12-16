export interface PiExecutionIdentity {
	projectId: string;
	productionId: string;
	runId: string;
	ownerId: string;
}

export interface PiExecutionAttempt extends PiExecutionIdentity {
	sequence: number;
	state: "active" | "paused" | "finished";
}

export type PiAttemptClaim = PiExecutionIdentity & { mode?: "start" | "resume" | "correct" };

export class PiAttemptError extends Error {
	constructor(readonly code: "ACTIVE" | "WRONG_RUN" | "STALE" | "PAUSED" | "FINISHED" | "PROJECT_CHANGED", message: string) {
		super(message);
		this.name = "PiAttemptError";
	}
}

export function samePiExecutionAttempt(
	a: Pick<PiExecutionAttempt, keyof PiExecutionIdentity | "sequence"> | undefined,
	b: Pick<PiExecutionAttempt, keyof PiExecutionIdentity | "sequence">,
) {
	return Boolean(a &&
		a.projectId === b.projectId && a.productionId === b.productionId &&
		a.runId === b.runId && a.ownerId === b.ownerId && a.sequence === b.sequence);
}

/** Persist this transition atomically per project and production. */
export function nextPiExecutionAttempt(previous: PiExecutionAttempt | undefined, { mode = "start", ...identity }: PiAttemptClaim): PiExecutionAttempt {
	if (![identity.projectId, identity.productionId, identity.runId, identity.ownerId].every((part) => part.trim()))
		throw new Error("运行需要有效的项目、制作、操作和工作台身份。");
	if (previous) {
		if (previous.projectId !== identity.projectId || previous.productionId !== identity.productionId)
			throw new PiAttemptError("STALE", "制作任务的原运行归属不符。");
		if (mode !== "start" && previous.runId !== identity.runId && !(mode === "correct" && previous.state === "finished"))
			throw new PiAttemptError("WRONG_RUN", "请选择当前制作任务对应的原操作续接。");
		if (mode !== "correct" && previous.state === "finished" && previous.runId === identity.runId)
			throw new PiAttemptError("FINISHED", "此操作已结束，请读取已保存的结果。");
		if (mode === "start" && previous.state !== "finished")
			throw new PiAttemptError(previous.state === "active" ? "ACTIVE" : "PAUSED", previous.state === "active"
				? "此制作任务正在执行，请先停止原运行。"
				: "此制作任务已暂停，请先续接原操作。");
	}
	const sequence = (previous?.sequence ?? 0) + 1;
	if (!Number.isSafeInteger(sequence) || sequence <= 0) throw new Error("运行序号无效。");
	return { ...identity, sequence, state: "active" };
}

export function settlePiExecutionAttempt(
	current: PiExecutionAttempt | undefined,
	attempt: PiExecutionAttempt,
	state: "paused" | "finished",
): PiExecutionAttempt | undefined {
	if (!current || !samePiExecutionAttempt(current, attempt) || current.state !== "active") return;
	return { ...current, state };
}

/** A queued snapshot can outlive its attempt's active status, but never its ownership. */
export function requireCurrentPiExecutionAttempt(current: PiExecutionAttempt | undefined, attempt: PiExecutionAttempt): asserts current is PiExecutionAttempt {
	if (!current || !samePiExecutionAttempt(current, attempt))
		throw new PiAttemptError("STALE", "同一制作任务已有新的执行轮次，此回执只可用于核对原操作。");
}

/** Check immediately before accepting native writes and before consuming their receipts. */
export function requireActivePiExecutionAttempt(current: PiExecutionAttempt | undefined, attempt: PiExecutionAttempt) {
	requireCurrentPiExecutionAttempt(current, attempt);
	if (current.state === "paused") throw new PiAttemptError("PAUSED", "此制作任务已暂停。");
	if (current.state === "finished") throw new PiAttemptError("FINISHED", "此制作任务的执行轮次已结束。");
}


export function piAttemptKey({ projectId, productionId }: Pick<PiExecutionIdentity, "projectId" | "productionId">) {
	return ["pi-attempt-v1", projectId, productionId];
}

// Old releases persisted their executor or their prepared work in the editor's task ledger.
export function legacyPiStage(
	run: { projectId: string; chatId: string; productionId?: string; taskId: string; operationId: string;
		executor?: "semantic" | "pi"; track?: unknown; arrangement?: unknown; prepared?: unknown; manuscript?: unknown } | undefined,
	context: { projectId: string; conversationId: string; productionId?: string; taskId?: string; runId: string },
) {
	if (!run || run.track || run.executor === "semantic" || !context.productionId || !context.taskId ||
		run.projectId !== context.projectId || run.chatId !== context.conversationId ||
		run.productionId !== context.productionId || run.taskId !== context.taskId || run.operationId !== context.runId ||
		(run.executor !== "pi" && !run.arrangement && !run.prepared))
		return;
	if (run.arrangement) return "generate";
	if (run.prepared) return "selection";
	return run.manuscript ? "analysis" : "manuscript";
}
