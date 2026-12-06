// Fixed provider replies with the actual V3.6 coordinator, browser work track and storage adapters.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, file, fingerprint, fixedSelection, origin, product, state } from "./v33-production-workbench.mjs";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const calls = new Map();
const receipts = [];
const lines = ["厨房剪刀很顺手。", "剪完放回刀套里。"];
const script = lines.join("");
const message = "做一条磁吸厨房剪刀广告视频，文案：" + script;
const remake = "根据现有字幕重新生成一条视频，全部画面重新生成。";
let activeScript = script;
let projectId, taskId, syntheses = 0, recognitions = 0;
const wav = Buffer.alloc(44 + 40_000);
for (const [name, offset] of [["RIFF", 0], ["WAVEfmt ", 8], ["data", 36]]) wav.write(name, offset);
for (const [value, offset] of [[wav.length - 8, 4], [16, 16], [8000, 24], [16000, 28], [40_000, 40]]) wav.writeUInt32LE(value, offset);
for (const [value, offset] of [[1, 20], [1, 22], [2, 32], [16, 34]]) wav.writeUInt16LE(value, offset);
for (let i = 0; i < 20_000; i++) wav.writeInt16LE(Math.round(2000 * Math.sin(i / 8)), 44 + i * 2);
const segmentText = (copy, i) => i ? copy.slice(lines[0].length) : copy.slice(0, lines[0].length);
const segments = (copy, revision) => lines.map((_, i) => {
	const id = `segment-${i + 1}`;
	const start = i ? lines[0].length : 0;
	const text = segmentText(copy, i);
	return { id, text, criteriaRevision: revision, range: { start, end: start + text.length }, meaning: text,
		targets: [{ id: id + "-must", description: text, level: "must", tags: [] },
			{ id: id + "-flex", description: "可选细节", level: "flexible", tags: [] }] };
});
const audioWords = copy => lines.flatMap((_, lineIndex) => Array.from(segmentText(copy, lineIndex).matchAll(/[\p{L}\p{N}]/gu), ([text], i) =>
	({ text, startSec: 1.25 * lineIndex + i * 0.14, endSec: 1.25 * lineIndex + (i + 1) * 0.14 })));
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
const error = Promise.withResolvers();
void error.promise.catch(() => {});
const implement = (pattern, fn) => page.route(pattern, async route => {
	try { await fn(route, route.request()); }
	catch (reason) { error.reject(reason); await route.abort().catch(() => {}); }
});
const json = (route, value) => route.fulfill({ json: value });
await implement("**/api/ai-settings", (route, req) => json(route, req.method() === "POST" ? { token: "fixture" } :
	{ provider: "deepseek", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: "saved", defaultVoice: "Cherry" }));
await implement("**/api/ad-script/audio/voices", route => json(route, { configured: true,
	voices: [{ id: "Cherry", name: "Cherry", description: "自然女声", language: "中文", previewUrl: null }] }));
await implement("**/api/ad-script/audio/synthesize", (route, req) => {
	const { text, voice } = req.postDataJSON();
	assert.equal(text, activeScript); assert.equal(voice, "Cherry");
	if (++syntheses === 1) return route.fulfill({ status: 502, json: { error: "测试首次合成失败" } });
	return route.fulfill({ contentType: "audio/wav", body: wav });
});
await implement("**/api/ad-script/audio/recognize", (route, req) => {
	assert.deepEqual(req.postDataBuffer(), wav);
	const words = audioWords(activeScript);
	return json(route, { words: ++recognitions === 1 ? words.slice(0, 7) :
		recognitions === 2 ? words.map((word, index) => index < 7 ? { ...word, startSec: word.startSec + 0.03, endSec: word.endSec + 0.03 } : word) : words });
});
const catalog = { publishRevision: "catalog", productFacts: { skuId: "sku", skuRevision: 1 } };
await implement("**/api/ad-library/**", (route, req) => {
	const operation = new URL(req.url()).pathname.split("/").at(-1);
	if (operation === "catalog") return json(route, { products: [product], clips: [] });
	if (operation === "lookup_product") return json(route, { status: "resolved", taskId: req.postDataJSON().taskId, targetSkuId: "sku" });
	if (operation === "inspect_semantic_picture") {
		const { source } = req.postDataJSON();
		return json(route, { clip: { id: source.clipId, productId: product.id, skuId: "sku", sourceAssetId: source.assetId,
			sourceName: source.sourceName, sourceUrl: "/api/ad-library/media?ref=" + source.assetId, outputKind: "clip_index",
			previewUrl: "", label: "夹具原片", tags: [], sourceIn: source.sourceIn, sourceOut: source.sourceOut } });
	}
	if (operation === "media") return route.fulfill({ path: file, contentType: "video/mp4" });
	return json(route, operation === "listProducts" ? [] : { assets: [] });
});
await implement("**/api/ad-runtime/semantic", (route, req) => {
	if (req.method() === "GET") return json(route, { newTasksEnabled: true });
	const input = req.postDataJSON();
	if (input.action === "manuscript") return json(route, { copy: { ...input.request.copy, revision: input.copyRevision, skuId: "sku" }, skills: [] });
	if (input.action === "analyze") return json(route, { copy: input.copy, segments: segments(input.copy.text, input.copyRevision), skills: [] });
	assert.equal(input.action, "narration_captions");
	return json(route, { skillFingerprint: fingerprint, captions: input.segments.map(segment => ({ segmentId: segment.id, ranges: [segment.range] })) });
});
await implement("**/api/ad-runtime/pi/segment", async (route, req) => {
	const { input, projectId: scoped } = req.postDataJSON();
	assert.equal(scoped, projectId);
	assert.equal(input.window.basis, "audio-aligned"); assert.equal(input.window.requireFullCoverage, true);
	assert.equal(input.window.endSec - input.window.startSec, 1.25);
	const result = await fixedSelection(input, scoped, false, catalog);
	result.selection.outputWindowSec = 1.25;
	if (activeScript !== script) {
		const [picture] = result.selection.pictures;
		assert.ok(input.excludedAssetIds.includes(picture.source.assetId));
		picture.source.assetId = "new-" + picture.source.assetId;
		picture.source.sourceFingerprint = "new-" + picture.source.sourceFingerprint;
		picture.evidence.forEach(frame => { frame.assetId = picture.source.assetId; });
	}
	return json(route, result);
});
await implement("**/api/ad-runtime/pi", async (route, req) => {
	if (req.method() === "GET") return json(route, { enabled: true, projectEnabled: true, productionEnabled: true });
	const input = req.postDataJSON();
	if (req.method() === "PUT") {
		const name = calls.get(input.requestId);
		receipts.push({ name, ...input });
		assert.equal(input.status, "completed", JSON.stringify(receipts.at(-1)));
		return route.fulfill({ status: 204 });
	}
	const token = randomUUID();
	const step = (name, stage, args = {}) => {
		const requestId = randomUUID(); calls.set(requestId, name);
		return { type: "tool", context: input.context, token, requestId, callId: randomUUID(), name, stage, args };
	};
	let steps = [];
	const review = input.turn?.scope && JSON.parse(input.turn.scope).workerReport;
	if (input.kind === "project" && input.message === message && !review) {
		steps = [step("task_handoff", "project", { stepId: "cut", action: "create_video", request: "做一条磁吸厨房剪刀广告视频",
			projectId, productId: product.id, skuId: "sku", manuscriptText: script })];
	} else if (input.kind === "project" && input.message === remake && !review) {
		steps = [step("task_handoff", "project", { stepId: "remake", action: "edit_video", request: remake, projectId, taskId })];
	} else if (input.kind === "production") {
		taskId = input.context.taskId;
		steps = [["manuscript_adopt", "adopt"], ["analyze_manuscript", "analyze"], ["narration_voices", "narration"],
			["narration_generate", "narration"], ["narration_align", "align"],
			["select_semantic_segment", "search"], ["timeline_write_segment", "write"],
			["select_semantic_segment", "search"], ["timeline_write_segment", "write"], ["timeline_save", "save"], ["timeline_get", "verify"]]
			.map(([name, stage]) => step(name, stage));
	}
	return route.fulfill({ contentType: "application/x-ndjson", body: [...steps, { type: "done", reason: "complete", text: review ? "已核对制作结果。" : "", calls: steps.length }]
		.map(frame => JSON.stringify(frame)).join("\n") + "\n" });
});
try {
	await Promise.race([error.promise, (async () => {
		await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: "创建第一个项目" }).click();
		await page.waitForURL("**/editor/**"); projectId = new URL(page.url()).pathname.split("/").at(-1);
		const field = page.getByLabel("给剪辑 Agent 发消息");
		await field.fill(message);
		await page.getByRole("button", { name: "发送消息", exact: true }).click();
		await page.getByRole("button", { name: "查看视频 V1" }).waitFor({ timeout: 45_000 });
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: "查看视频 V1" }).waitFor();
		const { versions: [version], scene, run } = await state(page, projectId);
		assert.equal(version.arrangement.taskId, taskId);
		assert.equal(syntheses, 2); assert.equal(recognitions, 2);
		const narration = scene.tracks.audio.flatMap(track => track.elements).find(element => element.mediaId === run.generatedNarration.assetId);
		assert.equal(narration.startTime, 0); assert.equal(narration.duration, 300_000);
		const captions = version.arrangement.segments.flatMap(segment => segment.subtitles);
		assert.deepEqual(captions.map(card => card.timing), ["aligned", "aligned"]);
		assert.equal(captions[0].timeline.startSec, 0); assert.equal(captions[1].timeline.startSec, 1.25);
		assert.equal(captions[0].timeline.endSec, 7 * 0.14);
		const scriptEdit = "厨房剪刀很利落。";
		await page.evaluate(async ({ projectId, sceneId, scriptEdit, bgm }) => {
			const db = await new Promise((resolve, reject) => {
				const request = indexedDB.open("video-editor-projects");
				request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
			});
			await new Promise((resolve, reject) => {
				const tx = db.transaction("projects", "readwrite");
				const store = tx.objectStore("projects");
				const read = store.get(projectId);
				read.onsuccess = () => {
					const project = read.result;
					const scene = project.scenes.find(item => item.id === sceneId);
					scene.tracks.overlay.find(track => track.name === "广告字幕").elements[0].params.content = scriptEdit;
					scene.tracks.audio.push({ id: "bgm", type: "audio", muted: false, name: "测试背景音乐",
						elements: [{ type: "audio", sourceType: "library", sourceUrl: bgm, id: "bgm-manual", name: "测试背景音乐",
							startTime: 0, duration: 300000, trimStart: 0, trimEnd: 0, params: { volume: 0.35 } }] });
					store.put(project);
				};
				tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
			});
			db.close();
		}, { projectId, sceneId: scene.id, scriptEdit, bgm: "data:audio/wav;base64," + wav.toString("base64") });
		await page.reload({ waitUntil: "domcontentloaded" });
		activeScript = [scriptEdit, lines[1]].join("\n");
		await field.fill(remake);
		await page.getByRole("button", { name: "发送消息", exact: true }).click();
		await page.getByRole("button", { name: "查看视频 V2" }).waitFor({ timeout: 45_000 });
		const { versions } = await state(page, projectId);
		const revised = versions.find(item => item.number === 2);
		assert.equal(revised.sourceVersionNumber, 1);
		assert.equal(revised.arrangement.copy.text, activeScript);
		assert.deepEqual(versions.find(item => item.number === 1), version);
		assert.equal(revised.snapshot.scene.tracks.audio.find(track => track.id === "bgm").elements[0].id, "bgm-manual");
		assert.equal(revised.snapshot.scene.tracks.audio.flatMap(track => track.elements).filter(element => element.sourceVideoElementId).length, 4);
		assert.ok(revised.arrangement.segments.every(row => row.pictures.length && row.selection.pictures.every(picture => picture.source.assetId.startsWith("new-"))));
		assert.equal(syntheses, 3); assert.equal(recognitions, 3);
		console.log(JSON.stringify({ projectId, taskId, versions: versions.map(item => item.number), syntheses, recognitions, captions }));
	})()]);
} catch (cause) { console.error(receipts.map(({ name, status, value }) => ({ name, status, value })), (await page.locator("body").innerText()).slice(-2500)); throw cause; }
finally { await browser.close(); }
