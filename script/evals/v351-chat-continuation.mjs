import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
page.on("pageerror", (error) => console.error(error.message));
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const chatId = randomUUID();
const operationId = randomUUID();
const productionId = randomUUID();
const taskId = randomUUID();
const priorPrompt = "第 1 段缺少薄木片切割画面。请补充可以查找的原片。";
const manuscript = "沿着线条剪开薄木片。";
const clue = "clip-fixture.mp4";
const answerPending = process.argv.includes("--retry");
const reply = answerPending
	? "素材补好了"
	: `可以用 ${clue} 里的切割画面继续。`;
const resumedReason = "固定回包确认已回到原稿件位置";
const mockSettings = {
	provider: "deepseek",
	revision: "fixture",
	chatModel: "fixture",
	mediaModel: "fixture",
	deepseekSource: "saved",
};
const release = Promise.withResolvers();
const requests = new Map();
const receipts = new Map();
const productionRequests = [];
let projectId;

function frames(route, ...items) {
	return route.fulfill({
		contentType: "application/x-ndjson",
		body: items.map((item) => JSON.stringify(item) + "\n").join(""),
	});
}

await page.routeWebSocket(/\/_next\/[^?]*hmr/u, () => {});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await page.route("**/api/ai-settings", (route) =>
	route.fulfill({
		json:
			route.request().method() === "POST" &&
			route.request().postDataJSON().action === "operation"
				? { token: "fixture" }
				: mockSettings,
	}),
);
await page.route("**/api/ad-runtime/pi", async (route) => {
	const request = route.request();
	if (request.method() === "GET")
		return route.fulfill({
			json: { enabled: true, projectEnabled: true, productionEnabled: true },
		});
	const packet = request.postDataJSON();
	if (request.method() === "PUT") {
		receipts.set(requests.get(packet.requestId), packet);
		return route.fulfill({ status: 204 });
	}
	if (packet.kind === "production") {
		productionRequests.push(packet);
		await release.promise;
		return frames(route, {
			type: "done",
			text: "固定制作回包",
			reason: resumedReason,
			calls: 0,
		});
	}
	assert.equal(packet.kind, "project");
	const scope = JSON.parse(packet.turn?.scope ?? "{}");
	const workerReport = scope.workerReport;
	if (workerReport) return frames(route, {
		type: "done", reason: "complete", text: workerReport.question?.prompt ?? workerReport.detail, calls: 0,
	});
	if (scope.recoveryCandidates) return frames(route, {
		type: "done", reason: "complete", text: "有任务待恢复。你想继续哪项？", calls: 0,
	});
	assert.equal(packet.message, reply);
	const token = randomUUID();
	const tool = (name, args) => {
		const requestId = randomUUID();
		requests.set(requestId, name);
		return {
			type: "tool",
			token,
			requestId,
			callId: randomUUID(),
			stage: "project",
			name,
			args,
			context: packet.context,
		};
	};
	return frames(
		route,
		tool("context_get", {}),
		tool("task_handoff", {
			action: answerPending ? "apply_pending" : "update_conditions",
			stepId: "resume-with-clue",
			request: reply,
			projectId,
			productionId,
			taskId,
			...(answerPending
				? {
						questionId: JSON.stringify([
							projectId,
							taskId,
							operationId,
							"gap",
							["segment-1", "target-1", 1, "search-1", true, null, null, null],
						]),
					}
				: { checkpointId: operationId, terms: [clue] }),
		}),
		{
			type: "done",
			text: "原任务已收到新查片线索。",
			reason: "complete",
			calls: 2,
		},
	);
});

const feed = page.getByRole("log", { name: "对话消息" });
const input = page.getByLabel("给剪辑 Agent 发消息");
const previous = feed.locator(
	`article[data-role=assistant][data-run-id="${operationId}"]`,
);
const liveRows = feed
	.locator("article[data-role=assistant]")
	.filter({ has: page.locator("p.ad-chat-run") });
const result = feed.locator('article[data-role="assistant"] > p.ad-chat-text').filter({ hasText: resumedReason });
async function assertHistoricalPrompt() {
	await previous
		.locator("p.ad-chat-text")
		.filter({ hasText: priorPrompt })
		.waitFor();
	assert.equal(await previous.locator("p.ad-chat-run").count(), 0);
	assert.equal(
		await feed
			.getByRole("button", { name: /跳过|已补素材|改稿后重查/u })
			.count(),
		0,
	);
	assert.equal(
		await feed.getByRole("textbox", { name: "该段替换文案" }).count(),
		0,
	);
}

try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	projectId = new URL(page.url()).pathname.split("/").at(-1);
	await input.waitFor();
	await page.waitForFunction(async () => {
		const names = (await indexedDB.databases()).map((db) => db.name);
		return (
			names.includes("opencut-ad-conversations") &&
			names.includes("opencut-ad-storyboards")
		);
	});
	await page.evaluate(
		async ({
			chatId,
			operationId,
			productionId,
			taskId,
			projectId,
			priorPrompt,
			manuscript,
		}) => {
			const open = (name) =>
				new Promise((resolve, reject) => {
					const request = indexedDB.open(name);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
			const store = async (name, collection, write) => {
				const db = await open(name);
				try {
					await new Promise((resolve, reject) => {
						const tx = db.transaction(collection, "readwrite");
						write(tx.objectStore(collection));
						tx.oncomplete = resolve;
						tx.onabort = () => reject(tx.error);
					});
				} finally {
					db.close();
				}
			};
			const copy = {
				text: manuscript,
				source: "user",
				retain: [],
				skuId: "sku-fixture",
				revision: 1,
			};
			const segment = {
				id: "segment-1",
				criteriaRevision: 1,
				range: { start: 0, end: manuscript.length },
				text: manuscript,
				meaning: "薄木片切割",
				targets: [
					{
						id: "target-1",
						description: "剪开薄木片",
						level: "must",
						tags: [],
					},
				],
			};
			const gap = {
				segmentId: segment.id,
				targetId: "target-1",
				criteriaRevision: 1,
				queryId: "search-1",
				canSkip: true,
				reason: priorPrompt,
			};
			const instruction = "用这份口播稿制作一条演示。";
			const request = { mode: "adopt", copy };
			await store("opencut-ad-storyboards", "storyboardWrites", (shelf) => {
				shelf.put(
					{
						projectId,
						taskId,
						chatId,
						operationId,
						productionId,
						request,
						instruction,
						sceneId: crypto.randomUUID(),
						copyRevision: 1,
						productId: "product-fixture",
						skuId: copy.skuId,
						executor: "pi",
						manuscript: { copy, skills: [] },
						prepared: { copy, segments: [segment], skills: [] },
						track: { writes: [], skips: [], gap },
						workbenchWait: {
							reason: "footage",
							detail: priorPrompt,
							segments: [segment.id],
						},
					},
					["semantic-run", projectId, operationId],
				);
				shelf.put(1, ["semantic-copy-revision", projectId, taskId]);
			});
			const props = {
				projectId,
				productionId,
				runId: operationId,
				state: "done",
				intent: "script_generate",
			};
			await store("opencut-ad-conversations", "chats", (shelf) =>
				shelf.put({
					id: chatId,
					title: "续接回归",
					projectId,
					projectIds: [projectId],
					selectedProjectId: projectId,
					bindings: { [projectId]: { projectId } },
					currentProductionId: productionId,
					updated: Date.now(),
					productions: {
						[productionId]: {
							id: productionId,
							projectId,
							targetProjectId: projectId,
							taskId,
							request: instruction,
							sourceMessageId: operationId,
							messages: [operationId],
							lastTurn: operationId,
						},
					},
					messages: [
						{ ...props, id: operationId, role: "user", text: instruction },
						{
							...props,
							id: "old-reply",
							role: "assistant",
							text: priorPrompt,
							sourceMessageId: operationId,
							semanticTaskId: taskId,
							semanticWaiting: true,
							semanticGap: gap,
						},
					],
				}),
			);
			localStorage.setItem("opencut-ad-chat:" + projectId + ":active", chatId);
		},
		{
			chatId,
			operationId,
			productionId,
			taskId,
			projectId,
			priorPrompt,
			manuscript,
		},
	);

	await page.reload({ waitUntil: "domcontentloaded" });
	await input.waitFor();
	await assertHistoricalPrompt();
	const production = page.waitForRequest(
		(request) =>
			new URL(request.url()).pathname === "/api/ad-runtime/pi" &&
			request.method() === "POST" &&
			request.postDataJSON().kind === "production",
	);
	const handoff = page.waitForResponse((response) => {
		const request = response.request();
		return (
			new URL(request.url()).pathname === "/api/ad-runtime/pi" &&
			request.method() === "PUT" &&
			requests.get(request.postDataJSON().requestId) === "task_handoff"
		);
	});
	await input.fill(reply);
	await input.press("Enter");
	const started = await production;
	if (!answerPending) await handoff;
	const packet = started.postDataJSON();
	assert.equal(packet.context.runId, operationId);
	assert.equal(packet.context.taskId, taskId);
	assert.equal(packet.context.productionId, productionId);
	assert.equal(packet.initialStage, "search");
	const continuation = JSON.parse(packet.message).conversationTurn;
	assert.equal(continuation.rawText, reply);
	assert.equal(
		continuation.action,
		answerPending ? "answer" : "add_search_clue",
	);
	if (!answerPending) assert.deepEqual(continuation.terms, [clue]);
	assert.equal(
		receipts.get("context_get")?.value.checkpoints[0].checkpointId,
		operationId,
	);
	await liveRows.first().waitFor();
	assert.equal(
		await liveRows.count(),
		1,
		"同一续作只能在最新回合显示一处运行状态",
	);
	assert.ok(
		await liveRows.first().evaluate((row, userText) => {
			const user = [...row.parentElement.children].find(
				(item) =>
					item.dataset.role === "user" && item.textContent.trim() === userText,
			);
			return Boolean(
				user?.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
			);
		}, reply),
		"运行状态应显示在最新用户消息之后",
	);
	await assertHistoricalPrompt();

	release.resolve();
	await handoff;
	assert.equal(receipts.get("task_handoff")?.status, "completed");
	await result.waitFor();
	await liveRows.first().waitFor({ state: "hidden" });
	await assertHistoricalPrompt();
	assert.equal(await result.count(), 1);
	assert.equal(productionRequests.length, 1);
	await page.reload({ waitUntil: "domcontentloaded" });
	await input.waitFor();
	await assertHistoricalPrompt();
	await result.waitFor();
	const saved = await page.evaluate(
		({ chatId }) =>
			new Promise((resolve, reject) => {
				const request = indexedDB.open("opencut-ad-conversations");
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result;
					const lookup = db
						.transaction("chats")
						.objectStore("chats")
						.get(chatId);
					lookup.onsuccess = () => {
						db.close();
						resolve(
							lookup.result.messages.find((m) => m.id === "old-reply").text,
						);
					};
					lookup.onerror = () => {
						db.close();
						reject(lookup.error);
					};
				};
			}),
		{ chatId },
	);
	assert.equal(saved, priorPrompt);
	console.log(
		`PASS OpenCut V3.5.1 ${answerPending ? "text acknowledgement" : "clue continuation"}: one newest-turn progress row, no inline decisions, original reply survives recovery and reload.`,
	);
} catch (error) {
	console.error("Continuation fixture state:", {
		url: page.url(),
		tools: [...receipts].map(([tool, value]) => [tool, value.status]),
		productionRequests: productionRequests.length,
		visibleFeed: await feed.textContent({ timeout: 1000 }).catch(() => null),
	});
	throw error;
} finally {
	release.resolve();
	await browser.close();
}
