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
const projects = [
	{ name: "双稿甲", stepId: "cut-a", skuId: "white", skuName: "白柄", copy: "刀刃轻松剪开包装。\n\n手柄贴合掌心。" },
	{ name: "双稿乙", stepId: "cut-b", skuId: "black", skuName: "黑柄", copy: "剪刀吸附在冰箱上。\n拿取顺手，收纳方便。" },
];
const product = { id: "fixture-scissors", name: "磁吸厨房剪刀", skus: projects.map(({ skuId, skuName }) => ({ id: skuId, name: skuName })) };
const request = "给项目「双稿甲」和项目「双稿乙」各做一条视频";
const projectQuote = ({ name, skuName }) => `项目「${name}」只在这次使用${product.name}${skuName}`;
const batch = `${request}。${projects.map(projectQuote).join("；")}。甲稿「${projects[0].copy}」；乙稿「${projects[1].copy}」。`;
const batchReply = "项目双稿甲使用白柄和甲稿，项目双稿乙使用黑柄和乙稿。两个制作任务均已受理。";
const slotDefault = "项目双稿甲以后默认使用黑柄规格。";
const slotSync = "把双稿甲旧任务另存一版，采用新的黑柄规格。";
const previous = { id: randomUUID(), taskId: randomUUID(), productionId: randomUUID(), operationId: randomUUID() };
const blocked = { id: randomUUID(), taskId: randomUUID(), productionId: randomUUID(), operationId: randomUUID() };
const memoryResume = "请继续双稿甲刚才暂停的制作。";
const memoryAnswer = "双稿甲的近景只对这次制作例外，长期要求继续生效。";
const closeBoth = "刚才两项待恢复任务都不再跟踪。";
const recoveries = projects.map(() => ({ id: randomUUID(), taskId: randomUUID(), productionId: randomUUID(), operationId: randomUUID() }));
const settings = { provider: "deepseek", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: "saved" };
await page.route("**/api/ad-runtime/**", route => route.abort());
await page.route("**/api/ad-runtime/semantic", route => route.request().method() === "GET"
	? route.fulfill({ json: { newTasksEnabled: true } }) : route.abort());
await page.route("**/api/ad-library/**", route => route.abort());
await page.route("**/api/ad-library/catalog?**", route => route.fulfill({ json: { products: [product], clips: [] } }));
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
	const scope = input.turn?.scope && JSON.parse(input.turn.scope);
	const workerReport = scope?.workerReport;
	if (input.kind === "production") {
		const request = JSON.parse(input.message);
		if (input.context.runId === blocked.operationId) {
			assert.equal(input.context.taskId, blocked.taskId);
			if (request.facts.memoryDecision) {
				assert.equal(request.facts.memoryDecision.decision, "task_exception");
				reply = "已收到原任务的近景例外。";
			} else {
				frames.push({ ...step("task_report_memory_conflict", "worker-memory-conflict", { memoryId: memory.id, revision: memory.revision,
					requestQuote: "开头用近景", reason: "与项目的近景限制冲突" }), stage: "analyze" });
				reply = "等待主 Agent 转交项目记忆待答。";
			}
		}
	} else if (workerReport) {
		reply = workerReport.question?.prompt ?? workerReport.detail;
	} else if (scope?.recoveryCandidates) {
		reply = "有待恢复的任务。你想继续哪项？";
	} else if (input.message === record) {
		frames.push(step("project_memory_list", "read-before-save"),
			step("project_memory_change", "remember", { action: "add", quote: record, content: "不使用近景", scope: "项目后续任务" }));
	} else if (input.message === query) {
		frames.push(step("project_memory_list", "read-after-reload"));
		reply = "已读回项目的长期要求。";
	} else if (input.message === slotDefault) {
		frames.push(step("project_slots_set", "slot-default", { projectId: projects[0].id, skuId: "black",
			productId: product.id, revision: 0, quote: slotDefault }));
		reply = "双稿甲默认规格已登记。";
	} else if (input.message === slotSync) {
		const args = { projectId: projects[0].id, executionId: previous.id, revision: 1, quote: slotSync };
		frames.push(step("project_slots_sync", "slot-stale", { ...args, revision: 0, mode: "new_version" }),
			step("project_slots_sync", "slot-wrong-mode", { ...args, mode: "remaining" }),
			step("project_slots_sync", "slot-confirmed", { ...args, mode: "new_version" }));
		reply = "已登记双稿甲旧任务的新版本要求。";
	} else if (input.message === memoryResume) {
		frames.push(step("worker_control", "resume-memory", { action: "resume", executionId: blocked.id, projectId: projects[0].id, quote: memoryResume }));
		reply = "已核对原任务。";
	} else if (input.message === memoryAnswer) {
		const { questionId } = received.get("worker-memory-conflict").value.memoryConflict;
		const args = { projectId: projects[0].id, operationId: blocked.operationId, questionId,
			memoryId: memory.id, revision: memory.revision, decision: "task_exception", quote: memoryAnswer };
		frames.push(step("worker_memory_questions", "read-memory-question"),
			step("worker_resolve_memory", "stale-memory-question", { ...args, questionId: "stale-id" }),
			step("worker_resolve_memory", "resolve-memory-question", args));
		reply = "近景例外已交回原任务。";
	} else if (input.message === closeBoth) {
		frames.push(step("worker_executions", "multiple-recoveries"));
		for (const [index, row] of recoveries.entries())
			frames.push(step("worker_control", "closed-" + index, { action: "close", executionId: row.id,
				projectId: projects[index].id, quote: closeBoth }));
		reply = "两项待恢复任务均已关闭跟踪。";
	} else if (input.message === batch) {
		for (const project of projects) {
			const scope = { projectId: project.id };
			const slots = { productId: product.id, skuId: project.skuId };
			const handoff = { action: "create_video", stepId: project.stepId, request, ...scope, ...slots, manuscriptText: project.copy };
			frames.push(
				step("project_slots_get", `${project.stepId}-slots-before`, { ...scope, includeCatalog: true }),
				step("project_slots_set", `${project.stepId}-reject-default`, { ...scope, ...slots, revision: 0, quote: projectQuote(project) }),
				step("task_handoff", `${project.stepId}-reject-shared-quote`, { ...handoff, projectQuote: request }),
				step("task_handoff", project.stepId, { ...handoff, projectQuote: projectQuote(project) }),
				step("project_slots_get", `${project.stepId}-slots-after`, scope),
			);
		}
		reply = batchReply;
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
	for (const [index, project] of projects.entries()) {
		await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
		if (index) await page.getByRole("heading", { name: projects[0].name, exact: true }).waitFor();
		await page.getByRole("button", { name: index ? "新建项目" : "创建第一个项目", exact: true }).click();
		await page.waitForURL("**/editor/**");
		project.id = new URL(page.url()).pathname.split("/").at(-1);
		await page.getByRole("button", { name: /修改项目名称，当前为/ }).click();
		const name = page.getByRole("textbox", { name: "项目名称" });
		await name.fill(project.name);
		await name.press("Enter");
		await page.getByRole("button", { name: `修改项目名称，当前为${project.name}` }).waitFor();
	}
	assert.notEqual(projects[0].id, projects[1].id);
	await page.goto(`${origin}/editor/${projects[0].id}`, { waitUntil: "domcontentloaded" });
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
	await submit(query, "已读回项目的长期要求。");
	assert.equal(received.get("read-after-reload").value.memories[0].id, memory.id);
	const firstReview = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/ad-runtime/pi") &&
		JSON.parse(req.postDataJSON().turn?.scope ?? "{}").workerReport?.state === "waiting");
	await submit(edit, "需要核对要调整的镜头。");
	await firstReview;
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
	assert.ok(turns.some(turn => !turn.actor && turn.context.projectId === worker.context.projectId &&
		turn.context.runId !== worker.context.runId && turn.turn?.scope && JSON.parse(turn.turn.scope).workerReport?.state === "waiting"));
	console.log("V3.6 fixed Pi responses: durable project memory, separate edit and coordinator sessions, scoped reads, and a persisted worker question.");

	await submit(batch, batchReply);
	const batchTurn = turns.find(turn => turn.message === batch && !turn.actor);
	assert.ok(batchTurn);
	assert.equal(batchTurn.context.conversationId, main.context.conversationId);
	for (const project of projects) {
		const receipt = received.get(project.stepId);
		assert.equal(receipt?.status, "completed", JSON.stringify(receipt?.value));
		assert.equal(receipt.value.state, "accepted");
		assert.equal(receipt.value.projectId, project.id);
		assert.ok(receipt.value.productionId);
		assert.ok(receipt.value.manuscriptRef?.messageId);
		const rejected = received.get(`${project.stepId}-reject-shared-quote`);
		assert.equal(rejected?.status, "waiting");
		assert.match(rejected.value.result, /projectQuote/);
		const slotsBefore = received.get(`${project.stepId}-slots-before`);
		assert.equal(slotsBefore?.status, "completed");
		assert.deepEqual(slotsBefore.value.products, [product]);
		const defaultWrite = received.get(`${project.stepId}-reject-default`);
		assert.equal(defaultWrite?.status, "waiting");
		assert.match(defaultWrite.value.result, /项目共用槽位须有用户明确的持续范围/);
		const slotsAfter = received.get(`${project.stepId}-slots-after`);
		assert.equal(slotsAfter?.status, "completed");
		assert.equal(slotsAfter.value.projectId, project.id);
		assert.equal(slotsAfter.value.revision, 0);
		assert.equal(slotsAfter.value.slots, null);
	}

	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByText(batchReply, { exact: true }).last().waitFor();
	const { chat, manuscripts, slots } = await page.evaluate(async chatId => {
		const read = request => new Promise((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const conversations = await read(indexedDB.open("opencut-ad-conversations"));
		const storyboards = await read(indexedDB.open("opencut-ad-storyboards"));
		try {
			return {
				chat: await read(conversations.transaction("chats").objectStore("chats").get(chatId)),
				slots: await read(conversations.transaction("projectSlots").objectStore("projectSlots").getAllKeys()),
				manuscripts: await read(storyboards.transaction("storyboardWrites").objectStore("storyboardWrites").getAll()),
			};
		} finally {
			conversations.close();
			storyboards.close();
		}
	}, batchTurn.context.conversationId);
	const parent = chat.messages.find(row => row.role === "user" && row.text === batch);
	assert.ok(parent);
	const children = chat.messages.filter(row => row.queryTask?.parentId === parent.id);
	assert.equal(children.length, 2);
	for (const project of projects) {
		const { value } = received.get(project.stepId);
		const child = children.find(row => row.queryTask.task.query_task_id === project.stepId);
		assert.equal(child?.projectId, project.id);
		assert.equal(child.queryTask.task.user_request, request);
		assert.deepEqual(child.queryTask.task.productionSlots, { productId: product.id, skuId: project.skuId });
		assert.deepEqual(child.queryTask.task.adoptManuscript, value.manuscriptRef);
		const manuscript = manuscripts.find(row => row.messageId === value.manuscriptRef.messageId && row.copy);
		assert.equal(manuscript?.chatId, chat.id);
		assert.equal(manuscript.sourceMessageId, parent.id);
		assert.equal(manuscript.revision, value.manuscriptRef.revision);
		assert.equal(manuscript.copy.text, project.copy);
		assert.ok(!slots.includes(project.id));
	}
	assert.notEqual(...projects.map(project => received.get(project.stepId).value.manuscriptRef.messageId));
	assert.notEqual(...projects.map(project => received.get(project.stepId).value.productionId));
	console.log("V3.6 fixed Pi responses: one conversation with two accepted project handoffs, two persisted exact manuscript references, and task-only product specs.");

	const readSlotChange = () => page.evaluate(async ({ projectId, operationId }) => {
		const db = await new Promise((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-storyboards");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const tx = db.transaction("storyboardWrites");
		const store = tx.objectStore("storyboardWrites");
		try {
			return await Promise.all(["production-slot-change", "semantic-run"].map(kind => new Promise((resolve, reject) => {
				const request = store.get([kind, projectId, operationId]);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			})));
		} finally {
			db.close();
		}
	}, { projectId: projects[0].id, operationId: previous.operationId });
	// A saved task can have originated in another chat whose card is unavailable.
	await page.evaluate(async ({ row, projectId }) => {
		const save = (name, table, value, key) => new Promise((resolve, reject) => {
			const request = indexedDB.open(name);
			request.onsuccess = () => {
				const db = request.result;
				const tx = db.transaction(table, "readwrite");
				tx.objectStore(table).put(value, key);
				tx.oncomplete = () => { db.close(); resolve(); };
				tx.onabort = () => { db.close(); reject(tx.error); };
			};
			request.onerror = () => reject(request.error);
		});
		const chatId = "earlier-chat";
		await save("opencut-ad-storyboards", "storyboardWrites", { projectId, chatId, ...row, skuId: "white",
			instruction: "原制作", track: { writes: [], skips: [], verifiedVersion: 1 } },
			["semantic-run", projectId, row.operationId]);
		await save("opencut-ad-conversations", "workerExecutions", { ...row, projectId, chatIds: [chatId], kind: "production",
			state: "finished", messages: [], updatedAt: Date.now() });
	}, { row: previous, projectId: projects[0].id });
	await submit(slotDefault, "双稿甲默认规格已登记。");
	assert.equal(received.get("slot-default").status, "completed");
	assert.equal(received.get("slot-default").value.affected.find(row => row.executionId === previous.id)?.savedVersion, 1);
	assert.deepEqual((await readSlotChange()).map(row => row?.skuId), [undefined, "white"]);
	await submit(slotSync, "已登记双稿甲旧任务的新版本要求。");
	assert.equal(received.get("slot-stale").status, "waiting");
	assert.equal(received.get("slot-wrong-mode").status, "waiting");
	assert.equal(received.get("slot-confirmed").value.state, "queued");
	const [change, original] = await readSlotChange();
	assert.equal(change.mode, "new_version");
	assert.equal(change.taskId, previous.taskId);
	assert.equal(change.projectId, projects[0].id);
	assert.equal(change.slots.skuId, "black");
	assert.equal(original.skuId, "white");
	assert.equal(original.track.verifiedVersion, 1);
	console.log("V3.6 fixed Pi responses: a project slot change leaves the original version intact and queues only the given task and revision.");

	await page.evaluate(async ({ row, chatId, projectId }) => {
		const open = name => new Promise((resolve, reject) => {
			const request = indexedDB.open(name);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const write = (db, table, action) => new Promise((resolve, reject) => {
			const tx = db.transaction(table, "readwrite");
			action(tx.objectStore(table));
			tx.oncomplete = resolve;
			tx.onabort = () => reject(tx.error);
		});
		const db = await open("opencut-ad-conversations");
		const work = await open("opencut-ad-storyboards");
		try {
			const { operationId, taskId, productionId } = row;
			const original = "开头用近景";
			const copy = { text: "沿着线条剪。", source: "user", retain: [], skuId: "white", revision: 1 };
			await write(work, "storyboardWrites", store => store.put({ projectId, chatId, operationId, taskId, productionId,
				instruction: original, originalMessage: original, sourceUserMessageId: operationId, sceneId: "fixture-memory-scene", copyRevision: 1,
				productId: "fixture-scissors", skuId: "white", request: { mode: "adopt", copy },
				manuscript: { copy, skills: [] }, track: { writes: [], skips: [] } }, ["semantic-run", projectId, operationId]));
			await write(db, "workerExecutions", store => store.put({ ...row, projectId, chatIds: [chatId], kind: "production",
				state: "interrupted", messages: [], updatedAt: Date.now() }));
			await write(db, "chats", store => {
				const request = store.get(chatId);
				request.onsuccess = () => store.put({ ...request.result, messages: [...request.result.messages,
					{ projectId, productionId, id: operationId, runId: operationId, role: "user", intent: "script_generate", state: "done", text: original },
					{ projectId, productionId, id: row.id, runId: operationId, sourceMessageId: operationId,
						role: "assistant", intent: "script_generate", state: "stopped", semanticTaskId: taskId, text: "原任务已暂停。" }] });
			});
		} finally {
			db.close();
			work.close();
		}
	}, { row: blocked, chatId: chat.id, projectId: projects[0].id });
	await page.reload({ waitUntil: "domcontentloaded" });
	await submit(memoryResume, "已核对原任务。");
	const { memoryConflict } = received.get("worker-memory-conflict").value;
	assert.equal(received.get("worker-memory-conflict").status, "waiting");
	assert.equal(memoryConflict.projectId, projects[0].id);
	assert.equal(memoryConflict.source.messageId, blocked.operationId);
	await page.getByText(memoryConflict.prompt, { exact: true }).last().waitFor();
	await submit(memoryAnswer, "近景例外已交回原任务。");
	assert.equal(received.get("read-memory-question").value.questions[0]?.questionId, memoryConflict.questionId);
	assert.equal(received.get("stale-memory-question").status, "unresolved");
	assert.equal(received.get("resolve-memory-question").value.taskId, blocked.taskId);
	assert.equal(turns.filter(turn => turn.kind === "production" && turn.context.runId === blocked.operationId).length, 2);
	console.log("V3.6 fixed Pi responses: memory decision rejects a stale question and returns to the original production.");

	await page.evaluate(async rows => new Promise((resolve, reject) => {
		const request = indexedDB.open("opencut-ad-conversations");
		request.onsuccess = () => {
			const db = request.result;
			const tx = db.transaction("workerExecutions", "readwrite");
			for (const row of rows) tx.objectStore("workerExecutions").put(row);
			tx.oncomplete = () => { db.close(); resolve(); };
			tx.onabort = () => { db.close(); reject(tx.error); };
		};
		request.onerror = () => reject(request.error);
	}), recoveries.map((row, i) => ({ ...row, projectId: projects[i].id, chatIds: [chat.id], kind: "production",
		state: "interrupted", messages: [], updatedAt: Date.now() })));
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByText("有待恢复的任务。你想继续哪项？", { exact: true }).waitFor();
	assert.ok(turns.some(turn => {
		const candidates = JSON.parse(turn.turn?.scope ?? "{}").recoveryCandidates;
		return recoveries.every(row => candidates?.some(candidate => candidate.id === row.id));
	}));
	await submit(closeBoth, "两项待恢复任务均已关闭跟踪。");
	for (const [index, row] of recoveries.entries()) {
		assert.ok(received.get("multiple-recoveries").value.result.some(item => item.id === row.id && item.recoverable));
		assert.equal(received.get("closed-" + index).status, "completed");
		assert.equal(received.get("closed-" + index).value.closed, true);
	}
	console.log("V3.6 fixed Pi responses: one natural-language reply reaches the two verified recoverable workers in the current chat.");
} finally {
	await browser.close();
}
