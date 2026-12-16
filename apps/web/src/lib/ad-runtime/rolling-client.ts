import type {
	CurrentInput, ExecutionReply, ReflectInput, ReflectReply, RollingReply, RollingRequest, RollingSession,
} from "../../../../../rust/ad-script/rolling-agent";
import { aiRequestHeaders } from "./ai-settings-client";

type Checkpoint = (state: RollingSession) => Promise<void> | void;
type Event = { checkpoint: RollingSession } | { result: RollingReply } | { error: string };

async function runCurrent(request: RollingRequest, signal: AbortSignal, checkpoint?: Checkpoint) {
	const response = await fetch("/api/ad-runtime/pi/rolling", {
		method: "POST", headers: await aiRequestHeaders(signal), body: JSON.stringify(request), signal,
	});
	if (!response.ok || !response.body) {
		const value = await response.json().catch(() => ({}));
		throw new Error(value.error ?? "当前段 Agent 不可用。");
	}
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) throw new Error("当前段交接中断，请从已记录的检查点继续。");
			buffer += value;
			const lines = buffer.split("\n");
			buffer = lines.pop()!;
			for (const line of lines) {
				signal.throwIfAborted();
				const event: Event = JSON.parse(line);
				if ("error" in event) throw new Error(event.error);
				if ("checkpoint" in event) {
					await checkpoint?.(event.checkpoint);
					continue;
				}
				if (request.role === "main" && (!("fingerprint" in event.result) || event.result.fingerprint !== request.input.fingerprint))
					throw new Error("质检回执不属于当前提案。");
				return event.result;
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}

export function executeCurrent(input: CurrentInput, signal: AbortSignal, checkpoint?: Checkpoint) {
	return runCurrent({ role: "editor", input }, signal, checkpoint) as Promise<ExecutionReply>;
}

export function reflectCurrent(input: ReflectInput, signal: AbortSignal, checkpoint?: Checkpoint) {
	return runCurrent({ role: "main", input }, signal, checkpoint) as Promise<ReflectReply>;
}
