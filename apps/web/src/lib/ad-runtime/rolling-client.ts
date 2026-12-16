import type {
	CurrentInput, ReflectInput, RollingReply, RollingRequest, RollingSession,
} from "../../../../../rust/ad-script/rolling-agent";
import { aiRequestHeaders } from "./ai-settings-client";

type Checkpoint = (state: RollingSession) => Promise<void> | void;
type Event = { checkpoint: RollingSession } | { result: RollingReply } | { error: string };
type Call<T> = { input: T; signal: AbortSignal; checkpoint?: Checkpoint };

async function runCurrent({ input: request, signal, checkpoint }: Call<RollingRequest>) {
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
				return event.result;
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}

export async function executeCurrent({ input, signal, checkpoint }: Call<CurrentInput>) {
	const result = await runCurrent({ input: { role: "editor", input }, signal, checkpoint });
	if ("fingerprint" in result) throw new Error("剪辑执行不能返回画面质检决定。");
	return result;
}

export async function reflectCurrent({ input, signal, checkpoint }: Call<ReflectInput>) {
	const result = await runCurrent({ input: { role: "main", input }, signal, checkpoint });
	if (!("fingerprint" in result) || result.fingerprint !== input.fingerprint)
		throw new Error("质检回执不属于当前提案。");
	return result;
}
