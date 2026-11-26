// Real Pi/DeepSeek and published kitchen scissors assets. Start an isolated local
// OpenCut with OPENCUT_AD_PI_NEW_TASKS=1 and an isolated clone of the approved material library.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3118";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const read = (path) => fetch(origin + path).then((r) => r.json());
assert.equal((await read("/api/ad-runtime/pi")).enabled, true, "Enable the isolated Pi entrance.");
const settings = await read("/api/ai-settings");
assert.equal(settings.provider, "deepseek", "The isolated service must use its accepted DeepSeek route.");
assert.ok(settings.deepseekSource, "A configured DeepSeek credential is required.");
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const copy = process.env.OPENCUT_AD_LIVE_COPY_PATH
	? (await readFile(process.env.OPENCUT_AD_LIVE_COPY_PATH, "utf8")).trim()
	: "这把厨房剪刀，剪蟹壳也顺手。";
const productName = "瑞士力康磁吸厨房剪刀";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext();
const page = await context.newPage();
page.on("pageerror", (error) => console.error(error.message));
const calls = [];
page.on("request", (request) => {
	const path = new URL(request.url()).pathname;
	if (!path.startsWith("/api/ad-runtime/") || request.method() === "GET") return;
	const data = request.postDataJSON();
	const info = {
		path, method: request.method(), action: data?.action, stage: data?.initialStage,
		status: data?.status, nextStage: data?.nextStage, segment: data?.input?.segment?.id,
	};
	calls.push(info);
	console.log(JSON.stringify(info));
});
page.on("response", async (response) => {
	const path = new URL(response.url()).pathname;
	if (!path.startsWith("/api/ad-runtime/") || response.status() < 400) return;
	const body = await response.json().catch(() => undefined);
	console.log(JSON.stringify({
		path, httpStatus: response.status(),
		error: typeof body?.error === "string" ? body.error : undefined,
	}));
});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click({ timeout: 90_000 });
	await page.waitForURL("**/editor/**");
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill(`做一条${productName}的广告，文案：\n${copy}`);
	await page.getByRole("button", { name: "发送消息", exact: true }).click({ timeout: 90_000 });
	const reply = page.locator('[data-role="assistant"]').last();
	await page.waitForFunction(() => {
		const row = [...document.querySelectorAll('[data-role="assistant"]')].at(-1);
		return row && ["done", "error", "stopped"].includes(row.getAttribute("data-state"));
	}, null, { timeout: 725_000 });
	const text = await reply.innerText();
	const saved = await page.evaluate(async (projectId) => {
		const all = (await indexedDB.databases()).filter(({ name }) => name);
		for (const { name } of all) {
			const db = await new Promise((resolve, reject) => {
				const req = indexedDB.open(name);
				req.onsuccess = () => resolve(req.result);
				req.onerror = () => reject(req.error);
			});
			try {
				if (!db.objectStoreNames.contains("storyboardWrites")) continue;
				const rows = await new Promise((resolve, reject) => {
					const req = db.transaction("storyboardWrites").objectStore("storyboardWrites").getAll();
					req.onsuccess = () => resolve(req.result);
					req.onerror = () => reject(req.error);
				});
				return {
					runs: rows.filter((row) => row?.projectId === projectId && row.operationId && row.chatId).map((run) => ({
						taskId: run.taskId, operationId: run.operationId, executor: run.executor,
						wait: run.workbenchWait, skills: run.prepared?.skills, n4: run.n4SkillVersion,
						selections: run.selections?.map((selection) => ({
							segmentId: selection.segmentId, publishRevision: selection.publishRevision,
							coverage: selection.coverage,
						})),
					})),
					versions: rows.filter((row) => row?.arrangement?.projectId === projectId && row.format === "semantic-cut-v1" && row.number).map((row) => ({
						number: row.number, revision: row.revision, sceneId: row.sceneId, copy: row.arrangement.copy.text,
						pictures: row.segmentElements.flatMap(({ pictures }) => pictures.map(({ source, timeline }) => ({ source, timeline }))),
					})),
				};
			} finally { db.close(); }
		}
		return { runs: [], versions: [] };
	}, projectId);
	console.log(JSON.stringify({ model: settings.chatModel, projectId, text, saved, calls }));
	assert.equal(saved.runs[0]?.executor, "pi");
	assert.equal(saved.versions.length, 1, "No saved Pi video yet; inspect the actual phase and wait receipt.");
	assert.equal(saved.versions[0].copy, copy);
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "查看视频 V1" }).click();
	await page.getByRole("dialog", { name: /视频 V1/ }).waitFor();
	if (process.env.OPENCUT_AD_LIVE_REVERSE === "1") {
		await page.keyboard.press("Escape");
		const play = page.getByRole("button", { name: "播放时间线", exact: true });
		const pause = page.getByRole("button", { name: "暂停时间线", exact: true });
		const time = play.or(pause).locator("..").getByTitle("点击编辑时间");
		const before = await time.innerText();
		await play.click();
		await time.filter({ hasNotText: before }).waitFor();
		if (await pause.isVisible()) await pause.click();
		const rows = page.locator('[data-role="assistant"]');
		const send = async (message) => {
			const count = await rows.count();
			await field.fill(message);
			await page.getByRole("button", { name: "发送消息", exact: true }).click({ timeout: 90_000 });
			await page.waitForFunction((count) => {
				const replies = document.querySelectorAll('[data-role="assistant"]');
				return replies.length > count && ["done", "error", "stopped"].includes(replies[replies.length - 1].getAttribute("data-state"));
			}, count, { timeout: 320_000 });
			const result = await rows.last().innerText();
			console.log(JSON.stringify({ message, result }));
			return result;
		};
		const readSource = await send("查 V1 中剪蟹画面的原片");
		assert.ok(saved.versions[0].pictures.some(({ source }) => readSource.includes(source.sourceName)), "Source query must report an actual V1 source.");
		assert.equal(await page.getByRole("button", { name: "查看视频 V2" }).count(), 0);
		const preview = await send("把剪蟹那段换成一条新的操作特写");
		assert.match(preview, /确认执行方案/);
		assert.equal(await page.getByRole("button", { name: "查看视频 V2" }).count(), 0);
		assert.match(await send("确认执行方案"), /已保存视频 V2/);
		const restore = await send("恢复到 V1");
		if (restore.includes("确认执行方案")) assert.match(await send("确认执行方案"), /已保存视频 V3/);
		else assert.match(restore, /已保存视频 V3/);
		await page.getByRole("button", { name: "查看视频 V3" }).click();
		const version = await page.getByRole("dialog", { name: /视频 V3/ }).innerText();
		assert.ok(saved.versions[0].pictures.every(({ source }) => version.includes(source.sourceName)));
		console.log(JSON.stringify({ inverse: "completed", projectId, originalRevision: saved.versions[0].revision }));
	}
} finally {
	await browser.close();
}
