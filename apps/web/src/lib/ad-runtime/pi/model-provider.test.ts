import { expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { Type } from "@earendil-works/pi-ai";
import { createDeepSeekPiModel, resolvePiModel } from "./model-provider";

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
	expect(requests.map((item) => item.tools.map((tool: { function: { name: string } }) => tool.function.name))).toEqual([["probe_frame"], []]);
	expect(requests[1].messages).toContainEqual({ role: "tool", tool_call_id: "call_frame", content: "probe-nonce" });
	expect(requests[1].messages).toContainEqual({
		role: "user", content: [
			{ type: "text", text: "Attached image(s) from tool result:" },
			{ type: "image_url", image_url: { url: "data:image/png;base64,dGVzdA==" } },
		],
	});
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

test("Codex and unconfigured DeepSeek explicitly select the existing executor", async () => {
	const route = { revision: "fixture", mediaModel: "fixture", legacyMedia: false };
	for (const provider of ["codex", "deepseek"] as const) {
		expect(await resolvePiModel({ ...route, provider })).toMatchObject({
			status: "unavailable", provider, fallback: "semantic", reason: expect.any(String),
		});
	}
	await expect(createDeepSeekPiModel({ modelId: "deepseek-v4-pro", key: "fixture-key" })).rejects.toThrow("图像通道");
});
