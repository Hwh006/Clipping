import { workerMessagesForOperation, withWorkerExecution } from "@/components/editor/ad-workbench/worker-executions";
import { piTurnScopeLimit, samePiContext } from "./pi-workbench-contract";
import { aiRequestHeaders } from "./ai-settings-client";
import { workerToolLabel, type WorkerRunProgress, type WorkerRunScope } from "../../../../../rust/ad-script/worker-execution";
import { shortWorkerCause } from "../../../../../rust/ad-script/worker-report";
import type {
	PiWorkbenchCommand,
	PiWorkbenchFrame,
	PiWorkbenchReply,
	PiWorkbenchRequest,
} from "./pi-workbench-contract";

type ClientOptions = PiWorkbenchRequest & {
	signal: AbortSignal;
	onAccepted?: () => void;
	onSession?: (sessionRef: string) => void | Promise<void>;
	history?: Pick<WorkerRunScope, "sourceMessageId" | "goal">;
	execute: (command: PiWorkbenchCommand, toolSignal?: AbortSignal) => Promise<PiWorkbenchReply>;
};
type Worker = Parameters<Parameters<typeof withWorkerExecution>[3]>[0];

export function runPiWorkbench(options: ClientOptions) {
	const kind = options.actor === "editor" || options.kind === "adjustment" ? "edit" : options.kind === "production" ? "production" : undefined;
	return kind ? withWorkerExecution(kind, options.context, options.signal, (worker, signal) =>
		connectPiWorkbench({ options: { ...options, signal }, worker, headersSignal: options.signal }), options.history ??
		(kind === "edit" ? { goal: options.message.slice(0, 500) } : undefined)) : connectPiWorkbench({ options });
}

function workerReceipt({ command, reply }: { command: PiWorkbenchCommand; reply: PiWorkbenchReply }): WorkerRunProgress | undefined {
	const { name, callId, context } = command;
	const label = workerToolLabel(name);
	if (!label) return;
	const state = { completed: "completed", waiting: "waiting", "no-match": "completed", expired: "unknown",
		retryable: "failed", cancelled: "completed", unresolved: "unknown" } as const;
	const value = reply.value;
	const card = (name === "timeline_get" || name === "timeline_save") && reply.status === "completed" && reply.nextStage === "delivered" &&
		value && typeof value === "object" && "card" in value ? value.card : undefined;
	if (card && typeof card === "object" && "taskId" in card && card.taskId === context.taskId &&
		"number" in card && typeof card.number === "number" && "operationId" in card && typeof card.operationId === "string")
		return { id: callId, agent: "worker", label: `读回已保存视频 V${card.number}`, phase: "outcome",
			state: "completed", businessState: "succeeded", resultRef: card.operationId };
	const reason = shortWorkerCause(value);
	const detail = reply.status === "no-match" ? reason ?? "没有匹配结果。" : reply.status === "cancelled" ? "工具已中止。" :
		reply.status !== "completed" ? reason : undefined;
	return { id: callId, agent: "worker", label, state: state[reply.status], detail };
}

async function connectPiWorkbench({ options: { signal, execute, onAccepted, onSession, history: _history, ...input },
	worker, headersSignal = signal }: { options: ClientOptions; worker?: Worker; headersSignal?: AbortSignal }) {
	const endpoint = "/api/ad-runtime/pi";
	const configuration = await fetch(endpoint, { cache: "no-store", signal });
	if (!configuration.ok) {
		await worker?.update({ state: "failed", stateDetail: "工作台入口不可用。" });
		return;
	}
	const state = await configuration.json();
	const enabled = input.kind === "project" ? state.projectEnabled : input.kind === "production" ? state.productionEnabled ?? state.enabled : state.enabled;
	if (!enabled && !input.resuming) {
		await worker?.update({ state: "failed", stateDetail: "工作台入口未启用。" });
		return;
	}
	const supplements = worker ? (await workerMessagesForOperation(input.context).catch(() => [])).filter(message => message.state !== "applied").slice(-12).map(({ id, text, scope, tool }) =>
		({ id, text: text.slice(0, 700), scope: scope.slice(0, 160), tool })) : [];
	const scope = supplements.length && input.kind === "project" ?
		[JSON.stringify({ supplements }), input.turn?.scope].filter(Boolean).join("\n") : input.turn?.scope;
	const scopeNote = "\n（上下文已截断，可用 context_get 读取完整记录。）";
	const limitedScope = scope && scope.length > piTurnScopeLimit ? scope.slice(0, piTurnScopeLimit - scopeNote.length) + scopeNote : scope;
	const message = supplements.length && input.kind === "production" ?
		JSON.stringify({ supplements, source: input.message.slice(0, 11_000) }) : input.message;
	const response = await fetch(endpoint, { method: "POST", headers: await aiRequestHeaders(headersSignal), body: JSON.stringify({
		...input, message: message.length <= 22000 ? message : input.message, ...(limitedScope && { turn: { ...input.turn, scope: limitedScope } }),
	}), signal });
	if (!response.ok) {
		const result = await response.json().catch(() => ({}));
		const fallback = response.status === 409 && result.available === false;
		const reason = fallback ? String(result.reason) : result.error ?? "Pi 工作台运行失败。";
		await worker?.update({ state: "failed", stateDetail: reason });
		if (fallback) return { type: "fallback" as const, reason };
		throw new Error(reason);
	}
	if (!response.body) throw new Error("Pi 工作台未返回运行事件。");
	const runToken = response.headers.get("X-OpenCut-Pi-Run");
	if (worker && runToken) worker.steer = async message => {
		const result = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: runToken, context: input.context, messageId: message.id,
				text: message.text, scope: message.scope, tool: message.tool }),
			signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
		return result.ok && (await result.json()).state === "delivered";
	};
	onAccepted?.();
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			buffer += chunk.value;
			let end: number;
			while ((end = buffer.indexOf("\n")) >= 0) {
				const frame = JSON.parse(buffer.slice(0, end)) as PiWorkbenchFrame;
				buffer = buffer.slice(end + 1);
				if (frame.type === "done") {
					await worker?.finish({
						state: frame.reason === "complete" ? "finished" : frame.reason === "model-error" ? "failed" : "interrupted",
						reason: frame.reason,
						detail: frame.reason === "complete" ? undefined :
							frame.trace?.error ?? (frame.reason === "timeout" ? "达到本次执行时限。" : frame.reason),
					});
					return frame;
				}
				if (frame.type === "error") {
					await worker?.finish({ state: "failed", reason: "server-error", detail: frame.message });
					throw new Error(frame.message);
				}
				if (!samePiContext(frame.context, input.context))
					throw new Error("Pi 命令与当前工作台任务不符。");
				signal.throwIfAborted();
				if (frame.type === "session") {
					if (typeof frame.sessionRef !== "string" || !frame.sessionRef) continue;
					await worker?.update({ state: "running", workerSessionRef: frame.sessionRef });
					try { await onSession?.(frame.sessionRef); } catch { /* Session metadata is optional. */ }
					continue;
				}
				const canCancel = input.actor === "editor" && frame.name === "project_search_assets" ||
					input.kind === "production" && input.initialStage !== "manuscript" &&
					["adopt", "analyze", "narration", "align", "search", "write", "decision", "save", "verify"].includes(input.initialStage ?? "") &&
					frame.name === "select_semantic_segment";
				const tool = new AbortController();
				const toolReceipt = Promise.withResolvers<"completed" | "cancelled" | "unknown">();
				const supplementsForReceipt: Promise<void>[] = [];
				let receiptReleased = false;
				if (worker) {
					worker.cancelTool = async (id, deliver) => {
						if (id !== frame.callId) return deliver("unknown");
						if (!canCancel) return deliver("unsupported");
						const delivery = toolReceipt.promise.then(deliver);
						if (!receiptReleased) {
							supplementsForReceipt.push(delivery);
							tool.abort(new DOMException("用户补充改变了此工具的目标。", "AbortError"));
						}
						await delivery;
					};
					await worker.update({ state: "running", currentTool: { id: frame.callId, name: frame.name },
						...(["project_edit", "timeline_write_segment", "task_segment_update", "timeline_save", "timeline_generate"].includes(frame.name) &&
							{ writeStarted: true }) });
				}
				const reply = await execute(frame, AbortSignal.any([signal, tool.signal])).catch((error: unknown): PiWorkbenchReply => ({
					status: tool.signal.aborted ? "cancelled" : "retryable",
					value: error instanceof Error ? error.message : "工作台工具执行失败。",
				}));
				if (worker) {
					toolReceipt.resolve(reply.status === "cancelled" ? "cancelled" :
						reply.status === "completed" || reply.status === "no-match" ? "completed" : "unknown");
					await worker.update({ currentTool: undefined });
					const entry = workerReceipt({ command: frame, reply });
					if (entry) await worker.progress(entry);
					// Pi can start its next model request as soon as the host replies to this tool.
					for (const delivery of supplementsForReceipt) await delivery.catch(() => undefined);
					receiptReleased = true;
				}
				signal.throwIfAborted();
				const receiptRequest = {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ token: frame.token, requestId: frame.requestId, context: frame.context, ...reply }),
					signal,
				};
				let acknowledgement: Response;
				try {
					acknowledgement = await fetch(endpoint, receiptRequest);
				} catch (error) {
					if (signal.aborted || !(error instanceof TypeError)) throw error;
					acknowledgement = await fetch(endpoint, receiptRequest);
				}
				if (!acknowledgement.ok) {
					const result = await acknowledgement.json().catch(() => null);
					throw new Error(typeof result?.error === "string" ? result.error : "Pi 未接受当前工作台回执。");
				}
			}
		}
		throw new Error("Pi 工作台连接中断。");
	} finally {
		await reader.cancel().catch(() => {});
	}
}
