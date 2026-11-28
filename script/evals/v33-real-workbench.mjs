// Run against an isolated workbench and a clone of the published material library.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
const toolkit = new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url);
const { chromium } = createRequire(toolkit)("playwright-core");
const ffmpeg = fileURLToPath(new URL(".dev/tools/bin/ffmpeg", toolkit));
const ffprobe = fileURLToPath(new URL(".dev/tools/bin/ffprobe", toolkit));
const origin = process.env.OPENCUT_AD_ORIGIN;
const folder = process.env.OPENCUT_V33_EVIDENCE;
assert.equal(new URL(origin).hostname, "127.0.0.1");
assert.ok(folder, "Set OPENCUT_V33_EVIDENCE to the evidence directory.");
await mkdir(folder, { recursive: true });
const prd = await readFile(new URL("../../docs/v3.3/prd.md", import.meta.url), "utf8");
const request = prd.split("#### AC33-12")[1].split("```text\n")[1].split("\n```")[0];
const copy = request.slice(request.indexOf("文案:") + 3);
const approvedEdits = JSON.parse(process.env.OPENCUT_V33_APPROVED_EDITS ?? "[]");
assert.ok(Array.isArray(approvedEdits) && approvedEdits.every((e) => typeof e.segmentId === "string" &&
	typeof e.text === "string" && e.text.trim()), "明确指定获准修改的段及完整替换文字");
function verifyManuscript(run) {
	let expected = copy;
	assert.ok(run.exactOriginalRequest, "实际任务必须来自原整稿");
	for (const [i, change] of (run.revisions ?? []).entries()) {
		assert.deepEqual(approvedEdits[i], { segmentId: change.segmentId, text: change.after }, "已执行的改稿必须逐项有本次授权");
		assert.ok(change.userMessageId && change.before && expected.split(change.before).length === 2, "以唯一原段及用户补答核对改稿范围");
		expected = expected.replace(change.before, () => change.after);
	}
	assert.equal(run.preparedText, expected, "除已授权的整段替换外，原稿须逐字相同");
	return expected;
}
const profile = process.env.OPENCUT_V33_BROWSER_PROFILE;
const resumeProject = process.env.OPENCUT_V33_RESUME_PROJECT;
assert.ok(!resumeProject || (profile && /^[a-f0-9-]{36}$/.test(resumeProject)), "恢复验收需要原项目和持久浏览器资料");
const browser = profile ? await chromium.launchPersistentContext(profile, { channel: "chrome", headless: true, acceptDownloads: true })
	: await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
// Keep a long-running user request alive when a developer edits another worktree module.
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
const evidence = { started: new Date().toISOString(), manuscriptSha256: createHash("sha256").update(copy).digest("hex"), calls: [], errors: [] };
page.on("pageerror", (e) => evidence.errors.push(e.message));
page.on("request", (req) => {
	const path = new URL(req.url()).pathname;
	if (req.method() === "GET" || !path.startsWith("/api/ad-runtime/")) return;
	const data = req.postDataJSON();
	evidence.calls.push({ at: Date.now(), path, stage: data.initialStage, action: data.action, status: data.status, nextStage: data.nextStage });
	console.log(path, data.action ?? data.status ?? data.initialStage ?? "",
		data.status !== "completed" && typeof data.value === "string" ? data.value.slice(0, 400) : "");
});
page.on("requestfailed", (req) => {
	const url = new URL(req.url());
	const path = url.origin === origin ? url.pathname : url.protocol;
	evidence.errors.push(path + " " + req.failure()?.errorText);
	console.log("request failed", path, req.failure()?.errorText);
});
page.on("console", (message) => {
	if (message.type() === "error") console.log("browser", message.text().slice(0, 280));
});
async function records() {
	return page.evaluate(async ({ projectId, manuscript }) => {
		const db = await new Promise((resolve, reject) => {
			const req = indexedDB.open("opencut-ad-storyboards");
			req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
		});
		try {
			if (!db.objectStoreNames.contains("storyboardWrites")) return { runs: [], versions: [] };
			const rows = await new Promise((resolve, reject) => {
				const req = db.transaction("storyboardWrites").objectStore("storyboardWrites").getAll();
				req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
			});
			return { runs: rows.filter((r) => r.projectId === projectId && r.chatId && r.operationId).map((r) => ({
				taskId: r.taskId, chatId: r.chatId, operationId: r.operationId, selectionTraces: r.selectionTraces,
				exactManuscript: r.prepared?.copy?.text === manuscript, exactOriginalRequest: r.request?.copy?.text === manuscript,
				preparedText: r.prepared?.copy?.text, revisions: r.track?.revisions, attempts: r.track?.runs,
				writes: r.track?.writes, tools: r.track?.calls, skipped: r.track?.skips, gap: r.track?.gap, waiting: r.workbenchWait,
			})), versions: rows.filter((r) => r.number && r.arrangement?.projectId === projectId).map((r) => ({
				number: r.number, revision: r.revision, operationId: r.operationId, scene: r.snapshot.scene.name, sceneId: r.sceneId,
				copy: r.arrangement.copy.text, elements: r.segmentElements, duration: r.arrangement.segments.at(-1).timeline.endSec,
				subtitles: r.snapshot.scene.tracks.overlay.flatMap((track) => track.elements.filter((e) => e.ad?.copyRange)
					.map((e) => ({ id: e.id, text: e.params.content }))),
			})) };
		} finally { db.close(); }
	}, { projectId: evidence.projectId, manuscript: copy });
}
try {
	const settings = await page.request.get(origin + "/api/ai-settings").then((r) => r.json());
	evidence.model = { provider: settings.provider, chatModel: settings.chatModel, mediaModel: settings.mediaModel };
	const requestedModel = process.env.OPENCUT_V33_EXPECT_MODEL;
	if (requestedModel) {
		assert.equal(evidence.model.chatModel, requestedModel);
		assert.equal(evidence.model.mediaModel, requestedModel);
	}
	await page.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	if (resumeProject) await page.goto(origin + "/editor/" + resumeProject, { waitUntil: "domcontentloaded" });
	else {
		await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: "创建第一个项目" }).click({ timeout: 90000 });
	}
	await page.waitForURL("**/editor/**");
	evidence.projectId = new URL(page.url()).pathname.split("/").at(-1);
	const get = (path) => page.request.get(origin + path).then((r) => r.json());
	const catalog = await get("/api/ad-library/catalog?projectId=" + evidence.projectId);
	const product = catalog.products?.find((p) => p.name.includes("磁吸厨房剪刀"));
	assert.ok(product, "验收项目未找到瑞士力康磁吸厨房剪刀档案");
	evidence.product = { id: product.id, name: product.name };
	evidence.publishedClips = catalog.clips?.filter((c) => c.productId === product.id && c.publishRevision).length;
	assert.ok(evidence.publishedClips > 0, "当前 SKU 尚无已发布的实拍素材");
	if (resumeProject) {
		const previous = await records();
		const [run] = previous.runs;
		assert.equal(previous.runs.length, 1, "应续接此项目的唯一原制作任务");
		verifyManuscript(run);
		evidence.resumedOperation = run.operationId;
		if (previous.versions.length) {
			assert.equal(previous.versions.length, 1, "验收只续接此制作任务首次生成的版本");
			evidence.reopenedVersion = previous.versions[0].revision;
		} else if (!evidence.calls.some((entry) => entry.path === "/api/ad-runtime/pi")) {
			const confirm = run.waiting?.reason === "authorization" && process.env.OPENCUT_V33_CONFIRM_GENERATION === "1";
			const edit = approvedEdits[run.revisions?.length ?? 0];
			let button;
			if (run.gap) {
				assert.equal(run.waiting?.reason, "footage");
				if (edit && run.gap.segmentId === edit.segmentId) {
					await page.getByLabel("该段替换文案").fill(edit.text);
					button = "改稿后重查";
					evidence.approvedEdit = edit;
				} else {
					assert.equal(run.gap.segmentId, process.env.OPENCUT_V33_RECHECK_SEGMENT, "该段需要用户补答或已指定的原素材重查");
					await page.getByLabel("给剪辑 Agent 发消息").fill("继续查片");
					button = "发送消息";
					evidence.recheckedSegment = run.gap.segmentId;
				}
			} else {
				const lastReceipt = run.tools?.at(-1);
				const interrupted = !run.waiting && lastReceipt?.status === "completed" &&
					["search", "write", "save", "verify"].includes(lastReceipt.nextStage);
				assert.ok(run.waiting?.reason === "index-or-frames" || interrupted || confirm, "时长等产品选择需用户明确补答");
				evidence.confirmedGeneration = confirm;
				button = confirm ? "确认生成" : "继续制作";
			}
			await Promise.all([
				page.waitForRequest((req) => req.method() === "POST" && new URL(req.url()).pathname === "/api/ad-runtime/pi", { timeout: 30000 }),
				page.getByRole("button", { name: button, exact: true }).click({ timeout: 30000 }),
			]);
		}
	} else {
		const field = page.getByLabel("给剪辑 Agent 发消息");
		await field.fill(request);
		await page.getByRole("button", { name: "发送消息", exact: true }).click();
	}
	console.log("editor", page.url());
	await page.waitForFunction(() => {
		const row = [...document.querySelectorAll('[data-role="assistant"]')].at(-1);
		return row && !row.querySelector(".ad-chat-run") && ["done", "error", "stopped"].includes(row.getAttribute("data-state"));
	}, null, { timeout: 1250000 });
	evidence.reply = await page.locator('[data-role="assistant"]').last().innerText();
	evidence.saved = await records();
	const finalRun = evidence.saved.runs[0];
	const finalCopy = verifyManuscript(finalRun);
	evidence.verifiedCopySha256 = createHash("sha256").update(finalCopy).digest("hex");
	const version = evidence.saved.versions[0];
	assert.ok(version, "对话尚未生成已保存的版本");
	assert.equal(finalRun.revisions?.length ?? 0, approvedEdits.length);
	assert.equal(version.copy, finalCopy);
	const subtitles = new Map(version.subtitles.map((caption) => [caption.id, caption.text]));
	for (const segment of version.elements) {
		assert.ok(segment.pictures.length, "片段需要有实际视频元素");
		for (const { source } of segment.pictures) {
			assert.ok(source.sourceName && source.assetId && source.sourceFingerprint && source.sourceOut > source.sourceIn);
		}
		for (const { elementId, range } of segment.subtitles)
			assert.equal(subtitles.get(elementId), finalCopy.slice(range.start, range.end));
	}
	assert.ok(subtitles.size, "时间线应有可见字幕");
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "查看视频 V" + version.number }).click();
	await page.getByRole("dialog", { name: /视频 V/ }).waitFor();
	await page.keyboard.press("Escape");
	const play = page.getByRole("button", { name: "播放时间线", exact: true });
	const pause = page.getByRole("button", { name: "暂停时间线", exact: true });
	const time = play.or(pause).locator("..").getByTitle("点击编辑时间");
	const start = await time.innerText();
	await play.click();
	await time.filter({ hasNotText: start }).waitFor();
	await pause.click();
	await page.getByRole("button", { name: "导出", exact: true }).click();
	await page.getByText(version.scene + " · 剪辑版本 " + version.revision).waitFor();
	const downloading = page.waitForEvent("download", { timeout: 300000 });
	await page.getByRole("button", { name: "确认版本并导出", exact: true }).click();
	const file = await downloading;
	const path = resolve(folder, "AC33-12.mp4");
	await file.saveAs(path);
	const probe = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], { encoding: "utf8" }));
	assert.ok(probe.streams.some((s) => s.codec_type === "video"));
	assert.ok(Math.abs(Number(probe.format.duration) - version.duration) < 0.25);
	execFileSync(ffmpeg, ["-v", "error", "-xerror", "-i", path, "-f", "null", "-"]);
	evidence.frames = [];
	for (const i of new Set([0, Math.floor(version.elements.length / 2), version.elements.length - 1])) {
		const caption = version.elements[i].subtitles[0];
		assert.ok(caption, "需要核对该段的字幕抽帧");
		const at = (caption.timeline.startSec + caption.timeline.endSec) / 2;
		const png = resolve(folder, "AC33-12-frame-" + i + ".png");
		execFileSync(ffmpeg, ["-y", "-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1", "-vf", "scale=360:-2", png]);
		evidence.frames.push({ at, expectedText: subtitles.get(caption.elementId), file: png });
	}
	evidence.export = { path, seconds: probe.format.duration, bytes: probe.format.size, revision: version.revision };
} catch (error) {
	evidence.blocked = error.message;
	if (evidence.projectId && !evidence.reply)
		evidence.reply = await page.locator('[data-role="assistant"]').last().innerText({ timeout: 1000 }).catch(() => undefined);
	if (evidence.projectId && !evidence.saved) evidence.saved = await records().catch(() => undefined);
	process.exitCode = 1;
} finally {
	evidence.finished = new Date().toISOString();
	await writeFile(join(folder, "AC33-12.json"), JSON.stringify(evidence, null, 2));
	console.log(evidence.export ?? evidence.blocked, evidence.reply ?? "");
	await browser.close();
}
