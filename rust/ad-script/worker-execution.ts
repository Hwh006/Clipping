export interface WorkerMessage {
	id: string;
	chatId: string;
	messageId: string;
	text: string;
	scope: string;
	state: "recorded" | "delivered" | "applied";
	tool?: { id: string; state: "cancelled" | "completed" | "unsupported" | "unknown" };
	editReceipt?: { operationId: string; sceneId: string; version: number };
}

export interface EditSupplementRef {
	executionId: string;
	messageId: string;
	runId: string;
}

export interface WorkerRunProgress {
	id: string;
	agent: "main" | "worker";
	label: string;
	state: "running" | "completed" | "waiting" | "failed" | "unknown";
	detail?: string;
	sessionRef?: string;
	relatedProjectIds?: string[];
	phase?: "process" | "outcome";
	businessState?: "accepted" | "pending" | "running" | "waiting" | "waiting-user" | "waiting-dependency" |
		"succeeded" | "blocked" | "failed" | "skipped" | "cancelled" | "closed" | "interrupted" | "unknown";
	resultRef?: string;
	resultMessageId?: string;
	questionRef?: string;
	at?: number;
	chatId?: string;
}

export interface WorkerRunScope {
	chatId: string;
	runId: string;
	projectId?: string;
	taskId?: string;
	productionId?: string;
	executionId?: string;
	sourceMessageId?: string;
	goal?: string;
}

export interface WorkerExecution {
	id: string;
	chatIds: string[];
	projectId?: string;
	taskId?: string;
	productionId?: string;
	operationId: string;
	kind: "production" | "edit" | "copy" | "coordination";
	state: "starting" | "running" | "finished" | "interrupted" | "unknown" | "failed";
	updatedAt: number;
	startedAt?: number;
	endedAt?: number;
	endReason?: string;
	sourceMessageId?: string;
	goal?: string;
	sequence?: number;
	ownerId?: string;
	workerSessionRef?: string;
	progress?: WorkerRunProgress[];
	closed?: boolean;
	resumedAt?: number;
	stopRequestedAt?: number;
	writeStarted?: boolean;
	stateDetail?: string;
	currentTool?: { id: string; name: string };
	messages: WorkerMessage[];
}

export function recordWorkerMessage(run: WorkerExecution, message: WorkerMessage): WorkerExecution {
	if (run.messages.some(item => item.id === message.id)) return run;
	return {
		...run, chatIds: [...new Set([...run.chatIds, message.chatId])],
		messages: [...run.messages, message],
	};
}

export function recordEditSupplementReceipt(run: WorkerExecution, ref: EditSupplementRef, saved: {
	projectId: string; taskId: string; operationId: string; sceneId: string; version: number;
}, now: number): WorkerExecution | undefined {
	if (run.kind !== "edit" || run.id !== ref.executionId || run.operationId !== ref.runId ||
		run.projectId !== saved.projectId || run.taskId !== saved.taskId || !saved.operationId.startsWith(ref.runId + "/edit/") ||
		!saved.sceneId || !Number.isSafeInteger(saved.version) || saved.version < 1) return;
	const message = run.messages.find(item => item.id === ref.messageId);
	if (!message) return;
	if (message.editReceipt) return message.editReceipt.operationId === saved.operationId &&
		message.editReceipt.sceneId === saved.sceneId && message.editReceipt.version === saved.version ? run : undefined;
	const editReceipt = { operationId: saved.operationId, sceneId: saved.sceneId, version: saved.version };
	return { ...run, updatedAt: now, messages: run.messages.map(item => item === message ? { ...item, state: "applied", editReceipt } : item) };
}

export function needsWorkerRecovery(execution: WorkerExecution, active: boolean) {
	return execution.kind !== "coordination" && !active && !execution.closed && !execution.resumedAt &&
		(["starting", "running", "interrupted", "unknown"].includes(execution.state) ||
			execution.state === "failed" && (execution.endReason === "model-error" || execution.endReason === "server-error"));
}

export type WorkerEnd = { state: "finished" | "failed" | "interrupted" | "unknown"; reason: string; detail?: string };

export function finishWorkerExecution(row: WorkerExecution, end: WorkerEnd, now: number): WorkerExecution {
	if (row.endedAt !== undefined) return row;
	return { ...row, state: end.state, endReason: end.reason, stateDetail: end.detail, currentTool: undefined, endedAt: now, updatedAt: now };
}

export function interruptedWorkerWithoutOwner(row: WorkerExecution, now: number) {
	if (row.endedAt !== undefined || (row.state !== "starting" && row.state !== "running")) return;
	return finishWorkerExecution(row, {
		state: "interrupted", reason: "owner-lost", detail: "执行窗口已断开，尚未收到会话终态回执。继续前会核对原写入结果。",
	}, now);
}

/** Routing uses one current attempt per operation. History still includes every attempt. */
export function currentWorkerExecutions<T extends WorkerExecution & { live: boolean }>(rows: readonly T[]) {
	const ordered = [...rows].sort((a, b) => Number(b.live) - Number(a.live) ||
		Number(Boolean(a.resumedAt)) - Number(Boolean(b.resumedAt)) ||
		(b.startedAt ?? b.updatedAt) - (a.startedAt ?? a.updatedAt));
	const seen = new Set<string>();
	return ordered.filter(row => {
		const key = JSON.stringify([row.projectId, row.operationId]);
		if (seen.has(key)) return false;
		seen.add(key);
		return !row.resumedAt || row.live;
	});
}

export function recordWorkerProgress(row: WorkerExecution, scope: WorkerRunScope, entry: WorkerRunProgress, now: number): WorkerExecution {
	const progress = row.progress ?? [];
	const previous = progress.find(item => item.agent === entry.agent && item.id === entry.id);
	return {
		...row,
		chatIds: [...new Set([...row.chatIds, scope.chatId])],
		sourceMessageId: row.sourceMessageId ?? scope.sourceMessageId,
		goal: row.goal ?? scope.goal,
		// Place later updates last so the history shows the latest relevant receipt.
		progress: [...progress.filter(item => item !== previous), { ...previous, ...entry, chatId: scope.chatId, at: now }],
		updatedAt: now,
	};
}

export function groupWorkerHistory<T extends WorkerExecution>(rows: T[], chatId: string) {
	const taskIdsByProduction = new Map<string, Set<string>>();
	const productionKey = (row: T) => JSON.stringify([row.projectId, row.productionId]);
	for (const row of rows) {
		if (!row.taskId || !row.productionId) continue;
		const key = productionKey(row);
		const ids = taskIdsByProduction.get(key) ?? new Set<string>();
		ids.add(row.taskId);
		taskIdsByProduction.set(key, ids);
	}
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const ids = row.productionId ? taskIdsByProduction.get(productionKey(row)) : undefined;
		const taskId = row.taskId ?? (ids?.size === 1 ? ids.values().next().value : undefined);
		const key = JSON.stringify([row.projectId, taskId ? "task" : row.productionId ? "production" : "operation",
			taskId ?? row.productionId ?? row.operationId]);
		const group = groups.get(key) ?? [];
		group.push(row);
		groups.set(key, group);
	}
	return [...groups.entries()].filter(([, group]) => group.some(row => row.chatIds.includes(chatId)))
		.map(([key, attempts]) => ({ key, projectId: attempts[0].projectId, attempts }));
}

const keyWorkerTools = new Map<string, string>([
	["manuscript_get", "读取文案"], ["manuscript_adopt", "采用文案"], ["adopt_manuscript", "采用文案"],
	["analyze_manuscript", "分析文案与画面目标"],
	["narration_generate", "生成连续配音"], ["narration_align", "对齐配音与字幕"],
	["select_semantic_segment", "查找与核验素材"], ["project_search_assets", "查找与核验素材"],
	["timeline_get", "读回工作轨或已保存版本"], ["project_read", "读取已定位的项目内容"],
	["task_search_clue", "写入补充的查片条件"], ["task_segment_update", "处理分段调整"],
	["timeline_write_segment", "写入并核对片段"], ["assemble_timeline", "编排时间线"],
	["timeline_save", "保存时间线"], ["timeline_generate", "生成时间线"],
	["semantic_edit_propose", "提交剪辑调整方案"], ["project_edit", "处理剪辑调整"],
	["timeline_revise_copy", "处理文案调整"], ["timeline_undo_edit", "处理撤销"],
]);

export function workerToolLabel(name: string) {
	return keyWorkerTools.get(name);
}
