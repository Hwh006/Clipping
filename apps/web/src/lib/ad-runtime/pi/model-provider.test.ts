import { expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Message } from "@earendil-works/pi-ai";
import { Type } from "@earendil-works/pi-ai";
import { createCodexPiModel } from "./codex-provider";
import { createDeepSeekPiModel, resolvePiModel } from "./model-provider";
import { runOpenCutPi, type PiBusinessTool } from "./session";

function stubFetch(handler: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch {
	return Object.assign(handler, { preconnect: () => {} });
}

function response(delta: object, finishReason: string) {
	const frame = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
	return new Response(
		frame({ id: "model-fixture", model: "deepseek-flash", choices: [{ index: 0, delta, finish_reason: null }] }) +
		frame({ id: "model-fixture", model: "deepseek-flash", choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }) +
		"data: [DONE]\n\n",
		{ headers: { "Content-Type": "text/event-stream" } },
	);
}

test("DeepSeek preserves the accepted identity and forwards native tool calls, receipts and frame bytes", async () => {
	const requests: Record<string, any>[] = [];
	const { modelRuntime, model } = await createDeepSeekPiModel({
		modelId: "deepseek-flash", key: "fixture-key",
		request: stubFetch(async (input, init) => {
			expect(String(input)).toBe("https://api.deepseek.com/chat/completions");
			expect(init?.redirect).toBe("error");
			expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-key");
			requests.push(JSON.parse(String(init?.body)));
			return requests.length === 1
				? response({ tool_calls: [{ index: 0, id: "call_frame", type: "function", function: { name: "probe_frame", arguments: "{}" } }] }, "tool_calls")
				: response({ content: '{"nonce":"probe-nonce"}' }, "stop");
		}),
	});
	const messages: Message[] = [{ role: "user", content: "Use the test frame.", timestamp: 1 }];
	const tool = { name: "probe_frame", description: "Read one test frame.", parameters: Type.Object({}) };
	const first = await modelRuntime.completeSimple(model, { messages, tools: [tool] });
	expect(first.stopReason).toBe("toolUse");
	expect(first.content).toEqual([{ type: "toolCall", id: "call_frame", name: "probe_frame", arguments: {} }]);
	messages.push(first, {
		role: "toolResult", toolCallId: "call_frame", toolName: "probe_frame", isError: false, timestamp: 2,
		content: [{ type: "text", text: "probe-nonce" }, { type: "image", mimeType: "image/png", data: "dGVzdA==" }],
	});
	const second = await modelRuntime.completeSimple(model, { messages, tools: [] });
	expect(second.stopReason).toBe("stop");
	expect(second.content[0]).toMatchObject({ type: "text", text: '{"nonce":"probe-nonce"}' });
	expect(requests).toHaveLength(2);
	expect(requests.map((item) => item.model)).toEqual(["deepseek-flash", "deepseek-flash"]);
	for (const item of requests) {
		expect(item.thinking).toEqual({ type: "disabled" });
		expect(item.reasoning_effort).toBeUndefined();
		expect(item.max_tokens).toBe(8192);
	}
	expect(requests.map((item) => item.tools.map((tool: { function: { name: string } }) => tool.function.name))).toEqual([["probe_frame"], []]);
	expect(requests[1].messages).toContainEqual({ role: "tool", tool_call_id: "call_frame", content: "probe-nonce" });
	expect(requests[1].messages).toContainEqual({
		role: "user", content: [
			{ type: "text", text: "Attached image(s) from tool result:" },
			{ type: "image_url", image_url: { url: "data:image/png;base64,dGVzdA==" } },
		],
	});
});

test("DeepSeek keeps the requested effort through Pi tool turns without exposing reasoning in receipts", async () => {
	for (const reasoningEffort of ["low", "high", "max"] as const) {
		const requests: Record<string, any>[] = [];
		const ready = await createDeepSeekPiModel({
			modelId: "deepseek-flash", key: "fixture-key", reasoningEffort,
			request: stubFetch(async (_, init) => {
				requests.push(JSON.parse(String(init?.body)));
				return requests.length === 1
					? response({ reasoning_content: "fixture-private-block",
						tool_calls: [{ index: 0, id: "lookup", type: "function", function: { name: "probe", arguments: "{}" } }] }, "tool_calls")
					: response({ reasoning_content: "fixture-private-block", content: "已查证" }, "stop");
			}),
		});
		const events: unknown[] = [];
		const result = await runOpenCutPi({
			...ready, initialStage: "project", systemPrompt: "请核实", message: "查询",
			tools: [{
				name: "probe", label: "核对", description: "核对事实", stages: ["project"], parameters: Type.Object({}),
				execute: async () => ({ status: "completed", value: "已核实" }),
			}],
			onEvent: event => events.push(event),
		});
		expect(result.reason).toBe("complete");
		expect(result.text).toBe("已查证");
		expect(JSON.stringify([result, events])).not.toContain("fixture-private-block");
		expect(requests).toHaveLength(2);
		for (const item of requests) {
			expect(item.thinking).toEqual({ type: "enabled" });
			expect(item.reasoning_effort).toBe(reasoningEffort);
			expect(item.max_tokens).toBeGreaterThan(8192);
		}
		expect(requests[1].messages.find((msg: { role: string }) => msg.role === "assistant")).toMatchObject({
			reasoning_content: "fixture-private-block", tool_calls: [{ id: "lookup" }],
		});
	}
});

test("DeepSeek errors do not leak remote payloads or cause hidden provider retries", async () => {
	let requests = 0;
	const { modelRuntime, model } = await createDeepSeekPiModel({
		modelId: "deepseek-flash", key: "fixture-key",
		request: stubFetch(async () => {
			requests++;
			return new Response("a remote error must not quote user content", { status: 429 });
		}),
	});
	const failed = await modelRuntime.completeSimple(model, {
		messages: [{ role: "user", content: "Hello", timestamp: 1 }],
	}, { maxRetries: 2 });
	expect(failed.stopReason).toBe("error");
	expect(failed.errorMessage).toContain("429");
	expect(failed.errorMessage).not.toContain("remote error");
	expect(requests).toBe(1);
});

test("Codex has an Agent model route; unconfigured DeepSeek is unavailable", async () => {
	const route = { revision: "fixture", mediaModel: "fixture", legacyMedia: false };
	expect(await resolvePiModel({ ...route, provider: "codex" })).toMatchObject({
		status: "ready", model: { id: "gpt-5.6-sol" },
	});
	expect(await resolvePiModel({ ...route, provider: "codex", chatModel: "gpt-6.3-astra", reasoningEffort: "high" })).toMatchObject({
		status: "ready", model: { id: "gpt-6.3-astra" },
	});
	expect(await resolvePiModel({ ...route, provider: "deepseek" })).toMatchObject({
		status: "unavailable", provider: "deepseek", reason: expect.any(String),
	});
	await expect(createDeepSeekPiModel({ modelId: "deepseek-v4-pro", key: "fixture-key" })).rejects.toThrow("图像通道");
});

test("production keeps receiving completed host tools after total tool waiting exceeds its active budget", async () => {
	const route = { provider: "codex", chatModel: "fixture", revision: "fixture", mediaModel: "fixture", legacyMedia: false } as const;
	let requests = 0;
	const { model, modelRuntime } = await createCodexPiModel({
		route,
		invoke: async () => ++requests <= 2
			? { tool: "select_semantic_segment", arguments_json: "{}", text: null }
			: { tool: null, arguments_json: null, text: "查证已完成" },
	});
	const selectSegment: PiBusinessTool = {
		name: "select_semantic_segment", label: "查片", description: "等待浏览器查片回执",
		stages: ["selection"], parameters: Type.Object({}),
		async execute({ signal }) {
			await delay(340, undefined, { signal });
			return { status: "completed", value: "已保存查片结果" };
		},
	};
	const result = await runOpenCutPi({
		model, modelRuntime, initialStage: "selection", message: "逐段查片", systemPrompt: "只调用当前工具。",
		tools: [selectSegment], limits: { activeMs: 600, concurrency: 1 }, pauseActiveTimeoutDuringTools: true,
	});
	expect(result.reason).toBe("complete");
	expect(result.receipts.map(({ receipt }) => receipt.value)).toEqual(["已保存查片结果", "已保存查片结果"]);
	expect(requests).toBe(3);
});

test("a production deadline aborts an in-flight host tool even while the active timer is paused", async () => {
	const route = { provider: "codex", chatModel: "fixture", revision: "fixture", mediaModel: "fixture", legacyMedia: false } as const;
	const { model, modelRuntime } = await createCodexPiModel({
		route,
		invoke: async () => ({ tool: "select_semantic_segment", arguments_json: "{}", text: null }),
	});
	const deadline = new AbortController();
	let toolSignal: AbortSignal | undefined;
	const result = await runOpenCutPi({
		model, modelRuntime, initialStage: "selection", message: "逐段查片", systemPrompt: "只调用当前工具。",
		signal: deadline.signal, pauseActiveTimeoutDuringTools: true,
		tools: [{
			name: "select_semantic_segment", label: "查片", description: "等待浏览器查片回执",
			stages: ["selection"], parameters: Type.Object({}),
			async execute({ signal }) {
				toolSignal = signal;
				deadline.abort(new DOMException("本次制作已超时", "TimeoutError"));
				await delay(1000, undefined, { signal });
				return { status: "completed", value: null };
			},
		}],
	});
	expect(toolSignal?.aborted).toBe(true);
	expect(result.reason).toBe("cancelled");
	expect(result.receipts).toEqual([]);
});

test("Codex's decisions activate assembly and writing only in successive Agent tool rounds", async () => {
	const route = { provider: "codex", chatModel: "fixture", revision: "fixture", mediaModel: "fixture", legacyMedia: false } as const;
	for (const [first, recover, expected] of [
		["timeline_generate", false, []],
		["timeline_generate", true, ["assemble_timeline", "timeline_generate"]],
		["bad-json", true, ["assemble_timeline", "timeline_generate"]],
		["assemble_timeline", true, ["assemble_timeline", "timeline_generate"]],
	] as const) {
		const executed: string[] = [];
		const requested: string[][] = [];
		const { modelRuntime, model } = await createCodexPiModel({
			route,
			invoke: async ({ prompt, outputSchema, route: configured }) => {
				expect(configured).toEqual(route);
				const { active_tools, history } = JSON.parse(prompt) as {
					active_tools: { name: string }[]; history: unknown[]; correction?: string;
				};
				const names = active_tools.map(({ name }) => name);
				requested.push(names);
				expect(outputSchema).toMatchObject({ properties: { tool: { enum: [...names, null] } } });
				if (requested.length === 2 && first !== "assemble_timeline")
					expect(JSON.stringify(history)).toContain(first === "bad-json" ? "JSON 对象" : "工具当前未开放");
				if (names[0] === "timeline_generate") expect(JSON.stringify(history)).toContain("verified-assembly");
				if (!names.length) return { tool: null, arguments_json: null, text: "已保存" };
				if (first === "bad-json" && requested.length === 1)
					return { tool: "assemble_timeline", arguments_json: "[]", text: null };
				return { tool: requested.length === 1 || !recover ? first : names[0], arguments_json: "{}", text: "" };
			},
		});
		const tool = (name: string, stage: string, nextStage: string, value: string): PiBusinessTool => ({
			name, label: name, description: name, stages: [stage], parameters: Type.Object({}),
			execute: async () => {
				executed.push(name);
				return { status: "completed", value, nextStage };
			},
		});
		const result = await runOpenCutPi({
			model, modelRuntime, initialStage: "assembly", terminalStage: "delivered",
			message: "用采用稿生成视频。", systemPrompt: "根据已核对的回执调用制作工具。",
			tools: [
				tool("assemble_timeline", "assembly", "generate", "verified-assembly"),
				tool("timeline_generate", "generate", "delivered", "saved-version"),
			],
		});
		expect(executed).toEqual([...expected]);
		expect(result.reason).toBe(expected.length ? "complete" : "no-progress");
		expect(requested).toHaveLength(result.used.modelRounds);
		const assemblyCalls = first === "assemble_timeline" ? [["assemble_timeline"]] : [["assemble_timeline"], ["assemble_timeline"]];
		expect(requested).toEqual(expected.length ? [...assemblyCalls, ["timeline_generate"], []] : [["assemble_timeline"], ["assemble_timeline"], ["assemble_timeline"]]);
	}
});
