import { afterEach, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { modelProvider, runModel, toolEvidenceImage } from "./model-server";
import type { ModelLogEvent } from "./model-log";
import { skillRegistry } from "./skills-server";
import { runRequestSkill } from "../../../../../rust/ad-script/request-skill";
import { parseIntentPlan } from "../../../../../rust/ad-script/intent-recognition";
import { parseQueryRewrite } from "../../../../../rust/ad-script/query-rewrite";

const schema = { type: "object", properties: { rows: { type: "array" } } };
const original = { ...process.env };
const requestBody = z.object({
	messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
	response_format: z.unknown().optional(),
});
afterEach(() => {
	process.env = { ...original };
});

function configure(provider?: string) {
	process.env.OPENCUT_AD_SCRIPT_PROVIDER = provider ?? "";
	process.env.OPENCUT_AD_SCRIPT_BASE_URL = "https://example.test/v1/";
	process.env.OPENCUT_AD_SCRIPT_API_KEY = "test-key";
	process.env.OPENCUT_AD_SCRIPT_MODEL = "test-model";
}
function reply(content: string) {
	return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
		status: 200,
	});
}
/** 只替换请求函数本身；`fetch` 还带 `preconnect`，补齐即可满足类型。 */
function stubFetch(handler: (...args: Parameters<typeof fetch>) => Promise<Response>) {
	globalThis.fetch = Object.assign(handler, { preconnect: () => {} });
}

test("默认走 codex，显式 chat/openai 才切换", () => {
	process.env.OPENCUT_AD_SCRIPT_PROVIDER = "";
	expect(modelProvider()).toBe("codex");
	process.env.OPENCUT_AD_SCRIPT_PROVIDER = "codex";
	expect(modelProvider()).toBe("codex");
	process.env.OPENCUT_AD_SCRIPT_PROVIDER = "chat";
	expect(modelProvider()).toBe("chat");
	process.env.OPENCUT_AD_SCRIPT_PROVIDER = "OpenAI";
	expect(modelProvider()).toBe("chat");
});

test("兼容端点：去掉结尾斜杠后请求 chat/completions，并剥掉 ```json 包裹", async () => {
	configure("chat");
	const calls: { url: string; body: z.infer<typeof requestBody> }[] = [];
	stubFetch(async (...args: Parameters<typeof fetch>) => {
		const [input, init] = args;
		calls.push({
			url: String(input),
			body: requestBody.parse(JSON.parse(String(init?.body ?? "{}"))),
		});
		return reply('```json\n{"rows":[]}\n```');
	});
	const result = await runModel({
		prompt: "测试提示",
		signal: new AbortController().signal,
		outputSchema: schema,
	});
	expect(result).toEqual({ rows: [] });
	expect(calls).toHaveLength(1);
	expect(calls[0].url).toBe("https://example.test/v1/chat/completions");
	expect(calls[0].body.messages[0].role).toBe("system");
	expect(String(calls[0].body.messages[0].content)).toContain('"rows"');
	expect(calls[0].body.response_format).toEqual({ type: "json_object" });
});

test("兼容端点：配置不全时直接报错，不静默回落本地", async () => {
	configure("chat");
	delete process.env.OPENCUT_AD_SCRIPT_API_KEY;
	await expect(
		runModel({
			prompt: "测试提示",
			signal: new AbortController().signal,
			outputSchema: schema,
		}),
	).rejects.toThrow("缺少 OPENCUT_AD_SCRIPT_BASE_URL");
});

test("DeepSeek JSON calls respect the selected effort and log only the answer", async () => {
	const home = await mkdtemp(join(tmpdir(), "opencut-thinking-"));
	const savedFetch = globalThis.fetch;
	try {
		process.env.OPENCUT_AD_HOME = join(home, "library");
		process.env.DEEPSEEK_API_KEY = "fixture-key";
		const model = "deepseek-flash";
		for (const reasoningEffort of ["off", "low", "high", "max"] as const) {
			const events: ModelLogEvent[] = [];
			const calls: Record<string, unknown>[] = [];
			stubFetch(async (_, init) => {
				calls.push(JSON.parse(String(init?.body)));
				return Response.json({ choices: [{ message: { content: '{"rows":[]}', reasoning_content: "fixture-private-block" } }] });
			});
			const result = await runModel({
				prompt: "测试", signal: AbortSignal.timeout(4000), outputSchema: schema,
				route: { provider: "deepseek", chatModel: model, mediaModel: model, reasoningEffort, revision: "fixture", legacyMedia: false },
				trace: event => events.push(event),
			});
			expect(result).toEqual({ rows: [] });
			expect(calls).toHaveLength(1);
			expect(calls[0]).toMatchObject({ model, response_format: { type: "json_object" } });
			expect(calls[0].thinking).toEqual({ type: reasoningEffort === "off" ? "disabled" : "enabled" });
			expect(calls[0].reasoning_effort).toBe(reasoningEffort === "off" ? undefined : reasoningEffort);
			expect(calls[0].max_tokens).toBe(reasoningEffort === "off" ? 8192 : 32768);
			expect(JSON.stringify(events)).not.toContain("fixture-private-block");
		}
	} finally {
		globalThis.fetch = savedFetch;
		await rm(home, { recursive: true, force: true });
	}
});

test("兼容端点：模型返回非 JSON 内容时报可读错误", async () => {
	configure("chat");
	stubFetch(async () => reply("好的，我来帮你分镜"));
	await expect(
		runModel({
			prompt: "测试提示",
			signal: new AbortController().signal,
			outputSchema: schema,
		}),
	).rejects.toThrow("不是有效 JSON");
});

test("兼容端点：纯文本模型收到参考图时直接报错，不发请求", async () => {
	configure("chat");
	let calls = 0;
	stubFetch(async () => {
		calls += 1;
		return reply('{"rows":[]}');
	});
	await expect(
		runModel({
			prompt: "测试提示",
			signal: new AbortController().signal,
			outputSchema: schema,
			images: [{ dataUrl: "data:image/png;base64,AA" }],
		}),
	).rejects.toThrow("不支持参考图");
	expect(calls).toBe(0);
});

test("兼容端点：视觉模型把图片放进消息体", async () => {
	configure("chat");
	process.env.OPENCUT_AD_SCRIPT_MODEL = "test-vision-model";
	let sent = "";
	stubFetch(async (...args: Parameters<typeof fetch>) => {
		sent = String(args[1]?.body ?? "");
		return reply('{"rows":[]}');
	});
	await runModel({
		prompt: "测试提示",
		signal: new AbortController().signal,
		outputSchema: schema,
		images: [{ dataUrl: "data:image/png;base64,AA" }],
	});
	expect(sent).toContain("image_url");
});

test("Codex accepts more image bytes only for bounded server-issued tool evidence", async () => {
	const jpeg = Buffer.alloc(256 * 1024);
	jpeg.set([0xff, 0xd8, 0xff], 0);
	jpeg.set([0xff, 0xd9], jpeg.length - 2);
	const dataUrl = "data:image/jpeg;base64," + jpeg.toString("base64");
	const options = {
		prompt: "test", outputSchema: schema,
		route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false } as const,
		signal: AbortSignal.abort(new Error("cancelled before launching the fixture CLI")),
	};
	const ordinary = Array.from({ length: 13 }, () => ({ dataUrl }));
	const evidence = { dataUrl, [toolEvidenceImage]: true } as const;
	await expect(runModel({ ...options, images: ordinary })).rejects.toThrow("3 MiB");
	await expect(runModel({ ...options, images: Array(32).fill(evidence) }))
		.rejects.toThrow("cancelled before launching the fixture CLI");
	await expect(runModel({ ...options, images: Array(33).fill(evidence) })).rejects.toThrow("32 张");
	await expect(runModel({ ...options, images: [{ ...evidence, dataUrl: "data:image/jpeg;base64,AAAA" }] }))
		.rejects.toThrow("格式不符");
});

// Keep the real child process, pipes and output files. Redirect only the
// executable to the test runtime, without relying on PATH or a POSIX shell.
async function withCodexFixture(run: (fixture: { ack: string; state?: string; args?: readonly string[] }) => Promise<void>) {
	const dir = await mkdtemp(join(tmpdir(), "opencut-model-cli-"));
	const script = join(dir, "fixture.mjs");
	const fixture: Parameters<typeof run>[0] = { ack: join(dir, "continue") };
	const spawn = childProcess.spawn;
	const runtime: { spawn: (...args: Parameters<typeof spawn>) => ReturnType<typeof spawn> } = childProcess;
	const cli = spyOn(runtime, "spawn").mockImplementation((...args) => {
		const [command, options, settings] = args;
		if (command !== "codex" || !options?.includes("--json")) throw new Error("Unexpected fixture command");
		fixture.args = options;
		return spawn(process.execPath, [script, fixture.ack, fixture.state ?? "trace", ...options], settings);
	});
	try {
		expect(runtime.spawn).toBe(cli);
		await writeFile(script, `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
if (!prompt.trim()) process.exit(2);
const [, , ack, state] = process.argv;
const send = event => console.log(JSON.stringify(event));
if (state === "rewrite") {
	const schema = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--output-schema") + 1], "utf8"));
	const reading = Boolean(schema.properties.decision);
	if (!reading && !schema.properties.original_query) process.exit(3);
	const answer = reading ? { decision: { rule_read: ["understanding.md"] } } : {
		original_query: "这条呢？", rewritten_query: "这条视频呢？", need_clarification: false, clarification_question: null,
	};
	writeFileSync(process.argv[process.argv.indexOf("--output-last-message") + 1], JSON.stringify(answer));
	send({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 10 } });
	process.exit(0);
}
const text = JSON.stringify({ rows: [] });
if (state === "trace") {
	send({ type: "item.completed", item: { id: "r", type: "reasoning", text: "简要说明" } });
	send({ type: "item.updated", item: { id: "o", type: "agent_message", text: "正在输出" } });
	send({ type: "error", message: "raw provider diagnostics" });
	while (!existsSync(ack)) await delay(20);
}
send({ type: "item.completed", item: { id: "o", type: "agent_message", text } });
if (state !== "trace") send({ type: state });
else writeFileSync(process.argv[process.argv.indexOf("--output-last-message") + 1], text);
`);
		await run(fixture);
	} finally {
		cli.mockRestore();
		await rm(dir, { recursive: true, force: true });
	}
}

test("Codex CLI receives the accepted model and explicit effort only when requested", () =>
	withCodexFixture(async fixture => {
		fixture.state = "turn.completed";
		const route = { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false } as const;
		const events: ModelLogEvent[] = [];
		const request = { prompt: "测试", signal: AbortSignal.timeout(4000), outputSchema: schema,
			trace: (event: ModelLogEvent) => { events.push(event); } };
		await runModel({ ...request, route: { ...route, chatModel: "gpt-6.3-astra", reasoningEffort: "high" } });
		const first = fixture.args!;
		expect(first[first.indexOf("--model") + 1]).toBe("gpt-6.3-astra");
		expect(first[first.indexOf('model_reasoning_effort="high"') - 1]).toBe("-c");
		expect(events.every(event => event.model === "gpt-6.3-astra")).toBe(true);
		expect(JSON.parse(events[0].text).reasoningEffort).toBe("high");
		await runModel({ ...request, route: { ...route, reasoningEffort: "default" } });
		const second = fixture.args!;
		expect(second[second.indexOf("--model") + 1]).toBe("gpt-5.6-sol");
		expect(second.some(arg => arg.startsWith("model_reasoning_effort="))).toBe(false);
	}));

test("Codex separates N0 resource selection and the final rewrite, recording both calls", () =>
	withCodexFixture(async fixture => {
		fixture.state = "rewrite";
		const prompts: string[] = [];
		const tokens: number[] = [];
		const signal = AbortSignal.timeout(4000);
		const raw = await runRequestSkill("query-rewrite", skillRegistry(), signal, options => runModel({
			...options, signal, prompt: JSON.stringify({ query: "这条呢？" }),
			route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false },
			trace: event => { if (event.phase === "input") prompts.push(JSON.parse(event.text).prompt); },
			onTokens: counts => tokens.push(counts.input + counts.output),
		}));
		expect(parseQueryRewrite(raw, "这条呢？").rewritten_query).toBe("这条视频呢？");
		expect(prompts).toHaveLength(2);
		expect(prompts[0]).not.toContain("【understanding.md】");
		expect(prompts[1]).toContain("【understanding.md】");
		expect(tokens).toEqual([110, 110]);
	}));

test("chat requests select only matching N0 actions and abort before a second dispatch", async () => {
	configure("chat");
	process.env.OPENCUT_AD_SCRIPT_MODEL = "deepseek-chat";
	const query = "找一条全景";
	const prompt = JSON.stringify({ original_query: query, rewritten_query: query, business_context: {} });
	const plan = { status: "recognized", tasks: [{ query_task_id: "q1", intent: "asset_query", user_request: query,
		rewritten_request: query, execution_constraints: [], continuation: null }],
		execution_order: ["q1"], relations: [], response_constraints: [], clarification_question: null };
	const savedFetch = globalThis.fetch;
	try {
		for (const cancel of [false, true]) {
			const controller = new AbortController();
			const { signal } = controller;
			const calls: string[] = [];
			stubFetch(async (_, init) => {
				const body = requestBody.parse(JSON.parse(String(init?.body)));
				const system = String(body.messages[0].content);
				calls.push(system);
				if (cancel) controller.abort(new Error("停止理解"));
				return reply(JSON.stringify(calls.length === 1 ? { rule_read: ["intent-actions.md#asset_query"] } : plan));
			});
			const result = runRequestSkill("intent-recognition", skillRegistry(), signal,
				options => runModel({ ...options, signal, prompt }));
			if (cancel) {
				await expect(result).rejects.toThrow("停止理解");
				expect(calls).toHaveLength(1);
				continue;
			}
			expect(parseIntentPlan(await result, query).tasks[0].intent).toBe("asset_query");
			expect(calls).toHaveLength(2);
			expect(calls[0]).toContain('"required":["rule_read"]');
			expect(calls[1]).toContain("【intent-actions.md#asset_query】");
			expect(calls[1]).not.toContain("【intent-actions.md#asset_delete】");
			expect(calls[1]).toContain('"required":["status","tasks","execution_order"');
		}
	} finally {
		globalThis.fetch = savedFetch;
	}
});

test("Codex logs provider summary and incomplete output before the structured result completes", () =>
	withCodexFixture(async ({ ack }) => {
		const observed: ModelLogEvent[] = [];
		const started = Promise.withResolvers<void>();
		const signal = AbortSignal.timeout(2_000);
		const result = runModel({
			route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false },
			prompt: "当前输入", systemPrompt: "当前规则", signal, outputSchema: schema,
			trace(event) {
				observed.push(event);
				if (event.partial) started.resolve();
			},
		});
		await Promise.race([started.promise, result]);
		expect(observed.map(({ phase }) => phase)).toEqual(["input", "reasoning", "output"]);
		expect(observed[2].partial).toBe(true);
		expect(JSON.parse(observed[0].text).prompt).toBe("当前规则\n\n当前输入");
		await writeFile(ack, "ready");
		expect(await result).toEqual({ rows: [] });
		expect(observed.map(({ text }) => text).slice(1)).toEqual(["简要说明", "正在输出", '{"rows":[]}']);
		expect(new Set(observed.map(({ callId }) => callId)).size).toBe(1);
	}));

test("Codex recovers a missing output file only after a completed streamed turn", () =>
	withCodexFixture(async fixture => {
		const request = {
			route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false } as const,
			signal: AbortSignal.timeout(4000), prompt: "fixture", outputSchema: schema, onTokens: () => {},
		};
		for (const state of ["turn.completed", "turn.failed", "turn.started"]) {
			fixture.state = state;
			const result = runModel(request);
			if (state === "turn.completed") expect(await result).toEqual({rows: []});
			else if (state === "turn.failed") await expect(result).rejects.toThrow("未完成本轮请求");
			else await expect(result).rejects.toMatchObject({ code: "ENOENT" });
		}
	}));
