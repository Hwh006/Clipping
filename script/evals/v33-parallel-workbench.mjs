// AC33-21: deterministic model and footage replies, native Chrome workbench, local media, storage and MP4 export.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, file, fingerprint, fixedSelection, origin, product, state } from "./v33-production-workbench.mjs";

const evidenceDir = process.env.OPENCUT_V33_EVIDENCE || await mkdtemp(join(tmpdir(), "opencut-ac33-21-"));
await mkdir(evidenceDir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(30_000);
const field = page.getByLabel("给剪辑 Agent 发消息");
const calls = [], commands = new Map(), identities = new Map();
const failure = Promise.withResolvers();
void failure.promise.catch(() => {});
const aWaiting = Promise.withResolvers(), bSaved = Promise.withResolvers(), allowLoss = Promise.withResolvers();
const lines = ["轻松料理食材。", "厨房剪刀开合。", "握柄贴合手掌。", "剪刀处理鸡肉。", "剪刀打开包装。", "刀口清晰可见。", "洗净擦干刀刃。", "剪刀贴上冰箱。", "展示收纳效果。"];
const manuscript = lines.join("");
const batch = "用刚才那版文案，给项目甲、项目乙各做一条磁吸厨房剪刀视频。";
const catalog = { publishRevision: "fixture-publication", productFacts: { skuId: "sku", skuRevision: 1 } };
let projectA, projectB, lost = false;
const releaseLater = Promise.withResolvers();
let laterSearches = 0;
const republish = process.argv.includes("--republish");
const catalogFor = projectId => republish && projectId === projectA && calls.some(c =>
	c.projectId === projectA && c.call === "task_segment_update" && c.status === "completed")
	? { ...catalog, publishRevision: "updated-after-decision" } : catalog;

const route = (glob, run) => page.route(glob, async (request) => {
	try { await run(request); }
	catch (error) { failure.reject(error); await request.abort().catch(() => {}); }
});
const json = (r, value) => r.fulfill({ json: value });
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await route("**/api/ai-settings", r => json(r, r.request().method() === "POST" ? { token: "fixture" } :
	{ provider: "codex", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: null }));
await route("**/api/ad-runtime/query-rewrite", r => {
	const { query } = r.request().postDataJSON();
	return json(r, { original_query: query, rewritten_query: query, need_clarification: false, clarification_question: null });
});
await route("**/api/ad-runtime/intent", r => {
	const { original_query: q } = r.request().postDataJSON();
	const tasks = q === batch ? ["甲", "乙"].map((name, index) => ({
		query_task_id: "q" + index, intent: "script_generate", user_request: "项目" + name,
		rewritten_request: "在项目" + name + "用文案 V1 直接制作一条磁吸厨房剪刀广告视频",
	})) : [{ query_task_id: "q", intent: q.startsWith("给") ? "copy_generate" : "fallback", user_request: q, rewritten_request: q }];
	return json(r, { status: "recognized", tasks, execution_order: tasks.map(t => t.query_task_id),
		relations: [], response_constraints: [], clarification_question: null });
});
await route("**/api/ad-library/**", r => {
	const name = new URL(r.request().url()).pathname.split("/").at(-1);
	if (name === "catalog") return json(r, { products: [product], clips: [] });
	if (name === "media") return r.fulfill({ path: file, contentType: "video/mp4" });
	const input = r.request().method() === "POST" ? r.request().postDataJSON() : {};
	if (name === "lookup_product") return json(r, { status: "resolved", taskId: input.taskId, targetSkuId: "sku" });
	if (name === "clip_search") {
		const projectId = new URL(r.request().url()).searchParams.get("projectId");
		return json(r, { ...catalogFor(projectId), projectId, taskId: input.taskId, targetSkuId: "sku",
			queryStatus: "succeeded", outcome: "complete", unprocessedAssetIds: [] });
	}
	if (name === "inspect_semantic_picture") {
		const s = input.source;
		return json(r, { clip: { id: s.clipId, productId: product.id, skuId: "sku", sourceAssetId: s.assetId,
			sourceName: s.sourceName, sourceUrl: "/api/ad-library/media?ref=" + s.assetId, outputKind: "clip_index",
			previewUrl: "", label: s.sourceName, tags: [], sourceIn: s.sourceIn, sourceOut: s.sourceOut } });
	}
	return json(r, name === "listProducts" ? [] : { assets: [] });
});
await route("**/api/ad-runtime/semantic", r => {
	if (r.request().method() === "GET") return json(r, { newTasksEnabled: true });
	const input = r.request().postDataJSON();
	if (input.action === "manuscript") {
		if (input.request.mode === "compose") return json(r, { copy: { text: manuscript, skuId: "sku", source: "compose",
			revision: 1, retain: [] }, skills: [{ name: "ad-copy", version: "6" }] });
		assert.equal(input.request.copy.text, manuscript);
		return json(r, { copy: { ...input.request.copy, revision: input.copyRevision, skuId: "sku" }, skills: [] });
	}
	if (input.action === "analyze") {
		let end = 0;
		return json(r, { copy: input.copy, skills: [{ name: "storyboard", version: "19" }],
			segments: lines.map((text, i) => {
				const id = "segment-" + (i + 1), start = end; end += text.length;
				return { id, text, meaning: text, range: { start, end }, criteriaRevision: input.criteriaRevision,
					targets: ["must", "flexible"].map(level => ({ id: id + "-" + level, description: text, level, tags: [] })) };
			}) });
	}
	assert.equal(input.action, "captions");
	return json(r, { skill: { version: "18" }, captions: input.segments.filter(s => input.captionSegmentIds.includes(s.id))
		.map(s => ({ segmentId: s.id, ranges: [s.range] })) });
});
await route("**/api/ad-runtime/pi/segment", async r => {
	const { projectId, input } = r.request().postDataJSON();
	assert.equal(input.taskId, identities.get(projectId)?.taskId);
	if (projectId === projectB && input.segment.id === "segment-7") await aWaiting.promise;
	if (projectId === projectA && input.segment.id === "segment-9") {
		laterSearches++;
		await releaseLater.promise;
	}
	const missing = projectId === projectA && input.segment.id === "segment-8";
	return json(r, await fixedSelection(input, projectId, missing, catalogFor(projectId)));
});
await route("**/api/ad-runtime/pi", async r => {
	if (r.request().method() === "GET") return json(r, { enabled: true, productionEnabled: true });
	const data = r.request().postDataJSON();
	if (r.request().method() === "PUT") {
		const cmd = commands.get(data.requestId);
		assert.ok(cmd);
		assert.equal(data.context.taskId, cmd.context.taskId);
		const { projectId } = data.context;
		calls.push({ projectId, taskId: data.context.taskId, call: cmd.name, stage: cmd.stage, status: data.status,
			operationId: data.value?.operationId, nextStage: data.nextStage });
		assert.ok(["completed", "waiting"].includes(data.status), JSON.stringify({ name: cmd.name, data }));
		if (projectId === projectA && data.status === "waiting" && cmd.name === "select_semantic_segment") aWaiting.resolve();
		if (projectId === projectB && cmd.name === "timeline_save" && !lost) {
			lost = true;
			const saved = await state(page, projectB);
			assert.equal(saved.versions.length, 1);
			bSaved.resolve(saved.versions[0].operationId);
			await allowLoss.promise;
			return r.fulfill({ status: 409, json: { error: "注入 B 保存成功后丢失工具回执" } });
		}
		return r.fulfill({ status: 204 });
	}
	assert.equal(data.kind, "production");
	const identity = data.context, { projectId } = identity;
	assert.ok([projectA, projectB].includes(projectId));
	const previous = identities.get(projectId);
	if (previous) {
		assert.equal(identity.runId, previous.runId);
		assert.equal(identity.taskId, previous.taskId);
		assert.ok(identity.sequence > previous.sequence);
	}
	identities.set(projectId, identity);
	const steps = [];
	const add = (name, stage, args = {}) => steps.push([name, stage, args]);
	if (data.initialStage === "adopt") {
		add("manuscript_adopt", "adopt"); add("analyze_manuscript", "analyze");
		const count = projectId === projectA ? 8 : 9;
		for (let i = 1; i <= count; i++) {
			add("select_semantic_segment", "search", projectId === projectA && i === 8 ? { ifGapSearchSegmentId: "segment-9" } : {});
			if (projectId !== projectA || i !== 8) add("timeline_write_segment", "write");
		}
		if (projectId === projectB) add("timeline_save", "save");
	} else if (data.initialStage === "decision") {
		add("task_segment_update", "decision"); add("select_semantic_segment", "search");
		add("timeline_write_segment", "write"); add("timeline_save", "save"); add("timeline_get", "verify");
	} else if (data.initialStage === "verify") add("timeline_get", "verify");
	else throw new Error("未预期的恢复阶段 " + data.initialStage);
	const token = randomUUID();
	const frames = steps.map(([name, stage, args]) => {
		const cmd = { type: "tool", name, stage, args, context: identity, token, requestId: randomUUID(), callId: randomUUID() };
		commands.set(cmd.requestId, cmd); return cmd;
	});
	return r.fulfill({ contentType: "application/x-ndjson", body: [...frames,
		{ type: "done", reason: "complete", text: "", calls: frames.length }].map(x => JSON.stringify(x) + "\n").join("") });
});
async function send(text) { console.log("工作台输入", text); await field.fill(text); await field.press("Enter"); }
async function create(name) {
	const before = page.url();
	await send("新建「" + name + "」");
	await page.waitForURL(url => url.href !== before && url.pathname.startsWith("/editor/"));
	await page.getByText("已创建项目「" + name + "」。").waitFor();
	return new URL(page.url()).pathname.split("/").at(-1);
}
async function chatFor(id) {
	return page.evaluate(async chatId => {
		const db = await new Promise((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-conversations");
			request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
		});
		try {
			return await new Promise((resolve, reject) => {
				const read = db.transaction("chats").objectStore("chats").get(chatId);
				read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error);
			});
		} finally { db.close(); }
	}, id);
}
async function exportSaved(project, version) {
	// Project navigation starts only after both background runs have finished in A.
	await page.locator('[data-role="assistant"][data-project-id="' + project + '"]').getByRole("button", { name: "查看视频 V1" }).last().click();
	await page.getByRole("dialog", { name: /视频 V1/ }).waitFor();
	assert.equal(new URL(page.url()).pathname, "/editor/" + project);
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "导出", exact: true }).click();
	await page.getByText(version.snapshot.scene.name + " · 剪辑版本 " + version.revision).waitFor();
	const download = page.waitForEvent("download", { timeout: 180000 });
	await page.getByRole("button", { name: "确认版本并导出", exact: true }).click();
	const path = resolve(evidenceDir, project + "-V1.mp4");
	await (await download).saveAs(path);
	const tool = name => fileURLToPath(new URL("../../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/" + name, import.meta.url));
	const probe = JSON.parse(execFileSync(tool("ffprobe"), ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], { encoding: "utf8" }));
	assert.ok(probe.streams.some(s => s.codec_type === "video"));
	const seconds = Number(probe.format.duration);
	assert.ok(Math.abs(seconds - version.arrangement.segments.at(-1).timeline.endSec) < 0.25);
	execFileSync(tool("ffmpeg"), ["-v", "error", "-xerror", "-i", path, "-f", "null", "-"]);
	return { path, seconds, bytes: Number(probe.format.size), revision: version.revision,
		sha256: createHash("sha256").update(await readFile(path)).digest("hex"), fullDecodeSucceeded: true };
}
async function startVideos() {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	projectB = await create("项目乙"); projectA = await create("项目甲");
	await send("给磁吸厨房剪刀白柄写一段口播稿");
	await page.locator('[data-role="assistant"]').filter({ hasText: "文案 V1" }).last().waitFor();
	await send(batch);
	return [projectA, projectB];
}
async function verify() {
	await startVideos();
	const skip = page.getByRole("button", { name: "跳过该段画面和字幕，后续段前移" });
	await skip.waitFor({ timeout: 90_000 });
	const aState = await state(page, projectA);
	assert.equal(aState.run.track.gap.segmentId, "segment-8");
	assert.equal(aState.run.track.writes.length, 7);
	await page.getByText("第 9 段正在查片。", { exact: true }).waitFor();
	assert.ok(await skip.isEnabled());
	releaseLater.resolve();
	await page.getByText("第 9 段已查片，等待前段决定后核对入轨条件。", { exact: true }).waitFor();
	assert.equal((await state(page, projectA)).scene.tracks.main.elements.length, 7);
	const savedOperation = await Promise.race([bSaved.promise, new Promise((_, reject) => {
		const timer = setTimeout(() => reject(new Error("B 在 A 待答期间未保存")), 60_000); timer.unref();
	})]);
	assert.equal(await skip.isEnabled(), true); assert.equal(await field.isEnabled(), true);
	assert.equal(new URL(page.url()).pathname, "/editor/" + projectA);
	await send("跳过这段");
	await page.locator('[data-role="user"]').filter({ hasText: "跳过这段" }).last().waitFor();
	allowLoss.resolve();
	const cards = page.getByRole("button", { name: "查看视频 V1" });
	await cards.nth(1).waitFor();
	await page.reload({ waitUntil: "domcontentloaded" });
	await cards.nth(1).waitFor();
	assert.equal(new URL(page.url()).pathname, "/editor/" + projectA);
	const chat = await chatFor(aState.run.chatId);
	const parent = chat.messages.find(m => m.role === "user" && m.text === batch);
	const children = chat.messages.filter(m => m.queryTask?.parentId === parent?.id);
	assert.equal(children.length, 2);
	const videos = Object.values(chat.productions).filter(p => p.videoId);
	assert.equal(new Set(videos.map(p => p.videoId)).size, 2);
	const { questions, decisions, messages } = chat.questionLedger;
	const answer = messages.find(m => m.text === "跳过这段");
	const question = questions.find(q => q.id === answer?.shownQuestionId);
	assert.equal(question?.projectId, projectA); assert.equal(question.gap?.segmentId, "segment-8");
	const accepted = decisions.filter(d => d.messageId === answer.id && d.type === "skip");
	assert.equal(accepted.length, 1); assert.equal(accepted[0].status, "applied");
	const answerRow = page.locator('[data-role="user"]').filter({ hasText: "跳过这段" });
	await answerRow.getByRole("button", { name: "查看已受理结果" }).click();
	await answerRow.getByText(accepted[0].messageId, { exact: false }).waitFor();
	const results = await Promise.all([state(page, projectA), state(page, projectB)]);
	const [a, b] = results;
	assert.notEqual(a.run.taskId, b.run.taskId);
	assert.equal(a.run.chatId, b.run.chatId);
	assert.ok(a.run.manuscriptRef); assert.equal(a.run.manuscriptRef, b.run.manuscriptRef);
	assert.ok(a.run.manuscriptSource?.taskId);
	assert.deepEqual(a.run.manuscriptSource, b.run.manuscriptSource);
	assert.deepEqual(a.run.track.skips.map(s => s.segmentId), ["segment-8"]); assert.equal(b.run.track.skips.length, 0);
	assert.equal(b.versions[0].operationId, savedOperation);
	assert.equal(laterSearches, republish ? 2 : 1);
	assert.equal(a.versions[0].arrangement.segments.at(-1).selection.publishRevision, catalogFor(projectA).publishRevision);
	const waitingAt = calls.findIndex(e => e.projectId === projectA && e.status === "waiting");
	assert.ok(calls.slice(waitingAt + 1).some(e => e.projectId === projectB && e.call === "timeline_write_segment"));
	const evidence = { model: "固定回复", chat: a.run.chatId, videos: videos.map(p => ({ videoId: p.videoId, projectId: p.targetProjectId })), answer: accepted[0], independentSegment: { id: "segment-9", queries: laterSearches, writesBeforeAnswer: 7, publicationBeforeAnswer: catalog.publishRevision, publicationAtWrite: catalogFor(projectA).publishRevision }, manuscript: a.run.manuscriptSource, calls, projects: [] };
	for (const [index, result] of results.entries()) {
		const { run, versions, scene } = result;
		assert.equal(versions.length, 1);
		const [v] = versions;
		assert.equal(v.operationId, run.operationId);
		assert.equal(v.segmentElements.length, index ? 9 : 8);
		assert.equal(scene.tracks.main.elements.length, v.segmentElements.length);
		assert.equal(run.track.writes.length, v.segmentElements.length);
		const video = await exportSaved(run.projectId, v);
		evidence.projects.push({ projectId: run.projectId, taskId: run.taskId, operationId: run.operationId, writes: run.track.writes, skips: run.track.skips, video });
	}
	await writeFile(join(evidenceDir, "ac33-21.json"), JSON.stringify(evidence, null, 2) + "\n");
	console.log(JSON.stringify({ evidenceDir, projects: evidence.projects.map(p => ({ projectId: p.projectId, taskId: p.taskId, ...p.video })) }));
}
try {
	const scenario = process.argv.includes("--shared-clue")
		? (await import("./v33-shared-clue.mjs")).verifySharedClue({ page, route, json, send, chatFor, startVideos, evidenceDir, catalog })
		: verify();
	await Promise.race([scenario, failure.promise]);
}
catch (error) {
	console.error("已收到的最后回执", calls.slice(-5), (await page.locator("body").innerText().catch(() => "")).slice(-2800));
	throw error;
} finally { allowLoss.resolve(); aWaiting.resolve(); releaseLater.resolve(); await browser.close(); }
