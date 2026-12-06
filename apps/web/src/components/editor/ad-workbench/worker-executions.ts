import { needsWorkerRecovery, recordWorkerMessage, type WorkerExecution, type WorkerMessage } from "../../../../../../rust/ad-script/worker-execution";
import { chatDb } from "./chat-store";
import type { PiWorkbenchContext } from "@/lib/ad-runtime/pi-workbench-contract";

interface LiveWorker {
	abort: AbortController;
	context: PiWorkbenchContext;
	steer?: (message: WorkerMessage) => Promise<boolean>;
	cancelTool?: (id: string) => Promise<NonNullable<WorkerMessage["tool"]>["state"]>;
}
const liveWorkers = new Map<string, LiveWorker>();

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
	if (execution) window.dispatchEvent(new Event("opencut-worker-execution"));
	return execution;
}

export async function workerExecutions(scope: { chatId: string } | { projectId: string }) {
	const db = await chatDb();
	const rows = await new Promise<WorkerExecution[]>((resolve, reject) => {
		const index = db.transaction("workerExecutions").objectStore("workerExecutions")
			.index("projectId" in scope ? "project" : "chat");
		const query = index.getAll("projectId" in scope ? scope.projectId : scope.chatId);
		query.onsuccess = () => resolve(query.result);
		query.onerror = () => reject(query.error);
	});
	return rows.sort((a, b) => b.updatedAt - a.updatedAt).map(row => ({
		...row, recoverable: needsWorkerRecovery(row, liveWorkers.has(row.id)),
		live: liveWorkers.has(row.id),
	}));
}

export async function workerMessagesForOperation(context: PiWorkbenchContext) {
	const rows = await workerExecutions(context.projectId ? { projectId: context.projectId } : { chatId: context.conversationId });
	return rows.filter(row => row.operationId === context.runId && row.taskId === context.taskId)
		.flatMap(row => row.messages.map(message => ({ ...message, executionId: row.id }))).slice(-24);
}

export async function markWorkerMessageApplied(executionId: string, messageId: string) {
	return updateWorker(executionId, row => row && { ...row,
		messages: row.messages.map(message => message.id === messageId ? { ...message, state: "applied" } : message) });
}

export async function withWorkerExecution<T>(
	kind: WorkerExecution["kind"], context: PiWorkbenchContext, signal: AbortSignal,
	work: (worker: LiveWorker & { id: string; update(change: Partial<WorkerExecution>): Promise<unknown> }, signal: AbortSignal) => Promise<T>,
) {
	const id = crypto.randomUUID();
	const abort = new AbortController();
	const scope = { id, kind, projectId: context.projectId, taskId: context.taskId, productionId: context.productionId,
		chatIds: [context.conversationId], operationId: context.runId, messages: [] };
	const update = (change: Partial<WorkerExecution>) => updateWorker(id, previous =>
		previous && { ...previous, ...change, updatedAt: Date.now() });
	const worker = { id, abort, context, update };
	await updateWorker(id, previous => previous ?? { ...scope, state: "starting", updatedAt: Date.now() });
	liveWorkers.set(id, worker);
	const activeSignal = AbortSignal.any([signal, abort.signal]);
	try {
		activeSignal.throwIfAborted();
		const result = await work(worker, activeSignal);
		await updateWorker(id, previous => previous && { ...previous, currentTool: undefined, updatedAt: Date.now(),
			state: activeSignal.aborted ? "interrupted" : previous.state === "running" || previous.state === "starting" ? "finished" : previous.state });
		return result;
	} catch (error) {
		await update({ state: activeSignal.aborted ? "interrupted" : "unknown", currentTool: undefined,
			stateDetail: error instanceof Error ? error.message : undefined });
		throw error;
	} finally {
		liveWorkers.delete(id);
		window.dispatchEvent(new Event("opencut-worker-execution"));
	}
}

export async function closeWorkerExecution(id: string, projectId: string | undefined, chatId: string) {
	const saved = await updateWorker(id, row => row && row.projectId === projectId && needsWorkerRecovery(row, liveWorkers.has(id))
		? { ...row, closed: true, chatIds: [...new Set([...row.chatIds, chatId])] } : undefined);
	return Boolean(saved);
}

export async function linkWorkerRecovery(id: string, chatId: string) {
	return updateWorker(id, row => row && { ...row, closed: false, resumedAt: Date.now(), chatIds: [...new Set([...row.chatIds, chatId])] });
}

export async function stopWorkerExecution(id: string) {
	const worker = liveWorkers.get(id);
	if (!worker) return false;
	worker.abort.abort(new DOMException("用户请求停止此项剪辑任务。", "AbortError"));
	return true;
}

export async function supplementWorker(id: string, message: WorkerMessage, toolId?: string) {
	const stored = await updateWorker(id, row => row && !row.closed ? recordWorkerMessage(row, message) : undefined);
	if (!stored) return;
	const previous = stored.messages.find(item => item.id === message.id);
	if (previous?.state === "delivered" || previous?.state === "applied") return previous;
	const active = liveWorkers.get(id);
	const tool = toolId ? { id: toolId, state: await active?.cancelTool?.(toolId) ?? "unknown" as const } : undefined;
	const source = previous ?? message;
	const delivered = await active?.steer?.({ ...source, tool }).catch(() => false);
	const next = { ...source, tool, state: delivered ? "delivered" as const : "recorded" as const };
	await updateWorker(id, row => row && { ...row, messages: row.messages.map(item => item.id === message.id && item.state !== "applied" ? next : item) });
	return next;
}
