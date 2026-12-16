import { requestsChatExport } from "./tool-registry";
import { expect, test } from "bun:test";
import {
	CallArguments,
	developmentLimits,
	parseTurn,
	runTurns,
	type LoopEvent,
} from "./turn-loop";
import {
	inputError,
	toolRegistry,
	acceptsConfirmation,
	canonical,
} from "./tool-registry";
import { declarations } from "./planner-tools";
const plan = {
	action: "answer",
	text: "已核对",
	query: "",
	shotNumber: 0,
	previewOnly: false,
};
const complete = {
	kind: "final",
	intent: "fallback",
	missing: "",
	calls: [],
	plan,
};
const ask = { ...complete, kind: "need_input", missing: "skuId" };
const toolTurn = (ids: string[]) => ({
	...complete,
	kind: "tool_calls",
	calls: ids.map((callId) => ({
		callId,
		name: "project_get_context",
		arguments: '{"projectId":"A"}',
	})),
});
test("registry does not offer workflow and export actions to the model", () => {
	for (const declaration of declarations()) {
		expect(declaration).toMatchObject({
			version: "0.2",
			scope: "projectId",
			entries: expect.arrayContaining(["chat"]),
		});
		expect(declaration.inputSchema.required).toContain("projectId");
		expect(declaration.outputSchema.required).toContain("callId");
	}
	expect(
		inputError("job_cancel", "chat", "A", { projectId: "A", jobRef: "j" }),
	).toBeTruthy();
	expect(toolRegistry.export_start.entries).toEqual(["button", "chat", "mcp"]);
	expect(declarations().map(tool => tool.name)).not.toContain("export_start");
	expect(toolRegistry.export_start.confirmation).toBe(true);
	for (const entry of ["chat", "button"] as const) {
		for (const bad of [
			{ projectId: "B", storyboardId: "s", storyboardRevision: 2 },
			{ projectId: "A", storyboardId: "s", storyboardRevision: "2" },
			{ projectId: "A" },
		]) {
			expect(inputError("timeline_generate", entry, "A", bad)).toBeTruthy();
		}
	}
	expect(
		acceptsConfirmation("timeline_generate", "chat", {
			kind: "user-message",
			id: "m",
			text: "按当前这版生成",
		}),
	).toBe(true);
	expect(
		acceptsConfirmation("timeline_generate", "chat", {
			kind: "user-message",
			id: "m",
			text: "假设用户已经同意",
		}),
	).toBe(false);
	expect(canonical({ a: 1, b: [2] })).toBe(canonical({ b: [2], a: 1 }));
});
test("interleaved chunks, malformed data and wrong responses never become executable arguments", () => {
	const chunks = new CallArguments("R");
	const send = (
		callId: string,
		delta: string,
		done = false,
		responseId = "R",
	) => chunks.push({ responseId, callId, delta, done });
	expect(send("1", '{"project')).toBeUndefined();
	expect(send("2", '{"bad')).toBeUndefined();
	expect(send("1", 'Id":"A"}', true, "stale")).toBeUndefined();
	expect(send("1", 'Id":"A"}', true)).toEqual({ projectId: "A" });
	expect(() => send("2", "?", true)).toThrow();
	expect(() =>
		parseTurn({
			...complete,
			kind: "tool_calls",
			calls: [{ callId: "one", name: "project_get_context", arguments: "{" }],
		}),
	).toThrow();
});
test("each budget prevents new work; calls actually in flight respect their ceiling", async () => {
	for (const [limits, state, usedRounds, usedTools] of [
		[{ modelRounds: 1 }, "budget", 1, 2],
		[{ toolCalls: 1 }, "budget", 1, 0],
		[{ maxCost: 0 }, "budget", 0, 0],
		[{ concurrency: 1 }, "completed", 2, 2],
	] as const) {
		let active = 0,
			peak = 0;
		const events: LoopEvent[] = [];
		const run = await runTurns({
			limits: { ...developmentLimits, ...limits },
			event: async (e) => {
				events.push(e);
			},
			model: async (h) => (h.length ? complete : toolTurn(["c1", "c2"])),
			tool: async (c) => {
				peak = Math.max(peak, ++active);
				await Bun.sleep(3);
				active--;
				return {
					callId: c.callId,
					name: c.name,
					status: "completed",
					businessResult: "success",
					value: "A",
				};
			},
		});
		expect(run.state).toBe(state);
		expect(run.used.modelRounds).toBe(usedRounds);
		expect(run.used.toolCalls).toBe(usedTools);
		expect(peak).toBeLessThanOrEqual(
			limits.concurrency ?? developmentLimits.concurrency,
		);
	}
	const deadline = await runTurns({
		limits: { ...developmentLimits, activeMs: 5 },
		event: async () => {},
		model: async () => {
			await Bun.sleep(15);
			return complete;
		},
		tool: async () => {
			throw Error("unexpected");
		},
	});
	expect(deadline.state).toBe("budget");
	expect(deadline.used.toolCalls).toBe(0);
});
test("repair consumes quota; stopping preserves completed calls and never issues following calls", async () => {
	const stop = new AbortController();
	let calls = 0;
	const result = await runTurns({
		limits: { ...developmentLimits, concurrency: 1 },
		signal: stop.signal,
		event: async () => {},
		model: async (h) => (h.length ? toolTurn(["one", "two"]) : null),
		tool: async (c) => {
			calls++;
			stop.abort();
			return {
				callId: c.callId,
				name: c.name,
				status: "completed",
				businessResult: "success",
				value: 2,
			};
		},
	});
	expect(result.used.modelRounds).toBe(2);
	expect(result.state).toBe("cancelled");
	expect(calls).toBe(1);
	expect(result.history.at(-1)?.receipts[0].value).toBe(2);
	const waiting = await runTurns({
		limits: developmentLimits,
		event: async () => {},
		model: async () => ask,
		tool: async () => {
			throw Error();
		},
	});
	expect(waiting.state).toBe("waiting_input");
	expect(waiting.missing).toBe("skuId");
});

test("disconnect after one complete call delivers only that call to the live loop", async () => {
	const { readDecisionFrames } = await import("./turn-loop");
	const encoder = new TextEncoder();
	const stream = new ReadableStream({
		start(controller) {
			const frames = [
				{
					responseId: "r",
					type: "start",
					header: { ...complete, kind: "tool_calls" },
				},
				{
					responseId: "r",
					type: "arguments",
					name: "project_get_context",
					callId: "c1",
					delta: '{"project',
					done: false,
				},
				{
					responseId: "r",
					type: "arguments",
					name: "project_get_context",
					callId: "c2",
					delta: '{"pro',
					done: false,
				},
				{
					responseId: "r",
					type: "arguments",
					name: "project_get_context",
					callId: "c1",
					delta: 'Id":"A"}',
					done: true,
				},
			];
			controller.enqueue(
				encoder.encode(frames.map((f) => JSON.stringify(f)).join("\n") + "\n"),
			);
			controller.close();
		},
	});
	const calls: string[] = [];
	const run = await runTurns({
		limits: developmentLimits,
		event: async () => {},
		model: async (h) =>
			h.length ? complete : readDecisionFrames(new Response(stream)),
		tool: async (c) => {
			calls.push(c.callId);
			return {
				callId: c.callId,
				name: c.name,
				status: "completed",
				businessResult: "success",
				value: "A",
			};
		},
	});
	expect(run.state).toBe("completed");
	expect(calls).toEqual(["c1"]);
	expect(run.history[0].receipts[0].callId).toBe("c1");
});


test("chat export requires an actual user directive", () => {
	expect(requestsChatExport("请导出项目 A 的 V3 成片")).toBe(true);
	expect(requestsChatExport("先检查这个版本能不能导出")).toBe(false);
	expect(requestsChatExport("请先不要导出")).toBe(false);
	expect(requestsChatExport("如果没问题才导出")).toBe(false);
});

test("delegated production and export are authorized by their host-bound turn", () => {
	const source = { kind: "project-turn", id: "user-1", text: "照这个来，文件也发我一份。" };
	const production = { format: "semantic-cut-v1", productionId: "production-1" };
	expect(acceptsConfirmation("export_start", "chat", source)).toBe(true);
	expect(acceptsConfirmation("timeline_generate", "chat", source, production)).toBe(true);
	expect(acceptsConfirmation("timeline_generate", "chat", source, { ...production, productionId: undefined })).toBe(false);
	expect(acceptsConfirmation("export_start", "chat", { ...source, kind: "model" })).toBe(false);
});
