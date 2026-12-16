import { finishWorkerExecution, groupWorkerHistory, interruptedWorkerWithoutOwner, needsWorkerRecovery, recordEditSupplementReceipt, recordWorkerMessage, recordWorkerProgress,
	type EditSupplementRef, type WorkerEnd, type WorkerExecution, type WorkerMessage, type WorkerRunProgress, type WorkerRunScope } from "../../../../../../rust/ad-script/worker-execution";
import { chatDb } from "./chat-store";
import type { Chat } from "./chat-sidebar";
import type { PiWorkbenchContext } from "@/lib/ad-runtime/pi-workbench-contract";

interface LiveWorker {
	abort: AbortController;
	context: PiWorkbenchContext;
	steer?: (message: WorkerMessage) => Promise<boolean>;
	cancelTool?: (id: string, deliver: (state: NonNullable<WorkerMessage["tool"]>["state"]) => Promise<void>) => Promise<void>;
}
const liveWorkers = new Map<string, LiveWorker>();
const workerLeasePrefix = "ad-worker-execution:";

async function workerLiveness() {
	const held = new Set((await navigator.locks?.query())?.held?.map(lock => lock.name));
	return (id: string) => liveWorkers.has(id) || held.has(workerLeasePrefix + id);
}

async function updateWorker(id: string, change: (previous?: WorkerExecution) => WorkerExecution | undefined) {
	const db = await chatDb();
	const execution = await new Promise<WorkerExecution | undefined>((resolve, reject) => {
		const tx = db.transaction("workerExecutions", "readwrite");
		const store = tx.objectStore("workerExecutions");
		const request = store.get(id);
		let result: WorkerExecution | undefined;
		request.onsuccess = () => {
			result = change(request.result);
			if (result) store.put(result);
		};
		tx.oncomplete = () => resolve(result);
		tx.onabort = () => reject(tx.error);
	});
	if (execution) notifyWorkerHistory();
	return execution;
}

const changeEvent = "opencut-worker-execution";
let broadcast: BroadcastChannel | undefined;
function historyChannel() {
	if (typeof BroadcastChannel !== "undefined" && !broadcast) {
		broadcast = new BroadcastChannel(changeEvent);
		broadcast.onmessage = () => window.dispatchEvent(new Event(changeEvent));
	}
	return broadcast;
}

function notifyWorkerHistory() {
	window.dispatchEvent(new Event(changeEvent));
	historyChannel()?.postMessage(null);
}

export function onWorkerHistoryChange(listener: () => void) {
	historyChannel();
	window.addEventListener(changeEvent, listener);
	return () => window.removeEventListener(changeEvent, listener);
}

async function readWorkerRows(scope: { chatId: string } | { projectId: string }) {
	const db = await chatDb();
	return new Promise<WorkerExecution[]>((resolve, reject) => {
		const index = db.transaction("workerExecutions").objectStore("workerExecutions")
			.index("projectId" in scope ? "project" : "chat");
		const query = index.getAll("projectId" in scope ? scope.projectId : scope.chatId);
		query.onsuccess = () => resolve(query.result);
		query.onerror = () => reject(query.error);
	});
}

async function unfinishedEditReceipts(rows: WorkerExecution[]) {
	const candidates = rows.filter(row => row.kind === "edit" && row.state === "finished" && !row.closed && !row.resumedAt);
	if (!candidates.length) return new Set<string>();
	const db = await chatDb();
	const chats = db.transaction("chats").objectStore("chats");
	const byId = new Map(await Promise.all([...new Set(candidates.map(row => row.chatIds[0]))].map(id =>
		new Promise<[string, Chat | undefined]>((resolve, reject) => {
			const request = chats.get(id);
			request.onsuccess = () => resolve([id, request.result]);
			request.onerror = () => reject(request.error);
		}))));
	return new Set(candidates.filter(row => byId.get(row.chatIds[0])?.messages.some(message =>
		message.sourceMessageId === row.operationId && message.projectId === row.projectId &&
		message.queryTask?.task.handoffAction === "edit_video" && message.queryTask.receipt?.state === "running"))
		.map(row => row.id));
}

async function workerRowsWithStatus(rows: WorkerExecution[]) {
	const [isLive, unreported] = await Promise.all([workerLiveness(), unfinishedEditReceipts(rows)]);
	const repaired = await Promise.all(rows.map(async row => {
		if (isLive(row.id) || !navigator.locks || (row.state !== "running" && row.state !== "starting")) return row;
		return await navigator.locks.request(workerLeasePrefix + row.id, { ifAvailable: true }, lock => {
			if (!lock || liveWorkers.has(row.id)) return;
			return updateWorker(row.id, current => current && interruptedWorkerWithoutOwner(current, Date.now()));
		}).catch(() => undefined) ?? row;
	}));
	const liveAfterRepair = await workerLiveness();
	return repaired.map(row => {
		const live = row.endedAt === undefined && liveAfterRepair(row.id);
		return { ...row, live, recoverable: !live && (needsWorkerRecovery(row, false) || unreported.has(row.id)) };
	});
}

export async function workerExecutions(scope: { chatId: string } | { projectId: string }) {
	const rows = (await readWorkerRows(scope)).filter(row => row.kind !== "coordination");
	return workerRowsWithStatus(rows.sort((a, b) => b.updatedAt - a.updatedAt));
}

export async function workerRunHistory({ chatId, projectIds }: { chatId: string; projectIds: string[] }) {
	const direct = (await readWorkerRows({ chatId })).filter(row => !row.projectId || projectIds.includes(row.projectId));
	const projects = [...new Set(direct.flatMap(row => row.projectId ?? []))];
	const related = (await Promise.all(projects.map(projectId => readWorkerRows({ projectId })))).flat();
	const rows = [...new Map([...direct, ...related].map(row => [row.id, row])).values()].sort((a, b) => b.updatedAt - a.updatedAt);
	return groupWorkerHistory(await workerRowsWithStatus(rows), chatId);
}

export async function recordRunProgress({ scope, entry }: { scope: WorkerRunScope; entry: WorkerRunProgress }) {
	const { chatId, projectId, taskId, productionId, runId, executionId } = scope;
	const id = executionId ?? JSON.stringify(["coordination", projectId, chatId, runId, taskId, productionId]);
	return updateWorker(id, previous => {
		if (executionId && (!previous || previous.projectId !== projectId || previous.operationId !== runId ||
			(taskId !== undefined && previous.taskId !== taskId) ||
			(productionId !== undefined && previous.productionId !== productionId))) return;
		const now = Date.now();
		const row = previous ?? { id, kind: "coordination", state: "finished", projectId, taskId, productionId,
			chatIds: [chatId], operationId: runId, messages: [], startedAt: now, updatedAt: now };
		return recordWorkerProgress(row, scope, entry, now);
	});
}

export async function workerMessagesForOperation(context: PiWorkbenchContext, kind?: WorkerExecution["kind"]) {
	const rows = await readWorkerRows(context.projectId ? { projectId: context.projectId } : { chatId: context.conversationId });
	return rows.filter(row => row.operationId === context.runId && row.taskId === context.taskId &&
		(!kind || row.kind === kind && row.chatIds.includes(context.conversationId)))
		.sort((a, b) => (a.startedAt ?? a.updatedAt) - (b.startedAt ?? b.updatedAt))
		.flatMap(row => row.messages.map(message => ({ ...message, executionId: row.id }))).slice(-24);
}

export async function markWorkerMessageApplied(executionId: string, messageId: string) {
	return updateWorker(executionId, row => row?.messages.some(message => message.id === messageId) ? { ...row, updatedAt: Date.now(),
		messages: row.messages.map(message => message.id === messageId ? { ...message, state: "applied" } : message) } : undefined);
}

export async function readEditSupplement(context: PiWorkbenchContext, messageId: unknown): Promise<EditSupplementRef | undefined> {
	if (!context.projectId || !context.taskId || typeof messageId !== "string" || !messageId) return;
	const messages = await workerMessagesForOperation(context, "edit");
	const message = messages.find(item => item.id === messageId);
	return message && { executionId: message.executionId, messageId, runId: context.runId };
}

export async function saveEditSupplementReceipt(ref: EditSupplementRef, saved: Parameters<typeof recordEditSupplementReceipt>[2]) {
	return updateWorker(ref.executionId, row => row && recordEditSupplementReceipt(row, ref, saved, Date.now()));
}

export async function withWorkerExecution<T>(
	kind: Exclude<WorkerExecution["kind"], "coordination">, context: PiWorkbenchContext, signal: AbortSignal,
	work: (worker: LiveWorker & { id: string; update(change: Partial<WorkerExecution>): Promise<unknown>;
		finish(end: WorkerEnd): Promise<unknown>;
		progress(entry: WorkerRunProgress): Promise<unknown> }, signal: AbortSignal) => Promise<T>,
	history?: Pick<WorkerRunScope, "sourceMessageId" | "goal">,
) {
	const id = crypto.randomUUID();
	const abort = new AbortController();
	const scope = { id, kind, projectId: context.projectId, taskId: context.taskId, productionId: context.productionId,
		chatIds: [context.conversationId], operationId: context.runId, messages: [], sequence: context.sequence, ownerId: context.ownerId,
		...history };
	const update = (change: Partial<WorkerExecution>) => updateWorker(id, previous =>
		previous && previous.endedAt === undefined ? { ...previous, ...change, updatedAt: Date.now() } : undefined).catch(() => undefined);
	const finish = (end: WorkerEnd) => updateWorker(id, previous => previous && previous.endedAt === undefined
		? finishWorkerExecution(previous, end, Date.now()) : undefined).catch(() => undefined);
	const worker = { id, abort, context, update, finish, progress: (entry: WorkerRunProgress) => recordRunProgress({
		scope: { chatId: context.conversationId, projectId: context.projectId, taskId: context.taskId,
			productionId: context.productionId, runId: context.runId, executionId: id },
		entry,
	}).catch(() => undefined) };
	const run = async () => {
		const startedAt = Date.now();
		liveWorkers.set(id, worker);
		const activeSignal = AbortSignal.any([signal, abort.signal]);
		try {
			await updateWorker(id, previous => previous ?? { ...scope, state: "starting", startedAt, updatedAt: startedAt }).catch(() => undefined);
			activeSignal.throwIfAborted();
			const result = await work(worker, activeSignal);
			await updateWorker(id, previous => previous && previous.endedAt === undefined ? finishWorkerExecution(previous, {
				state: activeSignal.aborted ? "interrupted" : previous.state === "failed" ? "failed" : "finished",
				reason: activeSignal.aborted ? "cancelled" : previous.state === "failed" ? "startup-failed" : "complete",
				detail: previous.stateDetail,
			}, Date.now()) : undefined).catch(() => undefined);
			return result;
		} catch (error) {
			await updateWorker(id, previous => previous && previous.endedAt === undefined ? finishWorkerExecution(previous, {
				state: activeSignal.aborted ? "interrupted" : previous.state === "failed" ? "failed" : "unknown",
				reason: activeSignal.aborted ? "cancelled" : previous.state === "failed" ? "startup-failed" : "connection-ended",
				detail: error instanceof Error ? error.message : previous.stateDetail,
			}, Date.now()) : undefined).catch(() => undefined);
			throw error;
		} finally {
			liveWorkers.delete(id);
		}
	};
	try {
		return navigator.locks ? await navigator.locks.request(workerLeasePrefix + id, run) : await run();
	} finally {
		notifyWorkerHistory();
	}
}

export async function closeWorkerExecution(id: string, projectId: string | undefined, chatId: string) {
	const close = async () => {
		const rows = await readWorkerRows(projectId ? { projectId } : { chatId });
		const unreported = await unfinishedEditReceipts(rows.filter(row => row.id === id));
		return Boolean(await updateWorker(id, row => row && row.projectId === projectId &&
			(needsWorkerRecovery(row, liveWorkers.has(id)) || !row.closed && !row.resumedAt && unreported.has(row.id))
			? { ...row, closed: true, chatIds: [...new Set([...row.chatIds, chatId])] } : undefined));
	};
	if (!navigator.locks) return close();
	const saved = await navigator.locks.request(workerLeasePrefix + id, { ifAvailable: true }, lock => lock ? close() : false);
	if (saved) notifyWorkerHistory();
	return saved;
}

export async function linkWorkerRecovery(id: string, chatId: string, resumed = true) {
	return updateWorker(id, row => row && { ...row, closed: false, ...(resumed && { resumedAt: Date.now() }),
		chatIds: [...new Set([...row.chatIds, chatId])] });
}

export async function stopWorkerExecution(id: string) {
	const worker = liveWorkers.get(id);
	if (!worker) return false;
	worker.abort.abort(new DOMException("用户请求停止此项剪辑任务。", "AbortError"));
	await updateWorker(id, row => row && { ...row, stopRequestedAt: row.stopRequestedAt ?? Date.now() });
	return true;
}

/** A linked history entry in another conversation does not transfer ownership. */
export async function stopChatWorkers(chatId: string) {
	const active = [...liveWorkers].filter(([, worker]) => worker.context.conversationId === chatId);
	await Promise.all(active.map(([id]) => stopWorkerExecution(id)));
}

export async function supplementWorker(id: string, message: WorkerMessage, toolId?: string) {
	const stored = await updateWorker(id, row => row && !row.closed ? recordWorkerMessage(row, message) : undefined);
	if (!stored) return;
	const previous = stored.messages.find(item => item.id === message.id);
	if (previous?.state === "delivered" || previous?.state === "applied") return previous;
	const active = liveWorkers.get(id);
	const source = previous ?? message;
	let result: WorkerMessage | undefined = source;
	const deliver = async (tool?: WorkerMessage["tool"]) => {
		const updateMessage = async (change: Partial<WorkerMessage>) => {
			const row = await updateWorker(id, row => row && { ...row, updatedAt: Date.now(),
				messages: row.messages.map(item => item.id === message.id && item.state === "recorded" ?
					{ ...item, ...change, tool: item.tool ?? change.tool } : item) });
			return row?.messages.find(item => item.id === message.id);
		};
		if (tool && !source.tool) result = await updateMessage({ tool });
		if (result?.state !== "recorded") return;
		if (await active?.steer?.(result).catch(() => false)) result = await updateMessage({ state: "delivered" });
	};
	if (toolId && !source.tool && active?.cancelTool)
		await active.cancelTool(toolId, state => deliver({ id: toolId, state }));
	else await deliver(source.tool ?? (toolId ? { id: toolId, state: "unknown" } : undefined));
	return result;
}
