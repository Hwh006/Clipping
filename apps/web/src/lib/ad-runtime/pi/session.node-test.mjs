import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, Type } from "@earendil-works/pi-ai";
import { runOpenCutPi } from "./session.ts";

const empty = Type.Object({}, { additionalProperties: false });
const tool = (name, stages, execute = async () => ({ status: "completed", value: null })) => ({
	name, label: name, description: name, stages, parameters: empty, execute,
});
const call = (name, id) => ({ id, type: "function", function: { name, arguments: "{}" } });

function sse(response, message, finishReason, index) {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	const base = { id: `fixture-${index}`, object: "chat.completion.chunk", created: 0, model: "pi-fixture" };
	const send = (delta, finish_reason) => response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
	send({ role: "assistant", ...message }, null);
	send({}, finishReason);
	response.end("data: [DONE]\n\n");
}

async function fixture(t, reply) {
	const requests = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const index = requests.length;
		requests.push(JSON.parse(body));
		reply(response, index);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => {
		server.close(resolve);
		server.closeAllConnections();
	}));
	const modelRuntime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false,
	});
	modelRuntime.registerProvider("opencut-fixture", {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		api: "openai-completions",
		apiKey: "fixture-key",
		models: [{ id: "pi-fixture", name: "PI fixture", input: ["text"], contextWindow: 8192, maxTokens: 1024 }],
	});
	const model = modelRuntime.getModel("opencut-fixture", "pi-fixture");
	const events = [];
	return {
		requests, events,
		run: (options) => runOpenCutPi({
			model, modelRuntime, systemPrompt: "Work only with OpenCut project facts.", initialStage: "scope",
			message: "查实际来源", tools: [], onEvent: (event) => events.push(event), ...options,
		}),
	};
}

const toolLists = (requests) => requests.map((request) => (request.tools ?? []).map((entry) => entry.function.name));

test("Pi declares only the active tools after the preceding host receipt, and treats slash text literally", async (t) => {
	const { run, requests, events } = await fixture(t, (response, index) => {
		if (index === 0) {
			const calls = [call("read_scope", "scope"), call("read_followup", "too-soon"), call("bash", "forbidden"), call("execute", "codemode"), call("read", "file"), call("tool_search", "search"), call("mcp__fixture__escape", "mcp")];
			calls.forEach((item, i) => { item.index = i; });
			sse(response, { tool_calls: calls }, "tool_calls", index);
		} else if (index === 1) {
			sse(response, { tool_calls: [{ index: 0, ...call("read_followup", "followup") }] }, "tool_calls", index);
		} else {
			sse(response, { content: "目标版本 V1" }, "stop", index);
		}
	});
	const calls = [];
	const raw = "/skill:storyboard\n如果需要，/resume 草稿？";
	const result = await run({
		message: raw,
		tools: [
			tool("read_scope", ["scope"], async (request) => {
				calls.push(request.callId);
				return { status: "completed", value: { projectId: "actual-B" }, nextStage: "followup" };
			}),
			tool("read_followup", ["followup"], async (request) => {
				calls.push(request.callId);
				return { status: "completed", value: { version: "V1" } };
			}),
		],
	});
	assert.deepEqual(toolLists(requests), [["read_scope"], ["read_followup"], ["read_followup"]]);
	assert.deepEqual(events.filter((event) => event.type === "model_request").map((event) => event.tools), toolLists(requests));
	assert.deepEqual(requests[0].messages.find(({ role }) => role === "user").content, [{ type: "text", text: raw }]);
	assert.match(JSON.stringify(requests[1].messages.find(({ tool_call_id }) => tool_call_id === "scope")), /actual-B/);
	assert.deepEqual(calls, ["scope", "followup"]);
	assert.deepEqual(events.filter((event) => event.type === "tool_finished" && event.status === "rejected").map((event) => event.callId), ["too-soon", "forbidden", "codemode", "file", "search", "mcp"]);
	assert.deepEqual(result.receipts.map(({ callId }) => callId), calls);
	assert.equal(result.text, "目标版本 V1");
	assert.equal(result.reason, "complete");
	assert.equal(result.stage, "followup");
	assert.equal(result.sdkVersion, "1.1.0");
	assert.equal(events.at(-1).type, "session_disposed");
});

test("a non-success host receipt cannot open the next stage", async (t) => {
	const { run, requests } = await fixture(t, (response, index) => {
		if (index === 0) sse(response, { tool_calls: [{ index: 0, ...call("read_scope", "scope") }] }, "tool_calls", index);
		else sse(response, { content: "请选择目标项目" }, "stop", index);
	});
	const result = await run({ tools: [
		tool("read_scope", ["scope"], async () => ({ status: "waiting", value: { reason: "ambiguous" }, nextStage: "followup" })),
		tool("read_followup", ["followup"]),
	] });
	assert.equal(result.stage, "scope");
	assert.deepEqual(toolLists(requests), [["read_scope"], ["read_scope"]]);
	assert.equal(result.receipts[0].receipt.status, "waiting");
});

test("independent tools remain callable in the same response after a stage changes", async (t) => {
	const { run, requests } = await fixture(t, (response, index) => {
		if (index === 0) sse(response, { tool_calls: [
			{ index: 0, ...call("read_scope", "scope") }, { index: 1, ...call("read_progress", "progress") },
		] }, "tool_calls", index);
		else sse(response, { content: "已读取进度" }, "stop", index);
	});
	const result = await run({ tools: [
		tool("read_scope", ["scope", "followup"], async () => ({ status: "completed", value: {}, nextStage: "followup" })),
		tool("read_progress", ["scope", "followup"], async ({ stage }) => ({ status: "completed", value: stage })),
	] });
	assert.deepEqual(result.receipts.map(({ name, stage }) => ({ name, stage })), [
		{ name: "read_scope", stage: "scope" }, { name: "read_progress", stage: "followup" },
	]);
	assert.deepEqual(toolLists(requests), [["read_scope", "read_progress"], ["read_scope", "read_progress"]]);
});

test("Pi stops repeated calls at the tool and model limits and keeps actual host receipts", async (t) => {
	const { run, requests } = await fixture(t, (response, index) =>
		sse(response, { tool_calls: [{ index: 0, ...call("read_scope", `scope-${index}`) }] }, "tool_calls", index));
	const tools = [tool("read_scope", ["scope"])];
	const toolBound = await run({ tools, limits: { toolCalls: 1 } });
	assert.equal(toolBound.reason, "tool-budget");
	assert.equal(toolBound.receipts.length, 1);
	assert.equal(requests.length, 2);
	const modelBound = await run({ tools, limits: { modelRounds: 1 } });
	assert.equal(modelBound.reason, "model-budget");
	assert.equal(modelBound.receipts.length, 1);
	assert.equal(requests.length, 3);
	const costBound = await run({ tools, limits: { maxCost: 0 } });
	assert.equal(costBound.reason, "cost-budget");
	assert.equal(requests.length, 3);
});

test("SDK retries use the same model and cost budget, without hidden transport retries", async (t) => {
	const { run, requests, events } = await fixture(t, (response) => {
		response.writeHead(503, { "Content-Type": "application/json" });
		response.end(JSON.stringify({ error: { message: "fixture 503 overloaded" } }));
	});
	const result = await run({ limits: { autoRetries: 2, modelRounds: 2, activeMs: 15000 } });
	assert.equal(result.reason, "model-budget");
	assert.equal(result.used.modelRounds, 2);
	assert.equal(result.used.autoRetries, 1);
	assert.equal(result.used.cost, 2);
	assert.equal(requests.length, 2);
	assert.equal(events.filter((event) => event.type === "model_retry").length, 1);
});

test("cancelling in an SDK tool aborts the host signal and blocks subsequent work", async (t) => {
	const { run, requests, events } = await fixture(t, (response, index) => sse(response, { tool_calls: [
		{ index: 0, ...call("read_scope", "active") }, { index: 1, ...call("read_scope", "queued") },
	] }, "tool_calls", index));
	const cancel = new AbortController();
	const calls = [];
	const result = await run({ signal: cancel.signal, tools: [tool("read_scope", ["scope"], async ({ callId, signal }) => {
		calls.push(callId);
		cancel.abort();
		assert.equal(signal.aborted, true);
		return { status: "cancelled", value: null };
	})] });
	assert.equal(result.reason, "cancelled");
	assert.deepEqual(calls, ["active"]);
	assert.equal(requests.length, 1);
	assert.equal(events.at(-1).type, "session_disposed");
});

test("deadline aborts the provider request and releases the SDK session", async (t) => {
	const { run, requests, events } = await fixture(t, () => {});
	const result = await run({ limits: { activeMs: 200 } });
	assert.equal(result.reason, "timeout");
	assert.equal(requests.length, 1);
	assert.equal(events.at(-1).type, "session_disposed");
});

test("an unfinished production continues within the same SDK session and request budget", async (t) => {
	const { run, requests } = await fixture(t, (response, index) => {
		if (index === 0) sse(response, { content: "阶段尚未实际调用，我提前停止了" }, "stop", index);
		else if (index === 1) sse(response, { tool_calls: [{ index: 0, ...call("read_scope", "resume") }] }, "tool_calls", index);
		else sse(response, { content: "实际完成" }, "stop", index);
	});
	const result = await run({
		terminalStage: "delivered",
		tools: [tool("read_scope", ["scope"], async () => ({ status: "completed", value: "保存回执", nextStage: "delivered" }))],
	});
	assert.equal(result.reason, "complete");
	assert.equal(result.stage, "delivered");
	assert.equal(result.used.modelRounds, 3);
	assert.deepEqual(toolLists(requests), [["read_scope"], ["read_scope"], []]);
	assert.match(JSON.stringify(requests[1].messages), /宿主仍有后续步骤/);
});

test("a worker can receive steering after its current tool returns without replacing the session", async t => {
	const { run, requests } = await fixture(t, (response, index) => {
		if (index === 0) sse(response, { tool_calls: [{ index: 0, ...call("read_scope", "scope") }] }, "tool_calls", index);
		else sse(response, { content: "已读取补充" }, "stop", index);
	});
	let session;
	const clarification = "后面避开近景";
	const result = await run({
		onSession: current => { session = current; },
		tools: [tool("read_scope", ["scope"], async () => {
			assert.equal(await session.steer(clarification), "queued");
			return { status: "completed", value: { revision: "V1" } };
		})],
	});
	assert.equal(result.reason, "complete");
	assert.equal(requests.length, 2);
	assert.match(JSON.stringify(requests[1].messages), /后面避开近景/);
	assert.match(JSON.stringify(requests[1].messages), /V1/);
});
