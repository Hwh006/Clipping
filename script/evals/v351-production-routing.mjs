import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
const settings = {
	provider: "deepseek",
	revision: "fixture",
	chatModel: "fixture",
	mediaModel: "fixture",
	deepseekSource: "saved",
};
await page.route("**/api/ai-settings", (route) =>
	route.fulfill({
		json:
			route.request().method() === "POST" &&
			route.request().postDataJSON().action === "operation"
				? { token: "test" }
				: settings,
	}),
);
const commands = new Map();
const records = new Map();
const original = "测试文案：\n保留这行的停顿。\n\n下一行原样保留。";
let sourceRef, a, b;
let mode = "capture";
await page.route("**/api/ad-runtime/pi", (route) => {
	const req = route.request();
	if (req.method() === "GET")
		return route.fulfill({
			json: { enabled: true, projectEnabled: true, productionEnabled: false },
		});
	const packet = req.postDataJSON();
	if (req.method() === "PUT") {
		const name = commands.get(packet.requestId);
		records.set(name, packet);
		return route.fulfill({ status: 204 });
	}
	assert.equal(packet.kind, "project");
	const token = randomUUID();
	const steps = [];
	const handoff = (name, args) => [
		name,
		"task_handoff",
		{ request: packet.message, stepId: name, ...args },
	];
	if (mode === "capture") {
		sourceRef = { messageId: "raw/" + packet.context.runId, revision: 1 };
		steps.push([
			"capture",
			"manuscript_get",
			{ selector: "recent", field: "metadata" },
		]);
	} else if (mode === "focus") {
		assert.equal(packet.context.projectId, b);
		steps.push(["focus", "context_get", {}]);
	} else if (mode === "replace") {
		assert.equal(packet.context.projectId, b);
		assert.equal(packet.context.taskId, "task-b");
		steps.push(
			handoff("mismatch", {
				action: "set_manuscript",
				projectId: b,
				productionId: "production-b",
				taskId: "task-a",
				manuscriptRef: sourceRef,
			}),
		);
		steps.push(
			handoff("correct", {
				action: "set_manuscript",
				projectId: b,
				productionId: "production-b",
				taskId: "task-b",
				manuscriptRef: sourceRef,
			}),
		);
	} else {
		assert.equal(
			packet.context.projectId,
			a,
			JSON.stringify({
				message: packet.message,
				a,
				b,
				scope: packet.turn?.scope,
			}),
		);
		assert.equal(packet.context.taskId, "task-a");
		steps.push(["return-to-a", "context_get", {}]);
		steps.push(
			handoff("resume-a", {
				action: "resume",
				projectId: a,
				productionId: "production-a",
				taskId: "task-a",
				checkpointId: "checkpoint-a",
			}),
		);
	}
	const frames = steps.map(([alias, name, args]) => {
		const requestId = randomUUID();
		commands.set(requestId, alias);
		return {
			type: "tool",
			stage: "project",
			name,
			args,
			token,
			requestId,
			callId: randomUUID(),
			context: packet.context,
		};
	});
	const done = {
		type: "done",
		text: "工作台验收：" + mode,
		reason: "complete",
		calls: steps.length,
	};
	return route.fulfill({
		contentType: "application/x-ndjson",
		body: [...frames, done]
			.map((frame) => JSON.stringify(frame) + "\n")
			.join(""),
	});
});

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	a = new URL(page.url()).pathname.split("/").at(-1);
	b = randomUUID();
	await page.getByRole("button", { name: "AI 服务", exact: true }).click();
	await page.getByRole("menuitemradio", { name: "DeepSeek", exact: true }).click();
	const field = page.getByLabel("给剪辑 Agent 发消息");
	const send = async (text, name) => {
		mode = name;
		await field.fill(text);
		await field.press("Enter");
		await page
			.getByText("工作台验收：" + mode, { exact: true })
			.waitFor({ timeout: 20000 });
	};
	await send(original, "capture");
	assert.equal(records.get("capture").status, "completed");
	assert.equal(
		records.get("capture").value.candidates[0].ref.messageId,
		sourceRef.messageId,
	);
	const chatId = records.get("capture").context.conversationId;

	await page.evaluate(
		async ({ a, b, chatId }) => {
			const open = (name) =>
				new Promise((resolve, reject) => {
					const r = indexedDB.open(name);
					r.onsuccess = () => resolve(r.result);
					r.onerror = () => reject(r.error);
				});
			const edit = async (db, store, key, change) => {
				const tx = db.transaction(store, "readwrite");
				const os = tx.objectStore(store);
				const req = os.get(key);
				req.onsuccess = () => change(os, req.result);
				await new Promise((resolve, reject) => {
					tx.oncomplete = resolve;
					tx.onabort = () => reject(tx.error);
				});
				db.close();
			};
			const projects = await open("video-editor-projects");
			await edit(projects, "projects", a, (store, project) => {
				const original = {
					...project,
					metadata: { ...project.metadata, name: "A" },
				};
				const other = {
					...project,
					id: b,
					metadata: { ...project.metadata, id: b, name: "B" },
				};
				if (store.keyPath) {
					store.put(original);
					store.put(other);
				} else {
					store.put(original, a);
					store.put(other, b);
				}
			});
			await edit(
				await open("opencut-ad-conversations"),
				"chats",
				chatId,
				(store, chat) => {
					const production = (id, projectId) => ({
						id: "production-" + id,
						projectId,
						targetProjectId: projectId,
						taskId: "task-" + id,
						sourceMessageId: id,
						request: "旧制作 " + id,
						messages: [id],
						lastTurn: id,
					});
					store.put({
						...chat,
						projectIds: [a, b],
						currentProductionId: "production-a",
						bindings: { ...chat.bindings, [b]: { projectId: b } },
						productions: {
							"production-a": production("a", a),
							"production-b": production("b", b),
						},
					});
				},
			);
		},
		{ a, b, chatId },
	);
	await page.reload();
	await send("在项目 B 查看待办", "focus");
	assert.ok(
		records.get("focus").value.productions.find((p) => p.taskId === "task-b"),
	);
	await send("把之前发的那版文案给刚才那条。", "replace");
	assert.equal(
		records.get("mismatch").value.code,
		"production_binding_mismatch",
	);
	assert.equal(records.get("correct").value.projectId, b);
	assert.equal(records.get("correct").value.productionId, "production-b");
	await page.waitForFunction(
		({ chatId, sourceRef }) =>
			new Promise((resolve, reject) => {
				const req = indexedDB.open("opencut-ad-conversations");
				req.onsuccess = () => {
					const db = req.result;
					const saved = db
						.transaction("chats")
						.objectStore("chats")
						.get(chatId);
					saved.onsuccess = () => {
						db.close();
						const { productions, selectedProjectId } = saved.result;
						resolve(
							Object.keys(productions).length === 2 &&
								selectedProjectId === productions["production-a"].projectId &&
								!productions["production-a"].manuscriptSlot &&
								productions["production-b"].manuscriptSlot?.messageId ===
									sourceRef.messageId,
						);
					};
					saved.onerror = () => reject(saved.error);
				};
			}),
		{ chatId, sourceRef },
		{ timeout: 20000 },
	);
	await page.evaluate(
		async ({ a, b, chatId }) => {
			const write = (dbName, store, apply) =>
				new Promise((resolve, reject) => {
					const req = indexedDB.open(dbName);
					req.onsuccess = () => {
						const db = req.result,
							tx = db.transaction(store, "readwrite");
						apply(tx.objectStore(store));
						tx.oncomplete = () => {
							db.close();
							resolve();
						};
						tx.onabort = () => reject(tx.error);
					};
					req.onerror = () => reject(req.error);
				});
			await write("opencut-ad-storyboards", "storyboardWrites", (store) => {
				store.put(
					{
						operationId: "checkpoint-a",
						projectId: a,
						chatId,
						productionId: "production-a",
						taskId: "task-a",
						copyRevision: 1,
						track: { writes: [], skips: [] },
						workbenchWait: {
							reason: "authorization",
							detail: "原制作等授权。",
						},
					},
					["semantic-run", a, "checkpoint-a"],
				);
			});
			await write("opencut-ad-conversations", "chats", (store) => {
				const req = store.get(chatId);
				req.onsuccess = () => {
					const chat = req.result;
					chat.messages.push({
						id: "pause-a",
						sourceMessageId: "checkpoint-a",
						role: "assistant",
						projectId: a,
						runId: "checkpoint-a",
						productionId: "production-a",
						semanticTaskId: "task-a",
						semanticWaiting: true,
						state: "done",
						intent: "script_generate",
						text: "原制作等授权。",
					});
					for (let i = 0; i < 11; i++)
						chat.messages.push({
							id: "b-filler-" + i,
							role: "user",
							projectId: b,
							runId: "b-filler-" + i,
							productionId: "production-b",
							state: "done",
							intent: "fallback",
							text: "B 的记录 " + i,
						});
					store.put(chat);
				};
			});
		},
		{ a, b, chatId },
	);
	await page.reload();
	const projectA = records.get("focus").value.projects.find((p) => p.id === a);
	await send("继续 " + projectA.name + " 刚才那条", "return");
	assert.equal(records.get("return-to-a").context.projectId, a);
	assert.equal(records.get("resume-a").value.checkpointId, "checkpoint-a");
	assert.equal(records.get("resume-a").value.taskId, "task-a");
	console.log(
		"V3.5.1 browser project routing: A remained open, B manuscript slot saved, invalid task corrected, A restored after reload.",
	);
} catch (error) {
	console.error((await page.locator("body").innerText()).slice(-3400));
	throw error;
} finally {
	await browser.close();
}
