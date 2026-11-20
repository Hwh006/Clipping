// Full acceptance against an isolated live Classic server and its real media/model providers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setupLiveMediaProject } from "./ad-media-live-setup.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const mediaBin = resolve(
	root,
	"../OpenFilm-Ads/packages/openfilm/.dev/tools/bin",
);
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3118";
const home = process.env.OPENCUT_AD_HOME,
	sourceDir = process.env.OPENCUT_V02_SOURCE_DIR;
assert.ok(
	home && sourceDir,
	"需设置与隔离服务相同的 OPENCUT_AD_HOME，及 OPENCUT_V02_SOURCE_DIR",
);
const evidence =
	process.env.OPENCUT_V02_E2E_EVIDENCE ??
	join(root, "docs/v0.2/evidence/editor-e2e");
const { chromium } = createRequire(
	resolve(root, "../OpenFilm-Ads/packages/openfilm/package.json"),
)("playwright-core");
const context = await chromium.launchPersistentContext(
	join(home, "e2e-browser-profile"),
	{
		channel: "chrome",
		headless: true,
		viewport: { width: 1500, height: 960 },
		acceptDownloads: true,
	},
);
const trace = { origin, steps: [], modelResponses: [] };
const append = (name, details) => {
	trace.steps.push({ name, ...details });
	console.log(name, JSON.stringify(details));
};
try {
	const page = await context.newPage();
	page.on("response", (res) => {
		if (new URL(res.url()).pathname === "/api/ad-script") {
			const input = res.request().postDataJSON();
			trace.modelResponses.push({ action: input.action, status: res.status() });
		}
	});
	const setupFile = join(home, "e2e-editor-project.json");
	let setup = await readFile(setupFile, "utf8")
		.then(JSON.parse)
		.catch(() => undefined);
	if (!setup) {
		const { projectId, product, sku, original, job, clip } =
			await setupLiveMediaProject({
				page,
				origin,
				home,
				sourceDir,
				resumeProjectId: process.env.OPENCUT_V02_RESUME_PROJECT,
				resumeJobRef: process.env.OPENCUT_V02_RESUME_JOB,
			});
		setup = { projectId, product, sku, original, job, clip };
		await writeFile(setupFile, JSON.stringify(setup));
	}
	const { projectId, product, sku, original, job, clip } = setup;
	append("published", {
		projectId,
		productId: product.productId,
		skuId: sku.skuId,
		assetId: original.assetId,
		publishedRunId: job.runId,
		clipId: clip.segmentId,
		range: [clip.sourceInSec, clip.sourceOutSec],
	});
	await page.keyboard.press("Escape");
	await page.goto(origin + "/editor/" + projectId, {
		waitUntil: "domcontentloaded",
	});
	await page.getByLabel("对话引擎").selectOption("codex");
	async function send(message, expected) {
		const messages = page.locator('[data-role="assistant"]');
		const i = await messages.count();
		const box = page.getByLabel("给剪辑 Agent 发消息");
		await box.fill(message);
		await box.press("Enter");
		const next = messages.nth(i);
		await next.waitFor({ timeout: 15000 });
		await page.waitForFunction(
			({ i }) =>
				["done", "error", "stopped"].includes(
					document
						.querySelectorAll('[data-role="assistant"]')
						[i]?.getAttribute("data-state"),
				),
			{ i },
			{ timeout: 240000 },
		);
		const reply = await next.innerText();
		assert.match(reply, expected);
	}
	async function rows(db, store) {
		return page.evaluate(
			({ db, store }) =>
				new Promise((resolve, reject) => {
					const open = indexedDB.open(db);
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const database = open.result;
						const request = database
							.transaction(store)
							.objectStore(store)
							.getAll();
						request.onsuccess = () => {
							database.close();
							resolve(request.result);
						};
						request.onerror = () => reject(request.error);
					};
				}),
			{ db, store },
		);
	}
	async function draft() {
		return (await rows("opencut-ad-storyboards", "tasks")).find(
			(row) => row.projectId === projectId,
		);
	}
	const category =
		clip.tags.find((tag) => tag.startsWith("展示对象/")) ?? clip.tags[0];
	const visual = category?.split("/").at(-1) || "剪刀外观";
	const duration = Math.max(
		0.2,
		Math.min(2, Math.floor(10 * (clip.sourceOutSec - clip.sourceInSec)) / 10),
	);
	const query =
		"请按已有两镜脚本起草" +
		product.name +
		" " +
		sku.name +
		"的广告分镜，侧重外观展示，主推" +
		visual +
		"。\n0–" +
		duration +
		"s 画面：" +
		visual +
		"；字幕：剪刀展示；标签：" +
		category +
		"\n" +
		duration +
		"–" +
		duration * 2 +
		"s 画面：" +
		visual +
		"；字幕：颜色细节；标签：" +
		category;
	await send(query, /已新建脚本/);
	const first = await draft();
	assert.equal(first.shots.length, 2);
	assert.ok(first.shots[1].candidateIds.includes(clip.segmentId));
	append("draft", {
		draftId: first.id,
		revision: first.revision,
		method: first.method,
		shots: first.shots.map((s) => ({
			id: s.id,
			query: s.search?.queryId,
			candidates: s.candidateIds,
		})),
	});
	await send("把第一镜字幕改成『外观展示』", /改稿已保存|已保存|已改为/);
	const second = await draft();
	assert.equal(second.revision, first.revision + 1);
	assert.equal(second.shots[0].subtitle, "外观展示");
	await send("把第二镜字幕改成『看看配色』", /改稿已保存|已保存|已改为/);
	const third = await draft();
	assert.equal(third.revision, second.revision + 1);
	assert.equal(third.shots[1].subtitle, "看看配色");
	append("amendments", {
		revisions: [second.revision, third.revision],
		subtitles: third.shots.map((s) => s.subtitle),
	});
	await page
		.getByRole("button", { name: "查看分镜脚本", exact: true })
		.last()
		.click();
	const dialog = page.getByRole("dialog", { name: "分镜脚本" });
	await dialog.getByRole("button", { name: "生成", exact: true }).click();
	await dialog.waitFor({ state: "hidden", timeout: 60000 });
	const cut = await draft();
	assert.equal(cut.initial.shots[1].subtitle, "看看配色");
	assert.equal(cut.receipt.shots[1].subtitles[0].text, "看看配色");
	await send("把第二镜字幕改成『用后冲洗』", /字幕已改为「用后冲洗」/);
	const final = await draft();
	assert.notEqual(final.receipt.revision, cut.receipt.revision);
	assert.equal(final.receipt.shots[1].subtitles[0].text, "用后冲洗");
	assert.deepEqual(
		final.receipt.shots.map((s) => s.segments),
		cut.receipt.shots.map((s) => s.segments),
	);
	append("generated-and-edited", {
		sceneId: cut.sceneId,
		generatedRevision: cut.receipt.revision,
		finalRevision: final.receipt.revision,
		shots: final.receipt.shots,
	});
	await page.getByRole("button", { name: "导出", exact: true }).click();
	const pending = page.waitForEvent("download", { timeout: 150000 });
	await page
		.getByRole("button", { name: "确认版本并导出", exact: true })
		.click();
	const download = await pending;
	await mkdir(evidence, { recursive: true });
	const path = join(evidence, download.suggestedFilename());
	await download.saveAs(path);
	const file = await readFile(path);
	const checksum = createHash("sha256").update(file).digest("hex");
	const probe = JSON.parse(
		execFileSync(
			join(mediaBin, "ffprobe"),
			[
				"-v",
				"error",
				"-of",
				"json",
				"-show_entries",
				"format=duration:stream=codec_name,width,height",
				path,
			],
			{ encoding: "utf8" },
		),
	);
	assert.ok(probe.streams.some((s) => s.width > 0 && s.height > 0));
	execFileSync(join(mediaBin, "ffmpeg"), [
		"-v",
		"error",
		"-i",
		path,
		"-map",
		"0:v:0",
		"-f",
		"null",
		"-",
	]);
	const jobs = await rows("opencut-confirmed-ad-exports", "jobs");
	const exported = jobs.find(
		(j) => j.scope[0] === projectId && j.scope[1] === cut.sceneId,
	);
	assert.equal(exported.state, "rendered");
	assert.equal(exported.revision, final.receipt.revision);
	append("export", {
		file: download.suggestedFilename(),
		bytes: file.length,
		sha256: checksum,
		probe,
		jobId: exported.id,
		snapshotRevision: exported.revision,
	});
	trace.status = "passed";
} catch (error) {
	trace.status = "failed";
	trace.error = String(error);
	throw error;
} finally {
	await mkdir(evidence, { recursive: true });
	await writeFile(
		join(evidence, "result.json"),
		JSON.stringify(trace, null, 2) + "\n",
	);
	await context.close();
}
