import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const generate = "写一段关于露营火堆的旁白，只写文案。";
const adjust = "把文案里的「月光也悄悄落下来」改成「夜风慢慢停了」。";
const original = "火苗在木柴间跳动。\n\n  月光也悄悄落下来。  ";
const adjusted = original.replace("月光也悄悄落下来", "夜风慢慢停了");
const projectName = "文案入口试剪";
const renamed = "文案入口改名";
const create = `新建一个叫「${projectName}」的项目。`;
const query = "列一下已有项目。";
const rename = `把项目「${projectName}」重命名为「${renamed}」。`;
const remove = `删除项目「${renamed}」。`;
const produce = `请在项目「${renamed}」使用文案 V1 制作视频。`;
const product = { id: "fixture-lantern", name: "露营灯", skus: [{ id: "fixture-basic", name: "基础款" }] };
const projectReply = {
	generate: "已交回会话旁白初稿。", adjust: "已交回调整后的旁白。", create: "已读回项目创建结果。",
	query: "当前只有文案入口试剪。", rename: "已读回项目新名称。", produce: "已按文案 V1 受理制作。",
	remove: "等待核对项目删除范围。",
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage();
	const problems = [];
	const receipts = new Map();
	const tools = new Map();
	const turns = [];
	const semanticCalls = [];
	const ok = (route, json) => route.fulfill({ json });
	const serve = (url, handle) => page.route(url, async route => {
		try { await handle(route); }
		catch (error) { problems.push(error); await route.abort().catch(() => {}); console.error(error); }
	});
	await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
	await page.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	await page.route("**/api/ad-runtime/**", route => route.abort());
	await page.route("**/api/ad-library/**", route => route.abort());
	await serve("**/api/ad-library/catalog?**", route => ok(route, {
		products: new URL(route.request().url()).searchParams.get("projectId") ? [product] : [], clips: [],
	}));
	await serve("**/api/ai-settings", route => ok(route, route.request().method() === "POST" ? { token: "fixture" } :
		{ provider: "codex", revision: "fixture", chatModel: "fixture", mediaModel: "fixture" }));
	await serve("**/api/ad-runtime/semantic", async route => {
		if (route.request().method() === "GET") return ok(route, { newTasksEnabled: true });
		const body = route.request().postDataJSON();
		semanticCalls.push(body);
		assert.equal(body.action, "topic_manuscript");
		assert.equal(body.projectId, "");
		assert.equal(body.request.mode, "compose");
		assert.equal(body.request.goal, generate);
		return ok(route, { copy: { text: original, source: "compose", retain: [] }, skills: [] });
	});
	let v1;
	let projectId;
	await serve("**/api/ad-runtime/pi", async route => {
		const request = route.request();
		if (request.method() === "GET") return ok(route, { enabled: true, projectEnabled: true, productionEnabled: true });
		const body = request.postDataJSON();
		if (request.method() === "PUT") {
			const alias = tools.get(body.requestId);
			assert.ok(alias);
			receipts.set(alias, body);
			return route.fulfill({ status: 204 });
		}
		assert.equal(request.method(), "POST");
		turns.push(body);
		const { context } = body;
		const token = randomUUID();
		const frames = [{ type: "session", context, sessionRef: randomUUID() }];
		const call = (name, args, alias, stage = "project") => {
			const requestId = randomUUID();
			tools.set(requestId, alias);
			frames.push({ type: "tool", token, requestId, context, name, args, stage, callId: randomUUID() });
		};
		const handoff = (alias, action, rest = {}) => call("task_handoff", {
			action, stepId: alias, request: body.message, ...rest,
		}, alias);
		const scope = JSON.parse(body.turn?.scope ?? "{}");
		let reply;
		if (body.kind === "production") {
			assert.equal(body.initialStage, "adopt");
			call("manuscript_get", {}, "worker-source", "adopt");
			reply = "已核对采用稿。";
		} else if (scope.workerReport) {
			reply = scope.workerReport.detail;
		} else if (body.message === generate) {
			handoff("generate", "generate_copy", { conversationOnly: true });
			reply = projectReply.generate;
		} else if (body.message === adjust) {
			handoff("adjust", "adjust_copy", { conversationOnly: true });
			reply = projectReply.adjust;
		} else if (body.message === create) {
			handoff("create", "create_project");
			reply = projectReply.create;
		} else if (body.message === query) {
			call("context_get", {}, "query");
			reply = projectReply.query;
		} else if (body.message === rename) {
			handoff("rename", "legacy_operation", { capability: "project_rename", projectId });
			reply = projectReply.rename;
		} else if (body.message === produce) {
			call("manuscript_get", { selector: "recent", field: "metadata" }, "recent");
			call("manuscript_get", { selector: "history", field: "metadata" }, "history");
			call("manuscript_get", { ...v1, field: "text" }, "original-text");
			handoff("produce", "create_video", { projectId, manuscriptRef: v1, productId: product.id, skuId: product.skus[0].id });
			reply = projectReply.produce;
		} else if (body.message === remove) {
			handoff("remove", "legacy_operation", { capability: "project_delete", projectId });
			reply = projectReply.remove;
		} else {
			assert.fail(`Unexpected Pi turn: ${JSON.stringify({ message: body.message, kind: body.kind, scope })}`);
		}
		frames.push({ type: "done", reason: "complete", text: reply, calls: frames.length - 1 });
		return route.fulfill({ contentType: "application/x-ndjson", headers: { "X-OpenCut-Pi-Run": token },
			body: frames.map(frame => JSON.stringify(frame)).join("\n") + "\n" });
	});

	const snapshot = () => page.evaluate(async () => {
		const read = request => new Promise((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const databases = new Set((await indexedDB.databases()).map(db => db.name));
		const store = async (database, name) => {
			if (!databases.has(database)) return [];
			const db = await read(indexedDB.open(database));
			try { return await read(db.transaction(name).objectStore(name).getAll()); }
			finally { db.close(); }
		};
		const [chats, workers, writes, projects, operations] = await Promise.all([
			store("opencut-ad-conversations", "chats"), store("opencut-ad-conversations", "workerExecutions"),
			store("opencut-ad-storyboards", "storyboardWrites"), store("video-editor-projects", "projects"),
			store("opencut-ad-runtime", "operations"),
		]);
		return { chats, workers, writes, projects, operations };
	});
	const result = alias => {
		const receipt = receipts.get(alias);
		assert.equal(receipt?.status, "completed", `${alias}: ${JSON.stringify(receipt?.value)}`);
		return receipt.value;
	};
	const field = page.getByLabel("给剪辑 Agent 发消息");
	const send = async (message, reply) => {
		await field.fill(message);
		await page.getByRole("button", { name: "发送消息", exact: true }).click();
		await page.getByText(reply, { exact: true }).last().waitFor({ timeout: 30_000 });
	};
	await page.goto(origin + "/projects/chat", { waitUntil: "domcontentloaded" });
	await send(generate, projectReply.generate);
	const initial = result("generate");
	assert.equal(initial.state, "succeeded", JSON.stringify(initial));
	assert.equal(initial.projectId, "");
	v1 = { messageId: initial.result.manuscriptRef, revision: 1 };
	await send(adjust, projectReply.adjust);
	const revised = result("adjust");
	assert.equal(revised.state, "succeeded", JSON.stringify(revised));
	assert.equal(revised.projectId, "");
	const withoutProject = await snapshot();
	const chatId = turns.find(turn => turn.message === generate).context.conversationId;
	const drafts = withoutProject.writes.filter(row => row.chatId === chatId && row.copy?.revision);
	const first = drafts.find(row => row.messageId === v1.messageId);
	const second = drafts.find(row => row.messageId === revised.result.manuscriptRef);
	assert.equal(first.copy.text, original);
	assert.equal(second.copy.text, adjusted);
	assert.equal(second.parentRevision, first.revision);
	assert.equal(second.taskId, first.taskId);
	assert.equal(initial.taskId, first.taskId);
	assert.equal(revised.taskId, first.taskId);
	assert.equal(first.projectId, "");
	assert.equal(second.projectId, "");
	assert.equal(withoutProject.projects.length, 0);
	assert.equal(Object.keys(withoutProject.chats.find(chat => chat.id === chatId).productions ?? {}).length, 0);
	assert.equal(semanticCalls.length, 1, "A literal replacement should preserve the other characters without another model call.");
	const copyWorkers = withoutProject.workers.filter(row => row.kind === "copy");
	assert.equal(copyWorkers.length, 2);
	assert.ok(copyWorkers.every(row => !row.projectId && row.chatIds.includes(chatId) && row.state === "finished"));
	assert.deepEqual(copyWorkers.map(row => row.taskId), [first.taskId, first.taskId], "Both copy executions must identify their saved manuscript task.");
	const sourceId = message => turns.find(turn => turn.message === message && !JSON.parse(turn.turn.scope).workerReport).context.runId;
	for (const [message, receipt] of [[generate, initial], [adjust, revised]]) {
		assert.equal(copyWorkers.find(row => row.operationId === receipt.operationId).sourceMessageId, sourceId(message));
	}
	assert.ok(turns.every(turn => turn.kind !== "production"));
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByText(/文案 V2/u).last().waitFor();
	console.log("AC36-41/63: projectless V1 and exact V2 edit were saved in one copy task, with no project or production, and reloaded.");

	await send(create, projectReply.create);
	projectId = result("create").result.projectId;
	assert.ok(projectId);
	assert.equal((await snapshot()).projects.find(row => row.metadata.id === projectId).metadata.name, projectName);
	if (new URL(page.url()).pathname !== `/editor/${projectId}`) {
		await page.goto(`${origin}/editor/${projectId}?conversation=${chatId}`, { waitUntil: "domcontentloaded" });
	}
	await send(query, projectReply.query);
	assert.deepEqual(result("query").projects, [{ id: projectId, name: projectName }]);
	await send(rename, projectReply.rename);
	assert.equal(result("rename").state, "succeeded");
	assert.equal((await snapshot()).projects.find(row => row.metadata.id === projectId).metadata.name, renamed);
	assert.ok(turns.every(turn => turn.kind !== "production"));
	assert.equal((await snapshot()).workers.filter(row => row.kind !== "coordination").length, 2);

	const workerRead = page.waitForResponse(response => response.url().endsWith("/api/ad-runtime/pi") &&
		response.request().method() === "PUT" && tools.get(response.request().postDataJSON().requestId) === "worker-source");
	await send(produce, projectReply.produce);
	assert.deepEqual(result("produce").manuscriptRef, v1);
	assert.equal(result("original-text").text, original);
	assert.equal(result("history").candidates.length, 2);
	const recent = result("recent").candidates.find(candidate => candidate.ref.messageId === second.messageId);
	assert.equal(recent.sourceMessageId, sourceId(adjust));
	await workerRead;
	const production = result("produce");
	const workerSource = result("worker-source");
	assert.deepEqual({ messageId: workerSource.record.messageId, revision: workerSource.record.revision }, v1);
	assert.equal(workerSource.record.copy.text, original);
	const withProduction = await snapshot();
	const run = withProduction.writes.find(row => row.productionId === production.productionId && row.manuscriptSource);
	assert.equal(run.request.copy.text, original);
	assert.equal(run.manuscriptSource.taskId, first.taskId);
	assert.equal(run.projectId, projectId);
	assert.equal(withProduction.chats.find(chat => chat.id === chatId).productions[production.productionId].manuscriptSlot.messageId, v1.messageId);
	console.log("AC36-63: explicit production read the selected original V1 verbatim after V2 and linked the source task, revision, and project.");

	await send(remove, projectReply.remove);
	assert.equal(result("remove").state, "waiting");
	assert.ok((await snapshot()).projects.some(row => row.metadata.id === projectId));
	await field.fill("确认删除");
	await page.getByRole("button", { name: "发送消息", exact: true }).click();
	await page.getByText(/项目及其媒体副本均已删除/u).last().waitFor({ timeout: 30_000 }).catch(async error => {
		const state = await snapshot();
		console.error(JSON.stringify({ url: page.url(), projects: state.projects.map(row => row.metadata),
			messages: state.chats.find(chat => chat.id === chatId)?.messages.slice(-5).map(row => ({
				text: row.text, state: row.state, receipt: row.queryTask?.receipt, waitingSlot: row.waitingSlot,
			})), alert: await page.getByRole("alert").allTextContents() }, null, 2));
		throw error;
	});
	await page.waitForURL(url => url.pathname === "/projects/chat");
	const afterDelete = await snapshot();
	assert.equal(afterDelete.projects.length, 0);
	const confirmedChat = afterDelete.chats.find(chat => chat.id === chatId);
	const confirmation = confirmedChat.messages.find(row => row.role === "user" && row.text === "确认删除");
	assert.equal(confirmedChat.messages.find(row => row.queryTask?.task.query_task_id === "remove").queryTask.receipt.state, "succeeded");
	const removed = afterDelete.operations.find(operation => operation.projectId === projectId && operation.receipt.name === "project_delete");
	assert.equal(removed.input.confirmationMessageId, confirmation.id);
	assert.equal(removed.receipt.businessResult, "success");
	assert.equal(turns.filter(turn => turn.kind === "production").length, 1);
	assert.deepEqual(problems, []);
	console.log("AC36-42: chat created, queried, renamed, and confirmed deletion of the fixture project without a production dispatch for management.");
} finally {
	await browser.close();
}
