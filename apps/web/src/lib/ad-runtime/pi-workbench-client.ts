import { workerMessagesForOperation, withWorkerExecution } from "@/components/editor/ad-workbench/worker-executions";
import { samePiContext } from "./pi-workbench-contract";
import { aiRequestHeaders } from "./ai-settings-client";
import type {
	PiWorkbenchCommand,
	PiWorkbenchFrame,
	PiWorkbenchReply,
	PiWorkbenchRequest,
} from "./pi-workbench-contract";

type ClientOptions = PiWorkbenchRequest & {
	signal: AbortSignal;
	onAccepted?: () => void;
	onQueued?: (reason: string) => void;
	execute: (command: PiWorkbenchCommand, toolSignal?: AbortSignal) => Promise<PiWorkbenchReply>;
};
type Worker = Parameters<Parameters<typeof withWorkerExecution>[3]>[0];

export function runPiWorkbench(options: ClientOptions) {
	const kind = options.actor === "editor" ? "edit" : options.kind === "production" ? "production" : undefined;
	return kind ? withWorkerExecution(kind, options.context, options.signal, (worker, signal) =>
		connectPiWorkbench({ ...options, signal }, worker, options.signal)) : connectPiWorkbench(options);
}

async function connectPiWorkbench({ signal, execute, onAccepted, onQueued, ...input }: ClientOptions, worker?: Worker, headersSignal = signal) {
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
	const supplements = worker ? (await workerMessagesForOperation(input.context)).filter(message => message.state !== "applied").slice(-12).map(({ id, text, scope, tool }) =>
		({ id, text: text.slice(0, 700), scope: scope.slice(0, 160), tool })) : [];
	const scope = supplements.length && input.kind === "project" ?
		[JSON.stringify({ supplements }), input.turn?.scope].filter(Boolean).join("\n").slice(0, 16000) : undefined;
	const message = supplements.length && input.kind === "production" ?
		JSON.stringify({ supplements, source: input.message.slice(0, 11_000) }) : input.message;
	const request = { method: "POST", headers: await aiRequestHeaders(headersSignal), body: JSON.stringify({
		...input, message: message.length <= 22000 ? message : input.message, ...(scope && { turn: { ...input.turn, scope } }),
	}), signal };
	let response = await fetch(endpoint, request);
	while (response.status === 429 && input.kind === "production") {
		const limit = await response.json().catch(() => null);
		if (limit?.code !== "workbench_capacity") throw new Error(limit?.error ?? "Pi 工作台请求受限。");
		onQueued?.(limit.error);
		const retryAfter = Number(response.headers.get("Retry-After")) || 2;
		await new Promise<void>((resolve, reject) => {
			signal.throwIfAborted();
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", abort);
				resolve();
			}, Math.max(1, Math.min(30, retryAfter)) * 1000);
			const abort = () => { clearTimeout(timer); reject(signal.reason); };
			signal.addEventListener("abort", abort, { once:true });
		});
		response = await fetch(endpoint, request);
	}
	if (!response.ok) {
		const result = await response.json();
		if (response.status === 409 && result.available === false)
			return { type: "fallback" as const, reason: String(result.reason) };
		throw new Error(result.error ?? "Pi 工作台运行失败。");
	}
	if (!response.body) throw new Error("Pi 工作台未返回运行事件。");
	await worker?.update({ state: "running" });
	const runToken = response.headers.get("X-OpenCut-Pi-Run");
	if (worker && runToken) worker.steer = async message => {
		const result = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: runToken, context: input.context, messageId: message.id,
				text: message.text, scope: message.scope, tool: message.tool }), signal });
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
					if (frame.reason !== "complete") await worker?.update({ state: frame.reason === "model-error" ? "failed" : "interrupted",
						stateDetail: frame.trace?.error ?? frame.reason });
					return frame;
				}
				if (frame.type === "error") throw new Error(frame.message);
				if (!samePiContext(frame.context, input.context))
					throw new Error("Pi 命令与当前工作台任务不符。");
				signal.throwIfAborted();
				const canCancel = input.actor === "editor" && frame.name === "project_search_assets" ||
					input.kind === "production" && input.initialStage !== "manuscript" &&
					["adopt", "analyze", "search", "write", "decision", "save", "verify"].includes(input.initialStage ?? "") &&
					frame.name === "select_semantic_segment";
				const tool = new AbortController();
				let toolState: "completed" | "cancelled" | "unknown" = "unknown";
				let receiptSent: Promise<void>;
				let settle!: () => void;
				if (worker) {
					receiptSent = new Promise(resolve => { settle = resolve; });
					worker.cancelTool = async id => {
						if (id !== frame.callId) return "unknown";
						if (!canCancel) return "unsupported";
						tool.abort(new DOMException("用户补充改变了此工具的目标。", "AbortError"));
						await receiptSent;
						return toolState;
					};
					await worker.update({ currentTool: { id: frame.callId, name: frame.name },
						...(["project_edit", "timeline_write_segment", "task_segment_update", "timeline_save", "timeline_generate"].includes(frame.name) &&
							{ writeStarted: true }) });
				}
				const reply = await execute(frame, AbortSignal.any([signal, tool.signal])).catch((error: unknown): PiWorkbenchReply => ({
					status: tool.signal.aborted ? "cancelled" : "retryable",
					value: error instanceof Error ? error.message : "工作台工具执行失败。",
				}));
				toolState = reply.status === "cancelled" ? "cancelled" : reply.status === "completed" ? "completed" : "unknown";
				if (worker) {
					settle();
					await worker.update({ currentTool: undefined });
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
