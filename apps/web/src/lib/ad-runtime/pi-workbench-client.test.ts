import { expect, spyOn, test } from "bun:test";
import { runPiWorkbench } from "./pi-workbench-client";

test("Workbench reports the actual Pi Session for the matching chat and turn", async () => {
	const context = { conversationId: "chat-1", runId: "turn-1", projectId: "project-A" };
	const trace: string[] = [];
	const fetcher = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ projectEnabled: true }))
		.mockResolvedValueOnce(new Response([
			JSON.stringify({ type: "session", context, sessionRef: "pi-session-id" }),
			JSON.stringify({ type: "done", reason: "complete", text: "回复", calls: 0 }),
		].join("\n") + "\n"));
	try {
		const result = await runPiWorkbench({ kind: "project", message: "查阅项目", context, signal: new AbortController().signal,
			onSession: ref => { trace.push(ref); }, execute: async () => { throw new Error("不应收到工具调用"); } });
		expect(result).toMatchObject({ type: "done", reason: "complete" });
		expect(trace).toEqual(["pi-session-id"]);
	} finally {
		fetcher.mockRestore();
	}
});

test("Workbench still executes tools when context is large and recording the Pi session fails", async () => {
	const context = { conversationId: "chat-1", runId: "turn-1", projectId: "project-A" };
	const fetcher = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ projectEnabled: true }))
		.mockResolvedValueOnce(new Response([
			JSON.stringify({ type: "session", context, sessionRef: "pi-session-id" }),
			JSON.stringify({ type: "tool", context, token: "token", requestId: "request-1", callId: "call-1",
				stage: "project", name: "context_get", args: {} }),
			JSON.stringify({ type: "done", reason: "complete", text: "回复", calls: 1 }),
		].join("\n") + "\n"))
		.mockResolvedValueOnce(new Response(null, { status: 204 }));
	try {
		const executed: string[] = [];
		const result = await runPiWorkbench({ kind: "project", message: "查阅项目", context, signal: new AbortController().signal,
			turn: { scope: "项目记录".repeat(10_000) },
			onSession: async () => { throw new Error("History storage unavailable"); },
			execute: async ({ name }) => {
				executed.push(name);
				return { status: "completed", value: null };
			},
		});
		expect(result).toMatchObject({ type: "done", reason: "complete", calls: 1 });
		expect(executed).toEqual(["context_get"]);
		const request = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
		expect(request.turn.scope.length).toBeLessThanOrEqual(16_000);
		expect(request.turn.scope).toContain("context_get");
		expect(fetcher.mock.calls[2]?.[1]?.method).toBe("PUT");
	} finally {
		fetcher.mockRestore();
	}
});
