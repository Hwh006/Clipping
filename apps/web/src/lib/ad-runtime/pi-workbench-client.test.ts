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
