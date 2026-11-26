// Fixed Query rewrite and intent, with real projects, project references, and chat persistence.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
page.on("pageerror", (error) => console.error(error));
const first = "先在@甲样片制作一条广告";
const second = "查询@乙样片的当前场景";
const grouped = first + "；然后" + second;
const rewrittenFirst = "在甲样片项目制作一条视频广告";
const rewrittenSecond = "查询乙样片项目的当前场景";
const rewritten = "先" + rewrittenFirst + "，然后" + rewrittenSecond + "。";
const createFirst = "新建「丙样片」成功后";
const createSecond = "在里面剪一条广告";
const dependent = createFirst + "，" + createSecond;
const rewrittenCreate = "新建「丙样片」";
const rewrittenProduce = "在新建的丙样片项目里剪一条广告";
const rewrittenDependent = rewrittenCreate + "。成功后，" + rewrittenProduce + "。";
const copyReply = "文案：这把厨房剪刀能处理食材。";
const rewrites = new Map([
	["新建「甲样片」", "新建「甲样片」"],
	["新建「乙样片」", "新建「乙样片」"],
	[grouped, rewritten],
	[dependent, rewrittenDependent],
	[copyReply, copyReply],
]);
const settings = { provider: "codex", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: null };
const rewriteRequests = [];
const intentRequests = [];
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await page.route("**/api/ai-settings", (route) => route.fulfill({ json:
	route.request().method() === "POST" && route.request().postDataJSON().action === "operation" ? { token: "fixture" } : settings,
}));
await page.route("**/api/ad-runtime/pi", (route) => {
	assert.equal(route.request().method(), "GET");
	return route.fulfill({ json: { enabled: false } });
});
await page.route("**/api/ad-runtime/semantic", (route) => {
	assert.equal(route.request().method(), "GET", "A lacks an adopted copy and must never start preparing it.");
	return route.fulfill({ json: { newTasksEnabled: true } });
});
await page.route("**/api/ad-runtime/query-rewrite", (route) => {
	const request = route.request();
	assert.equal(request.method(), "POST");
	const input = request.postDataJSON();
	assert.ok(rewrites.has(input.query), input.query);
	rewriteRequests.push(input);
	return route.fulfill({ json: {
		original_query: input.query,
		rewritten_query: rewrites.get(input.query),
		need_clarification: false,
		clarification_question: null,
	} });
});
await page.route("**/api/ad-runtime/intent", (route) => {
	const request = route.request();
	assert.equal(request.method(), "POST");
	const input = request.postDataJSON();
	assert.ok([grouped, dependent].includes(input.original_query), input.original_query);
	const pendingRewrite = rewriteRequests.at(-1);
	assert.deepEqual(input, {
		original_query: pendingRewrite.query,
		rewritten_query: rewrites.get(pendingRewrite.query),
		business_context: pendingRewrite.business_context,
	});
	intentRequests.push(input);
	const createsNewProject = input.original_query === dependent;
	return route.fulfill({ json: {
		status: "recognized",
		// Deliberately list B first. Ordered controls dispatch without requiring A to succeed.
		tasks: createsNewProject ? [
			{ query_task_id: "q1", intent: "project_create", user_request: createFirst, rewritten_request: rewrittenCreate },
			{ query_task_id: "q2", intent: "script_generate", user_request: createSecond, rewritten_request: rewrittenProduce },
		] : [
			{ query_task_id: "q2", intent: "fallback", user_request: second, rewritten_request: rewrittenSecond },
			{ query_task_id: "q1", intent: "script_generate", user_request: first, rewritten_request: rewrittenFirst },
		],
		execution_order: ["q1", "q2"],
		relations: createsNewProject
			? [{ type: "depends_on", from: "q1", to: "q2", condition: "q1 创建成功", use_result: "projectId" }]
			: [{ type: "ordered", from: "q1", to: "q2" }],
		response_constraints: [],
		clarification_question: null,
	} });
});
await page.route("**/api/ad-library/**", (route) => {
	const name = new URL(route.request().url()).pathname.split("/").at(-1);
	return route.fulfill({ json: name === "catalog" ? { products: [], clips: [] } : name === "listProducts" ? [] : { assets: [] } });
});
const field = page.getByLabel("给剪辑 Agent 发消息");
async function create(name) {
	const before = page.url();
	await field.waitFor({ state: "visible", timeout: 90_000 });
	await field.fill(`新建「${name}」`, { timeout: 90_000 });
	await field.press("Enter");
	await page.waitForURL((url) => url.href !== before && url.pathname.startsWith("/editor/"));
	await page.getByText(`已创建项目「${name}」。`).waitFor();
	return new URL(page.url()).pathname.split("/").at(-1);
}
async function insertProject(name, prefix) {
	await page.getByRole("button", { name: "引用项目内容", exact: true }).click();
	await page.getByRole("button", { name: "项目 · " + name, exact: true }).click();
	await page.waitForFunction((value) => {
		const input = document.activeElement;
		return input instanceof HTMLTextAreaElement && input.value === value && input.selectionStart === value.length;
	}, prefix + "@" + name);
}
async function checkReplies() {
	const row = page.locator('[data-role="assistant"]');
	const source = /项目「乙样片」当前场景为「.+」/;
	await row.filter({ hasText: source }).last().waitFor();
	const replies = await row.allInnerTexts();
	const waiting = replies.findIndex((text) => text.includes("请提供准备采用的原文"));
	const checked = replies.findIndex((text) => source.test(text));
	assert.ok(waiting >= 0 && checked > waiting, JSON.stringify(replies));
	return { waiting, checked };
}
function savedTasks(query) {
	return page.evaluate(async (query) => {
		const chats = await new Promise((resolve, reject) => {
			const open = indexedDB.open("opencut-ad-conversations");
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const request = db.transaction("chats").objectStore("chats").getAll();
				request.onerror = () => { db.close(); reject(request.error); };
				request.onsuccess = () => { db.close(); resolve(request.result); };
			};
		});
		for (const chat of chats) {
			const parent = chat.messages.find(({ role, text }) => role === "user" && text === query);
			if (!parent) continue;
			return chat.messages.filter(({ queryTask }) => queryTask?.parentId === parent.id)
				.map(({ projectId, queryTask: { task, receipt } }) => ({
					query_task_id: task.query_task_id, user_request: task.user_request, rewritten_request: task.rewritten_request,
					projectId, state: receipt?.state,
					...(receipt?.result?.projectId && { resultProjectId: receipt.result.projectId }),
				}));
		}
		return [];
	}, query);
}
try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const a = await create("甲样片");
	const b = await create("乙样片");
	assert.notEqual(a, b);
	await field.fill("先在");
	await insertProject("甲样片", "先在");
	await page.keyboard.insertText("制作一条广告；然后查询");
	await insertProject("乙样片", first + "；然后查询");
	await page.keyboard.insertText("的当前场景");
	assert.equal(await field.inputValue(), grouped);
	await field.press("Enter");
	const results = await checkReplies();
	const saved = await savedTasks(grouped);
	assert.deepEqual(saved, [
		{ query_task_id: "q1", user_request: first, rewritten_request: rewrittenFirst, projectId: a, state: "waiting" },
		{ query_task_id: "q2", user_request: second, rewritten_request: rewrittenSecond, projectId: b, state: "succeeded" },
	]);
	assert.deepEqual(rewriteRequests.map(({ query }) => query), ["新建「甲样片」", "新建「乙样片」", grouped]);
	assert.deepEqual(rewriteRequests.at(-1).business_context.project_references, [
		{ projectId: a, projectName: "甲样片", start: grouped.indexOf("@甲样片"), end: grouped.indexOf("@甲样片") + "@甲样片".length },
		{ projectId: b, projectName: "乙样片", start: grouped.indexOf("@乙样片"), end: grouped.indexOf("@乙样片") + "@乙样片".length },
	]);
	assert.equal(intentRequests.length, 1);
	assert.equal(await page.getByRole("button", { name: "查看视频 V1" }).count(), 0);
	await page.reload({ waitUntil: "domcontentloaded" });
	assert.deepEqual(await checkReplies(), results);
	assert.deepEqual(await savedTasks(grouped), saved);
	assert.equal(rewriteRequests.length, 3);
	assert.equal(intentRequests.length, 1);
	const projectOnReload = new URL(page.url()).pathname;
	await field.fill(dependent);
	await field.press("Enter");
	await page.waitForURL((url) => url.pathname !== projectOnReload && url.pathname.startsWith("/editor/"));
	await page.getByText("已创建项目「丙样片」。").waitFor();
	const c = new URL(page.url()).pathname.split("/").at(-1);
	assert.ok(c && ![a, b].includes(c));
	assert.deepEqual(await savedTasks(dependent), [
		{ query_task_id: "q1", user_request: createFirst, rewritten_request: rewrittenCreate, projectId: c, state: "succeeded", resultProjectId: c },
		{ query_task_id: "q2", user_request: createSecond, rewritten_request: rewrittenProduce, projectId: c, state: "waiting" },
	]);
	const aTask = page.locator(`[data-project-id="${a}"][data-query-task="q1"]`);
	const aRun = await aTask.getAttribute("data-run-id");
	await aTask.getByRole("button", { name: "继续补充这项任务" }).click();
	await field.fill(copyReply);
	await field.press("Enter");
	await aTask.filter({ hasNotText: "请提供准备采用的原文" }).waitFor();
	assert.equal(await aTask.getAttribute("data-run-id"), aRun);
	assert.equal(rewriteRequests.at(-1).business_context.pending_question.field, "copy");
	assert.deepEqual((await savedTasks(grouped))[1], saved[1]);
	assert.deepEqual(rewriteRequests.map(({ query }) => query), [...rewrites.keys()]);
	assert.deepEqual(intentRequests.map(({ original_query }) => original_query), [grouped, dependent]);
	assert.equal(await page.getByRole("button", { name: "查看视频 V1" }).count(), 0);
	console.log(JSON.stringify({ a, b, c, ...results, rewritten: rewriteRequests.length, recognized: intentRequests.length, projectOnReload }));
} catch (error) {
	console.error(await page.locator("body").innerText().catch(() => ""));
	throw error;
} finally {
	await browser.close();
}
