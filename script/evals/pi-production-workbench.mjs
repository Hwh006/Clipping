// Fixed Node/model receipts, actual browser production gates, IndexedDB, and video version readback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { checkPiWorkbenchAdjustment } from "./pi-workbench-adjustment.mjs";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(import.meta.url)("playwright-core");
const file = fileURLToPath(new URL("../../verification/ad-workbench/kitchen-scissors.mp4", import.meta.url));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
const product = { id: "fixture-product", name: "厨房剪刀", skus: [{ id: "fixture-sku", name: "测试规格" }] };
const skuId = product.skus[0].id;
const copy = "剪蟹后放回刀套。";
const fingerprint = "f".repeat(64);
const settings = { provider: "deepseek", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: "saved" };
const mediaSource = { clipId: "fixture-clip", assetId: "fixture-asset", sourceFingerprint: "fixture-source", sourceName: "fixture-scissors.mp4", skuId, publishedRunId: "fixture-index", sourceIn: 0.5, sourceOut: 2.25 };
const initialTools = [
	["adopt_manuscript", "manuscript", "analysis"],
	["analyze_manuscript", "analysis", "selection"],
	["select_semantic_segment", "selection", "assembly"],
	["assemble_timeline", "assembly", "selection"],
	["select_semantic_segment", "selection", "assembly"],
	["assemble_timeline", "assembly", "generate"],
];
const receipts = [];
const calls = [];
const attempts = [];
const firstSelection = Promise.withResolvers();
let productionEnabled = false;
let rejectedBeforeAdoption;
let capturedContext;
let commands;

await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await page.route("**/api/ai-settings", (route) => route.fulfill({ json:
	route.request().method() === "POST" && route.request().postDataJSON().action === "operation" ? { token: "fixture" } : settings,
}));
await page.route("**/api/ad-runtime/query-rewrite", (route) => {
	const { query } = route.request().postDataJSON();
	return route.fulfill({ json: {
		original_query: query, rewritten_query: query, need_clarification: false, clarification_question: null,
	} });
});
await page.route("**/api/ad-runtime/intent", (route) => {
	const { original_query, rewritten_query } = route.request().postDataJSON();
	if (original_query !== "用这段文案生成视频，商品是厨房剪刀。") return route.fallback();
	return route.fulfill({ json: {
		status: "recognized", tasks: [{
			query_task_id: "q1", intent: "script_generate", user_request: original_query, rewritten_request: rewritten_query,
		}], execution_order: ["q1"], relations: [], response_constraints: [], clarification_question: null,
	} });
});
await page.route("**/api/ad-runtime/pi", (route) => {
	const request = route.request();
	if (request.method() === "GET") return route.fulfill({ json: { enabled: true, productionEnabled } });
	const payload = request.postDataJSON();
	if (request.method() === "PUT") {
		const command = commands.find(({ requestId }) => requestId === payload.requestId);
		assert.ok(command);
		if (command.callId === "early-generate") {
			assert.equal(payload.status, "retryable");
			assert.match(payload.value, /只接受 adopt_manuscript/);
			assert.deepEqual(calls, []);
			rejectedBeforeAdoption = payload.value;
			return route.fulfill({ status: 204 });
		}
		assert.equal(payload.token, command.token);
		assert.equal(payload.requestId, command.requestId);
		assert.deepEqual(payload.context, capturedContext);
		assert.equal(payload.status, "completed", JSON.stringify(payload));
		assert.equal(payload.nextStage, command.expectedNextStage);
		if (command.name === "assemble_timeline" && command.expectedNextStage === "selection")
			assert.match(payload.value.repair.reason, /缺少连续画面/);
		receipts.push({ tool: command.name, status: payload.status, nextStage: payload.nextStage, value: payload.value });
		return route.fulfill({ status: 204 });
	}
	assert.equal(productionEnabled, true);
	assert.equal(payload.kind, "production");
	assert.equal(request.headers()["x-opencut-ai-operation"], "fixture");
	assert.ok(payload.context.productionId && payload.context.taskId && payload.context.runId);
	const resuming = attempts.length === 1;
	assert.equal(payload.resuming, true, "this fixture resumes an already accepted legacy task");
	assert.equal(payload.initialStage, resuming ? "generate" : "manuscript");
	if (resuming) {
		for (const key of ["projectId", "conversationId", "productionId", "taskId", "runId"])
			assert.equal(payload.context[key], capturedContext[key]);
		assert.ok(payload.context.sequence > capturedContext.sequence);
	}
	attempts.push(payload);
	capturedContext = payload.context;
	const token = randomUUID();
	const steps = resuming ? [["timeline_generate", "generate", "delivered"]]
		: [["timeline_generate", "generate"], ...initialTools];
	commands = steps.map(([name, stage, expectedNextStage], index) => ({
		type: "tool", name, stage, expectedNextStage, args: {}, token,
		requestId: randomUUID(), callId: !resuming && index === 0 ? "early-generate" : randomUUID(), context: capturedContext,
	}));
	return route.fulfill({ contentType: "application/x-ndjson", body:
		[...commands, { type: "done", text: resuming ? "完成" : "尚未执行生成", reason: resuming ? "complete" : "incomplete", calls: commands.length }]
			.map((frame) => JSON.stringify(frame) + "\n").join(""),
	});
});
await page.route("**/api/ad-runtime/semantic", (route) => {
	if (route.request().method() === "GET") return route.fulfill({ json: { newTasksEnabled: true } });
	assert.equal(route.request().headers()["x-opencut-ai-operation"], "fixture");
	const input = route.request().postDataJSON();
	calls.push(input.action);
	if (input.action === "manuscript") {
		assert.equal(input.request.mode, "adopt");
		assert.equal(input.request.copy.text, copy);
		return route.fulfill({ json: { copy: { ...input.request.copy, revision: input.copyRevision, skuId }, skills: [] } });
	}
	if (input.action === "analyze") {
		assert.equal(input.copy.text, copy);
		return route.fulfill({ json: { copy: input.copy, skills: [{ name: "storyboard", version: "19" }], segments: [{
			id: "fixture-segment", criteriaRevision: input.criteriaRevision, text: copy, range: { start: 0, end: copy.length }, meaning: "剪蟹和收纳",
			targets: [{ id: "fixture-target", description: "剪蟹和收起刀具", level: "must", tags: [] }],
		}] } });
	}
	assert.equal(input.action, "captions");
	assert.equal(input.skillFingerprint, fingerprint);
	assert.equal(input.selections[0].pictures[0].source.sourceIn, mediaSource.sourceIn);
	return route.fulfill({ json: { skill: { name: "clip-selection", version: "18" }, captions: [{ segmentId: "fixture-segment", ranges: [{ start: 0, end: copy.length }] }] } });
});
await page.route("**/api/ad-runtime/pi/segment", async (route) => {
	const { projectId, input, expectedSkillFingerprint } = route.request().postDataJSON();
	assert.equal(projectId, capturedContext.projectId);
	assert.equal(input.taskId, capturedContext.taskId);
	assert.equal(expectedSkillFingerprint, input.repair ? fingerprint : undefined);
	if (input.repair) assert.match(input.repair.reason, /缺少连续画面/);
	calls.push(input.repair ? "N4-repair" : "N4");
	if (!input.repair) await firstSelection.promise;
	return route.fulfill({ json: {
		skillVersion: "18", skillFingerprint: fingerprint, trace: [], pi: { reason: "complete", events: [] },
		selection: { projectId, taskId: input.taskId, copyRevision: input.copyRevision, segmentId: input.segment.id, criteriaRevision: input.segment.criteriaRevision,
			publishRevision: "fixture-publication", coverage: [{ targetId: "fixture-target", status: "covered", pictureIds: ["fixture-picture"] }],
			pictures: [{ id: "fixture-picture", source: input.repair ? mediaSource : { ...mediaSource, sourceOut: 1.25 },
				description: "剪蟹和收起刀具", reason: "固定回执实帧索引", targetIds: ["fixture-target"],
				evidence: (input.repair ? [0.75, 1.5] : [0.75, 1.05]).map((frameAtSec, index) => ({ id: index + 1, assetId: mediaSource.assetId, publishedRunId: mediaSource.publishedRunId, frameAtSec, requestedAtSec: frameAtSec, frameRef: `fixture-frame-${index}` })),
			}],
		},
	} });
});
await page.route("**/api/ad-library/**", (route) => {
	const action = new URL(route.request().url()).pathname.split("/").at(-1);
	if (action === "catalog") return route.fulfill({ json: { products: [product], clips: [] } });
	if (action === "lookup_product") return route.fulfill({ json: { taskId: route.request().postDataJSON().taskId, status: "resolved", targetSkuId: skuId } });
	if (action === "inspect_semantic_picture") {
		const { source } = route.request().postDataJSON();
		assert.deepEqual(source, mediaSource);
		return route.fulfill({ json: { clip: {
			id: source.clipId, productId: product.id, skuId, sourceAssetId: source.assetId, sourceName: source.sourceName,
			sourceIn: source.sourceIn, sourceOut: source.sourceOut, sourceUrl: "/api/ad-library/media?ref=fixture",
			previewUrl: "", outputKind: "clip_index", label: "夹具画面", tags: [],
		} } });
	}
	if (action === "media") return route.fulfill({ path: file, contentType: "video/mp4" });
	assert.notEqual(action, "select_semantic_segment", "Pi selection must use the scoped adapter");
	return route.fulfill({ json: action === "listProducts" ? [] : { assets: [] } });
});

const readProductionState = (projectId) => page.evaluate(async (id) => {
	const read = (database, store, select) => new Promise((resolve, reject) => {
		const open = indexedDB.open(database);
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const request = select(db.transaction(store).objectStore(store));
			request.onerror = () => { db.close(); reject(request.error); };
			request.onsuccess = () => { db.close(); resolve(request.result); };
		};
	});
	const [writes, project] = await Promise.all([
		read("opencut-ad-storyboards", "storyboardWrites", (store) => store.getAll()),
		read("video-editor-projects", "projects", (store) => store.get(id)),
	]);
	return {
		versions: writes.filter((entry) => entry.format === "semantic-cut-v1"),
		scenes: project.scenes.map(({ id: sceneId }) => sceneId),
	};
}, projectId);

try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	await page.getByRole("button", { name: "AI 服务", exact: true }).click();
	await page.getByRole("menuitemradio", { name: "DeepSeek", exact: true }).click();
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill("文案：\n" + copy);
	await field.press("Enter");
	await page.getByText(/文案 V1 已保存/).waitFor();
	assert.deepEqual(calls, []);
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	await field.fill("用这段文案生成视频，商品是厨房剪刀。");
	await field.press("Enter");
	await page.getByLabel("对话消息").getByText(/制作 Agent 暂不可用/).waitFor({ timeout: 20000 });
	const recovery = page.getByRole("button", { name: "恢复项目任务", exact: true });
	const before = await readProductionState(projectId);
	assert.deepEqual(before.versions, []);
	assert.deepEqual(calls, [], "An unavailable production Agent must not adopt a copy or begin analysis.");
	assert.deepEqual(attempts, []);
	// Resume the V3.2 protocol captured by this fixture; new V3.3 requests use work-track tools.
	await page.evaluate((projectId) => new Promise((resolve, reject) => {
		const open = indexedDB.open("opencut-ad-storyboards");
		open.onsuccess = () => {
			const db = open.result, tx = db.transaction("storyboardWrites", "readwrite");
			const cursor = tx.objectStore("storyboardWrites").openCursor();
			let updates = 0;
			cursor.onsuccess = () => {
				const row = cursor.result;
				if (!row) return;
				if (Array.isArray(row.key) && row.key[0] === "semantic-run" && row.key[1] === projectId) {
					const legacy = { ...row.value, executor: "pi" };
					delete legacy.track;
					row.update(legacy);
					updates++;
				}
				row.continue();
			};
			tx.oncomplete = () => { db.close(); updates === 1 ? resolve() : reject(new Error("missing historical run")); };
			tx.onabort = () => reject(tx.error);
		};
		open.onerror = () => reject(open.error);
	}), projectId);
	productionEnabled = true;
	await recovery.click();
	await page.getByText("正在核对第 1/1 段画面…", { exact: true }).waitFor();
	firstSelection.resolve();
	await page.getByText(/Pi 制作运行已停止（incomplete）/).first().waitFor({ timeout: 20000 });
	const assembled = await readProductionState(projectId);
	assert.deepEqual(assembled, before, "A verified assembly receipt alone must not persist a timeline or open a new scene.");
	assert.deepEqual(receipts.map(({ tool }) => tool), initialTools.map(([tool]) => tool));
	await recovery.click();
	const card = page.getByRole("button", { name: "查看视频 V1" });
	await card.waitFor({ timeout: 20000 });
	assert.deepEqual(calls, ["manuscript", "analyze", "N4", "captions", "N4-repair"]);
	assert.ok(rejectedBeforeAdoption);
	assert.deepEqual(receipts.map(({ tool }) => tool), [...initialTools.map(([tool]) => tool), "timeline_generate"]);
	await page.reload({ waitUntil: "domcontentloaded" });
	await card.waitFor();
	assert.equal(await card.count(), 1);
	await card.click();
	const dialog = page.getByRole("dialog", { name: /视频 V1/ });
	await dialog.getByText(/fixture-scissors\.mp4 · 原片 0\.5–2\.25 秒 · 成片 0–1\.75 秒/).waitFor();
	const { versions, scenes } = await readProductionState(projectId);
	assert.equal(versions.length, 1);
	assert.equal(scenes.length, before.scenes.length + 1);
	const [version] = versions;
	assert.equal(version.arrangement.copy.text, copy);
	assert.equal(version.number, 1);
	assert.equal(version.arrangement.taskId, capturedContext.taskId);
	assert.equal(version.arrangement.projectId, capturedContext.projectId);
	assert.equal(version.segmentElements[0].pictures.length, 1);
	assert.equal(version.segmentElements[0].subtitles.length, 1);
	assert.equal(version.snapshot.scene.tracks.main.elements.length, 1);
	await page.keyboard.press("Escape");
	const adjustment = await checkPiWorkbenchAdjustment({ page, version, context: capturedContext, mediaSource, file, product });
	console.log(JSON.stringify({ projectId: capturedContext.projectId, taskId: capturedContext.taskId, productionId: capturedContext.productionId,
		operationId: capturedContext.runId, versions: versions.length, revision: version.revision, sceneId: version.sceneId,
		rejectedBeforeAdoption, noWritesWithoutGenerate: true, attempts: attempts.map(({ initialStage }) => initialStage),
		receipts, calls, adjustment }));
} catch (error) {
	console.error((await page.locator("body").innerText()).slice(-4500));
	throw error;
} finally {
	firstSelection.resolve();
	await page.context().close();
	await browser.close();
}
