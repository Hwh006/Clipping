import { samePiContext } from "./pi-workbench-contract";
import { aiRequestHeaders } from "./ai-settings-client";
import type {
	PiWorkbenchCommand,
	PiWorkbenchFrame,
	PiWorkbenchReply,
	PiWorkbenchRequest,
} from "./pi-workbench-contract";

export async function runPiWorkbench({
	signal,
	execute,
	onAccepted,
	onQueued,
	...input
}: PiWorkbenchRequest & {
	signal: AbortSignal;
	onAccepted?: () => void;
	onQueued?: (reason: string) => void;
	execute: (command: PiWorkbenchCommand) => Promise<PiWorkbenchReply>;
}) {
	const endpoint = "/api/ad-runtime/pi";
	const configuration = await fetch(endpoint, { cache: "no-store", signal });
	if (!configuration.ok) return;
	const state = await configuration.json();
	const enabled = input.kind === "project" ? state.projectEnabled : input.kind === "production" ? state.productionEnabled ?? state.enabled : state.enabled;
	if (!enabled && !input.resuming) return;
	const request = { method: "POST", headers: await aiRequestHeaders(signal), body: JSON.stringify(input), signal };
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
				if (frame.type === "done") return frame;
				if (frame.type === "error") throw new Error(frame.message);
				if (!samePiContext(frame.context, input.context))
					throw new Error("Pi 命令与当前工作台任务不符。");
				signal.throwIfAborted();
				const reply = await execute(frame).catch((error: unknown): PiWorkbenchReply => ({
					status: "retryable",
					value: error instanceof Error ? error.message : "工作台工具执行失败。",
				}));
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
