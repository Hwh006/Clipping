import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";

const origin = process.argv[2] || "http://127.0.0.1:3101";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const request = "把这条片里不合适的镜头调整一下。";
const reply = "需要核对要调整的镜头。";
const turns = [];
const held = Promise.withResolvers();

// Fixed model responses. The host still owns the handoff, scoped tool calls,
// persisted worker question, coordinator review and cancellation.
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await page.route("**/api/ai-settings", route => route.fulfill({ json: route.request().method() === "POST"
	? { token: "fixture" } : { revision: "fixture", provider: "deepseek", chatModel: "fixture", mediaModel: "fixture" } }));
await page.route("**/api/ad-runtime/pi", async route => {
	const req = route.request();
	if (req.method() === "GET") return route.fulfill({ json: { enabled: true, projectEnabled: true } });
	if (req.method() === "PUT") return route.fulfill({ status: 204 });
	const body = req.postDataJSON();
	turns.push(body);
	const report = JSON.parse(body.turn?.scope || "{}").workerReport;
	const worker = body.actor === "editor";
	const frames = [];
	if (body.message === "请等待暂停") {
		await held.promise;
		return route.abort();
	}
	if (!report) frames.push({ type: "tool", stage: "project", token: randomUUID(), requestId: randomUUID(),
		callId: randomUUID(), context: body.context, name: worker ? "project_clarify" : "task_handoff",
		args: worker ? { question: reply, forAction: "edit" } : { action: "edit_video", stepId: "fix-shot", request } });
	frames.push({ type: "done", reason: "complete", text: worker ? reply : "已登记。", calls: frames.length });
	return route.fulfill({ contentType: "application/x-ndjson", body: frames.map(f => JSON.stringify(f) + "\n").join("") });
});

try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目", exact: true }).click();
	await page.waitForURL("**/editor/**");
	await verifyPairedTurn({ page, projectId: new URL(page.url()).pathname.split("/").at(-1), request, reply });
} finally {
	held.resolve();
	await browser.close();
}

async function verifyPairedTurn({ page, projectId, request, reply }) {
	const client = new Client({ name: "opencut-pairing", version: "1" });
	const transport = new StdioClientTransport({ command: process.execPath,
		args: [fileURLToPath(new URL("server.mjs", import.meta.url)), "--origin", new URL(page.url()).origin] });
	const call = async (name, args = {}) => {
		const result = await client.callTool({ name, arguments: args });
		if (result.isError) throw new Error(result.content[0].text);
		return result.structuredContent;
	};
	try {
		await client.connect(transport);
		const info = await call("connection_info");
		assert.equal(info.connected, false);
		page.once("dialog", dialog => dialog.accept(info.pairingCode));
		await page.getByRole("button", { name: "连接 MCP", exact: true }).click();
		const disconnect = page.getByRole("button", { name: "断开 MCP 连接" });
		await disconnect.waitFor();
		const { chatId, revision } = await call("project_get_context", { projectId });
		const scope = { projectId, chatId, requestId: randomUUID() };
		const command = { ...scope, request, expectedRevision: revision };
		const field = page.getByLabel("给剪辑 Agent 发消息");
		await field.fill("尚未发送的本地草稿");
		await assert.rejects(call("agent_request", { ...command, expectedRevision: "stale" }), /时间线已变化/);
		assert.equal((await call("agent_request", command)).state, "accepted");
		assert.equal((await call("agent_request", command)).reused, true);
		await assert.rejects(call("agent_request", { ...command, request: "其他内容" }), /另一条消息/);
		let status = await call("task_status", scope);
		for (let i = 0; i < 80 && status.state === "running"; i++) {
			await delay(75);
			status = await call("task_status", scope);
		}
		assert.equal(status.state, "waiting", JSON.stringify(status));
		assert.ok(status.steps.some(step => step.text.includes(reply)), JSON.stringify(status));
		assert.equal(status.steps.filter(step => step.stepId).length, 1);
		assert.ok(status.steps.some(step => step.tools?.some(t => t.name === "task_handoff")));
		assert.equal(await field.inputValue(), "尚未发送的本地草稿");
		const coordinator = turns.find(t => t.message === request && !t.actor);
		const worker = turns.find(t => t.actor === "editor");
		assert.equal(worker.context.projectId, projectId);
		assert.notEqual(worker.context.runId, coordinator.context.runId);
		for (let i = 0; i < 80; i++) {
			if (turns.some(t => JSON.parse(t.turn?.scope || "{}").workerReport) &&
				!(await call("project_get_context", { projectId })).busy) break;
			await delay(50);
		}
		await page.getByRole("button", { name: "发送消息", exact: true }).waitFor();
		assert.ok(turns.some(t => !t.actor && JSON.parse(t.turn?.scope || "{}").workerReport?.state === "waiting"));
		const pending = { ...scope, requestId: randomUUID() };
		const started = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/ad-runtime/pi") &&
			req.postDataJSON().message === "请等待暂停");
		await call("agent_request", { ...pending, request: "请等待暂停" });
		await started;
		assert.equal((await call("worker_control", { projectId, chatId, action: "pause_all" })).state, "pause_requested");
		for (let i = 0; i < 80 && (await call("task_status", pending)).state === "running"; i++) await delay(50);
		assert.equal((await call("task_status", pending)).state, "stopped");
		held.resolve();
		await disconnect.click();
		await page.getByRole("button", { name: "连接 MCP", exact: true }).waitFor();
		console.log("OpenCut MCP: pairing, draft, revision, replay, edit handoff, coordinator review and pause OK");
	} finally {
		await client.close();
	}
}
