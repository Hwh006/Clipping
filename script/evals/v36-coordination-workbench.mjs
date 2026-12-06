import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});

const record = "以后这个项目都不用近景。";
const query = "请读回当前项目的长期要求。";
const edit = "把这条片里不合适的镜头调整一下。";
const settings = { provider: "deepseek", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: "saved" };
await page.route("**/api/ai-settings", route => route.fulfill({ json:
	route.request().method() === "POST" && route.request().postDataJSON().action === "operation"
		? { token: "fixture" } : settings,
}));
const received = new Map();
const calls = new Map();
const turns = [];
let memory;
await page.route("**/api/ad-runtime/pi", async route => {
	const req = route.request();
	if (req.method() === "GET") return route.fulfill({ json: { enabled: true, projectEnabled: true } });
	const input = req.postDataJSON();
	if (req.method() === "PUT") {
		const alias = calls.get(input.requestId);
		received.set(alias, input);
		if (alias === "remember") memory = input.value;
		return route.fulfill({ status: 204 });
	}
	turns.push(input);
	const token = randomUUID();
	const step = (name, alias, args = {}) => {
		const requestId = randomUUID();
		calls.set(requestId, alias);
		return { type: "tool", token, requestId, context: input.context, name, args, stage: "project", callId: randomUUID() };
	};
	const frames = [];
	let reply = "主 Agent 已查读。";
	if (input.message === record) {
		frames.push(step("project_memory_list", "read-before-save"),
			step("project_memory_change", "remember", { action: "add", quote: record, content: "不使用近景", scope: "项目后续任务" }));
	} else if (input.message === query) {
		frames.push(step("project_memory_list", "read-after-reload"));
	} else if (input.actor === "editor") {
		frames.push(step("project_memory_list", "worker-read"), step("project_memory_list", "other-project", { projectId: "unrelated" }),
			step("project_clarify", "worker-question", { question: "需要核对要调整的镜头。", forAction: "edit" }));
		reply = "需要核对要调整的镜头。";
	} else if (input.message === edit) {
		frames.push(step("task_handoff", "edit-handoff", { action: "edit_video", stepId: "fix-shot", request: edit,
			memoryRefs: [{ id: memory.id, revision: memory.revision }] }));
		reply = "我会安排剪辑 Agent 调整当前项目。";
	}
	frames.push({ type: "done", reason: "complete", text: reply, calls: frames.length });
	return route.fulfill({ status: 200, contentType: "application/x-ndjson",
		body: frames.map(frame => JSON.stringify(frame)).join("\n") + "\n" });
});

try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const field = page.getByLabel("给剪辑 Agent 发消息");
	const submit = async (text, result) => {
		await field.fill(text);
		await field.press("Enter");
		await page.getByText(result, { exact: true }).last().waitFor({ timeout: 30_000 });
	};
	await submit(record, "主 Agent 已查读。");
	assert.equal(received.get("remember").status, "completed");
	assert.equal(memory.source.originalText, record);
	await page.reload({ waitUntil: "domcontentloaded" });
	await field.fill(query);
	await page.getByRole("button", { name: "发送消息" }).click();
	await page.waitForFunction(() => document.querySelectorAll('[data-role="assistant"][data-state="done"]').length >= 2);
	assert.equal(received.get("read-after-reload").value.memories[0].id, memory.id);
	await submit(edit, "需要核对要调整的镜头。");
	const main = turns.find(turn => turn.message === edit && !turn.actor);
	const worker = turns.find(turn => turn.actor === "editor");
	assert.ok(main && worker);
	assert.notEqual(main.context.runId, worker.context.runId);
	assert.equal(main.context.projectId, worker.context.projectId);
	assert.equal(received.get("edit-handoff").value.state, "accepted");
	assert.equal(received.get("worker-read").value.memories[0].id, memory.id);
	assert.equal(received.get("other-project").status, "unresolved");
	assert.equal(received.get("worker-question").status, "waiting");
	assert.ok(JSON.parse(worker.turn.scope).projectMemory.some(requirement => requirement.id === memory.id));
	console.log("V3.6 fixed Pi responses: durable project memory, a separate edit session, scoped reads, and a persisted worker question.");
} finally {
	await browser.close();
}
