import { expect, test } from "bun:test";
import { GET, PATCH, POST, PUT } from "./route";

test("edit recovery checks server liveness for the exact original chat and operation", async () => {
	const projectId = "recovery-p";
	const chatId = "recovery-chat";
	const operationId = "recovery-edit";
	const key = JSON.stringify([projectId, chatId, operationId]);
	const state = globalThis as typeof globalThis & {
		openCutPiWorkbenchSessions: { active: Map<string, unknown> };
		openCutPiStartingEdits: Set<string>;
	};
	const check = (params: URLSearchParams) => GET(new Request("http://127.0.0.1/api/ad-runtime/pi?" + params, {
		headers: { host: "127.0.0.1" },
	}));
	const params = new URLSearchParams({ projectId, chatId, editOperationId: operationId });
	expect((await check(params).json()).editExecutionActive).toBe(false);
	state.openCutPiStartingEdits.add(key);
	try {
		expect((await check(params).json()).editExecutionActive).toBe(true);
		const duplicate = await POST(new Request("http://127.0.0.1/api/ad-runtime/pi", {
			method: "POST", headers: { host: "127.0.0.1", "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "project", actor: "editor", message: "继续",
				context: { projectId, conversationId: chatId, runId: operationId } }),
		}));
		expect(duplicate.status).toBe(423);
	} finally {
		state.openCutPiStartingEdits.delete(key);
	}
	state.openCutPiWorkbenchSessions.active.set(key, {});
	try {
		expect((await check(params).json()).editExecutionActive).toBe(true);
		params.set("chatId", "other-chat");
		expect((await check(params).json()).editExecutionActive).toBe(false);
		params.delete("projectId");
		expect(check(params).status).toBe(422);
	} finally {
		state.openCutPiWorkbenchSessions.active.delete(key);
	}
});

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

test("production receipts can advance through narration and alignment before footage search", async () => {
	const context = { projectId: "p", conversationId: "chat", runId: "production-with-audio" };
	const state = globalThis as typeof globalThis & { openCutPiWorkbenchSessions: { pending: Map<string, unknown> } };
	for (const [stage, nextStage] of [["analyze", "narration"], ["narration", "align"], ["align", "search"], ["narration", "search"]] as const) {
		const reply = { context, token: crypto.randomUUID(), requestId: crypto.randomUUID(), status: "completed", value: {}, nextStage };
		const key = reply.token + ":" + reply.requestId;
		const delivered: unknown[] = [];
		state.openCutPiWorkbenchSessions.pending.set(key, { stage, context, resolve: (result: unknown) => delivered.push(result) });
		const send = (next: string) => PUT(new Request("http://127.0.0.1/api/ad-runtime/pi", {
			method: "PUT", headers: { "Content-Type": "application/json", host: "127.0.0.1" },
			body: JSON.stringify({ ...reply, nextStage: next }),
		}));
		try {
			expect((await send("delivered")).status).toBe(409);
			expect((await send(nextStage)).status).toBe(204);
			expect(delivered).toEqual([{ status: "completed", value: {}, nextStage }]);
		} finally {
			state.openCutPiWorkbenchSessions.pending.delete(key);
		}
	}
});

test("a supplement is routed once and only to its addressed live worker", async () => {
	const context = { projectId: "actual-a", conversationId: "chat-a", taskId: "task-a", runId: "turn-a" };
	const token = crypto.randomUUID();
	const key = crypto.randomUUID();
	const state = globalThis as typeof globalThis & { openCutPiWorkbenchSessions: { active: Map<string, unknown> } };
	const delivered: string[] = [];
	state.openCutPiWorkbenchSessions.active.set(key, { context, token, worker: true,
		abort: new AbortController(), inputs: new Map(),
		steer: async (message: string) => { delivered.push(message); return true; } });
	const input = { token, context, messageId: "supplement", text: "后面不使用近景", scope: "未写轨的段" };
	const send = (body: unknown) => PATCH(new Request("http://127.0.0.1/api/ad-runtime/pi", {
		method: "PATCH", headers: { "Content-Type": "application/json", host: "127.0.0.1" }, body: JSON.stringify(body),
	}));
	try {
		expect((await send({ ...input, context: { ...context, projectId: "actual-b" } })).status).toBe(409);
		expect((await send(input)).status).toBe(200);
		expect((await send(input)).status).toBe(200);
		expect(delivered.map(message => JSON.parse(message))).toEqual([{ messageRef: input.messageId, userSupplement: input.text, scope: input.scope }]);
	} finally {
		state.openCutPiWorkbenchSessions.active.delete(key);
	}
});
