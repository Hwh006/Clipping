// Fixed Node/model receipts, actual browser production gates, IndexedDB, and video version readback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { checkPiWorkbenchAdjustment } from "./pi-workbench-adjustment.mjs";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const file = fileURLToPath(new URL("../../verification/ad-workbench/kitchen-scissors.mp4", import.meta.url));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const product = { id: "fixture-product", name: "厨房剪刀", skus: [{ id: "fixture-sku", name: "测试规格" }] };
const skuId = product.skus[0].id;
const copy = "剪蟹后放回刀套。";
const fingerprint = "f".repeat(64);
const settings = { provider: "deepseek", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: "saved" };
const mediaSource = { clipId: "fixture-clip", assetId: "fixture-asset", sourceFingerprint: "fixture-source", sourceName: "fixture-scissors.mp4", skuId, publishedRunId: "fixture-index", sourceIn: 0.5, sourceOut: 2.25 };
const stages = ["manuscript", "analysis", "selection", "assembly", "generate", "delivered"];
const names = ["adopt_manuscript", "analyze_manuscript", "select_semantic_segment", "assemble_timeline", "timeline_generate"];
const receipts = [];
const calls = [];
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
	if (request.method() === "GET") return route.fulfill({ json: { enabled: true } });
	const payload = request.postDataJSON();
	if (request.method() === "PUT") {
		if (!rejectedBeforeAdoption) {
			assert.equal(payload.requestId, commands[0].requestId);
			assert.equal(payload.status, "retryable");
			assert.match(payload.value, /只接受 adopt_manuscript/);
			assert.deepEqual(calls, []);
			rejectedBeforeAdoption = payload.value;
			return route.fulfill({ status: 204 });
		}
		const command = commands[receipts.length + 1];
		assert.equal(payload.token, command.token);
		assert.equal(payload.requestId, command.requestId);
		assert.deepEqual(payload.context, capturedContext);
		assert.equal(payload.status, "completed", JSON.stringify(payload));
		assert.equal(payload.nextStage, stages[receipts.length + 1]);
		receipts.push({ tool: command.name, status: payload.status, nextStage: payload.nextStage, value: payload.value });
		return route.fulfill({ status: 204 });
	}
	assert.equal(payload.kind, "production");
	assert.equal(payload.initialStage, "manuscript");
	assert.equal(request.headers()["x-opencut-ai-operation"], "fixture");
	assert.ok(payload.context.productionId && payload.context.taskId && payload.context.runId);
	capturedContext = payload.context;
	const token = randomUUID();
	commands = ["timeline_generate", ...names].map((name, index) => ({
		type: "tool", name, stage: index === 0 ? "generate" : stages[index - 1], args: {}, token,
		requestId: randomUUID(), callId: `fixture-call-${index}`, context: capturedContext,
	}));
	return route.fulfill({ contentType: "application/x-ndjson", body:
		[...commands, { type: "done", text: "完成", reason: "complete", calls: commands.length }]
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
await page.route("**/api/ad-runtime/pi/segment", (route) => {
	const { projectId, input, expectedSkillFingerprint } = route.request().postDataJSON();
	assert.equal(projectId, capturedContext.projectId);
	assert.equal(input.taskId, capturedContext.taskId);
	assert.equal(expectedSkillFingerprint, undefined);
	calls.push("N4");
	return route.fulfill({ json: {
		skillVersion: "18", skillFingerprint: fingerprint, trace: [], pi: { reason: "complete", events: [] },
		selection: { projectId, taskId: input.taskId, copyRevision: input.copyRevision, segmentId: input.segment.id, criteriaRevision: input.segment.criteriaRevision,
			publishRevision: "fixture-publication", coverage: [{ targetId: "fixture-target", status: "covered", pictureIds: ["fixture-picture"] }],
			pictures: [{ id: "fixture-picture", source: mediaSource, description: "剪蟹和收起刀具", reason: "固定回执实帧索引", targetIds: ["fixture-target"],
				evidence: [0.75, 1.5].map((frameAtSec, index) => ({ id: index + 1, assetId: mediaSource.assetId, publishedRunId: mediaSource.publishedRunId, frameAtSec, requestedAtSec: frameAtSec, frameRef: `fixture-frame-${index}` })),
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

try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	await page.getByLabel("AI 服务", { exact: true }).selectOption("deepseek");
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill("文案：\n" + copy);
	await field.press("Enter");
	await page.getByText(/采用稿已保存/).waitFor();
	assert.deepEqual(calls, []);
	await field.fill("用这段文案生成视频，商品是厨房剪刀。");
	await field.press("Enter");
	const card = page.getByRole("button", { name: "查看视频 V1" });
	await card.waitFor({ timeout: 20000 });
	assert.deepEqual(calls, ["manuscript", "analyze", "N4", "captions"]);
	assert.ok(rejectedBeforeAdoption);
	assert.deepEqual(receipts.map(({ tool }) => tool), names);
	await page.reload({ waitUntil: "domcontentloaded" });
	await card.waitFor();
	assert.equal(await card.count(), 1);
	await card.click();
	const dialog = page.getByRole("dialog", { name: /视频 V1/ });
	await dialog.getByText(/fixture-scissors\.mp4 · 原片 0\.5–2\.25 秒 · 成片 0–1\.75 秒/).waitFor();
	const versions = await page.evaluate(() => new Promise((resolve, reject) => {
		const open = indexedDB.open("opencut-ad-storyboards");
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const access = open.result.transaction("storyboardWrites").objectStore("storyboardWrites").getAll();
			access.onerror = () => reject(access.error);
			access.onsuccess = () => {
				open.result.close();
				resolve(access.result.filter((entry) => entry.format === "semantic-cut-v1"));
			};
		};
	}));
	assert.equal(versions.length, 1);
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
		rejectedBeforeAdoption, receipts, calls, adjustment }));
} catch (error) {
	console.error((await page.locator("body").innerText()).slice(-4500));
	throw error;
} finally {
	await page.context().close();
	await browser.close();
}
