import { expect, test } from "bun:test";
import { PUT } from "./route";

test("a lost acknowledgement can replay the identical receipt without redelivering the tool result", async () => {
	const context = { projectId: "p", conversationId: "chat", runId: "turn" };
	const reply = { context, token: crypto.randomUUID(), requestId: crypto.randomUUID(), status: "completed", value: { version: 2 } };
	const state = globalThis as typeof globalThis & { openCutPiWorkbenchSessions: { pending: Map<string, unknown> } };
	let delivered = 0;
	state.openCutPiWorkbenchSessions.pending.set(reply.token + ":" + reply.requestId, {
		stage: "project", context, resolve: () => { delivered++; },
	});
	const send = async (data: unknown) => (await PUT(new Request("http://127.0.0.1/api/ad-runtime/pi", {
		method: "PUT", headers: { "Content-Type": "application/json", host:"127.0.0.1" }, body: JSON.stringify(data),
	}))).status;
	expect(await send({ ...reply, context: { ...context, runId: "other" } })).toBe(409);
	expect(await send(reply)).toBe(204);
	expect(await send(reply)).toBe(204);
	expect(await send({ ...reply, value: { version: 3 } })).toBe(409);
	expect(await send({ ...reply, requestId: crypto.randomUUID() })).toBe(409);
	expect(delivered).toBe(1);
});

test("main and editing sessions have separate write capabilities", async () => {
	const { projectTools } = await import("@/lib/ad-runtime/pi/project-tools");
	const execute = async () => ({ status: "completed" as const, value: null });
	const main = projectTools(execute).map(tool => tool.name);
	const editor = projectTools(execute, true).map(tool => tool.name);
	expect(main).toContain("task_handoff");
	expect(main).not.toContain("project_edit");
	expect(editor).toContain("project_edit");
	expect(editor).toContain("project_memory_list");
	expect(editor).not.toContain("task_handoff");
	expect(editor).not.toContain("project_memory_change");
});
