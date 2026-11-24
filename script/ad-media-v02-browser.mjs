// Start the Classic development server first. All library reads/writes below are routed to a fresh local library.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
	mkdtemp,
	mkdir,
	readFile,
	rm,
	writeFile,
	copyFile,
	cp,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { initializeHome } from "./ad-library/seed.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const toolkit = resolve(root, "../OpenFilm-Ads/packages/openfilm");
const sourceDir = process.env.OPENCUT_V02_SOURCE_DIR;
if (!sourceDir)
	throw Error(
		"OPENCUT_V02_SOURCE_DIR must point to the kitchen scissors fixture’s 剪辑项目/assets directory",
	);
const evidence = join(root, "docs/v0.2/evidence/media");
const output = process.env.OPENCUT_V02_MEDIA_EVIDENCE || evidence;
const origin = process.env.OPENCUT_AD_ORIGIN || "http://127.0.0.1:3101";
const scratch = await mkdtemp(join(tmpdir(), "classic-v02-media-browser-"));
const home = process.env.OPENCUT_V02_RETAIN_LIBRARY || join(scratch, "library");
if (process.env.OPENCUT_V02_RETAIN_LIBRARY && existsSync(home))
	throw Error("Retained library must use a fresh path");
const tools = join(toolkit, ".dev/tools/bin");
process.env.PATH = tools + ":" + process.env.PATH;
process.env.OPENCUT_AD_HOME = home;
const { chromium } = createRequire(join(toolkit, "package.json"))(
	"playwright-core",
);
const prepared = process.env.OPENCUT_V02_VERIFIED_HOME;
if (prepared)
	await cp(prepared, home, {
		recursive: true,
		force: false,
		errorOnExist: true,
	});
const { projectId } = await initializeHome(home, scratch, false);
const project = { id: projectId, path: join(home, "media") };
const { openCatalog } = await import(
	pathToFileURL(join(toolkit, "studio/server/ad/catalog.mjs"))
);
const { createMediaService } = await import(
	pathToFileURL(join(toolkit, "studio/server/ad/media.mjs"))
);
const catalog = openCatalog(home);
const media = createMediaService(catalog, {
	analyze: async ({ asset }) =>
		JSON.parse(
			await readFile(
				join(
					evidence,
					asset.filename === "crossing.mp4"
						? "boundaries/verified-action.json"
						: asset.filename.replace(".mp4", ".json"),
				),
				"utf8",
			),
		),
});
let browser;
try {
	const product = prepared
		? catalog.listProducts()[0]
		: catalog.saveProduct({
				name: "厨房剪刀",
				uses: "厨房",
				functions: "剪切",
				problemsSolved: "处理食材",
				sellingPoints: "承重 100 公斤",
			});
	const sku = prepared
		? product.skus[0]
		: catalog.saveSku({
				name: "实拍规格",
				productId: product.productId,
			});
	await media.execute(project, "saveMediaProfile", {
		providerRef: "openai",
		modelId: "gpt-5.6-luna",
		acceptedMediaTypes: ["image", "video"],
	});
	const seeds = {};
	for (const name of ["crossing", "display"]) {
		if (prepared) {
			const all = await media.execute(project, "listAssets");
			seeds[name] = all.assets.find(
				(a) => a.filename === name + ".mp4" && a.publishedRunId,
			);
			assert.ok(seeds[name]);
			continue;
		}
		const file = join(project.path, "assets", name + ".mp4");
		if (name === "crossing")
			execFileSync("ffmpeg", [
				"-v",
				"error",
				"-ss",
				"4.75",
				"-i",
				join(sourceDir, "使用/IMG_1880.MOV"),
				"-t",
				"7.25",
				"-an",
				"-vf",
				"scale=480:-2",
				"-c:v",
				"libx264",
				"-preset",
				"veryfast",
				file,
			]);
		else await copyFile(join(sourceDir, "展示/IMG_5707.MP4"), file);
		const a = await media.execute(project, "registerAsset", {
			mediaRef: "assets/" + name + ".mp4",
			uploadCategory: name === "display" ? "产品展示" : "操作演示",
		});
		const job = await media.execute(project, "bindAsset", {
			assetId: a.assetId,
			skuId: sku.skuId,
			requestId: name,
			expectedBindingRevision: 0,
		});
		for (let i = 0; i < 3600; i++) {
			const status = await media.execute(project, "job_status", job);
			if (status.published) break;
			assert.notEqual(status.status, "failed", status.error);
			await delay(50);
		}
		const asset = await media.execute(project, "getAsset", a);
		assert.ok(asset.publishedRunId);
		seeds[name] = asset;
	}
	const { handle } = await import("./ad-library/local-library.mjs");
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const ctx = await browser.newContext({
		viewport: { width: 1500, height: 1000 },
	});
	await ctx.route("**/api/ad-library/**", async (route) => {
		const req = route.request(),
			url = new URL(req.url()),
			headers = { ...req.headers(), host: url.host };
		const request = new Request(url, {
			method: req.method(),
			headers,
			body: req.postDataBuffer() || undefined,
		});
		const res = await handle(
			request,
			url.pathname.slice("/api/ad-library/".length).split("/"),
		);
		await route.fulfill({
			status: res.status,
			headers: Object.fromEntries(res.headers),
			body: Buffer.from(await res.arrayBuffer()),
		});
	});
	await ctx.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const page = await ctx.newPage();
	page.on("pageerror", (error) =>
		console.error("Browser error:", error.message),
	);
	page.setDefaultTimeout(45000);
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	await page.getByRole("button", { name: "媒体", exact: true }).click();
	const editorProject = new URL(page.url()).pathname.split("/").pop();
	await mkdir(output, { recursive: true });
	const more = page.getByRole("button", { name: "更多媒体操作" });
	const list = page.getByRole("listbox", { name: "素材", exact: true });
	const detail = page.getByRole("region", { name: "素材详情" });
	const categories = page.getByRole("tablist", { name: "素材分类" });
	const categoryTab = (name) => categories.getByRole("tab", { name, exact: true });
	const mediaCard = (name) => list.getByRole("option", { name, exact: true });
	assert.deepEqual(await categories.getByRole("tab").allTextContents(), [
		"全部", "操作演示", "产品展示",
	]);
	assert.equal(await categoryTab("全部").getAttribute("aria-selected"), "true");
	const source = seeds.crossing.segments.find(
		(s) => s.sourceInSec < 4 && s.sourceOutSec > 4,
	);
	assert.ok(source, "the published cut crosses four seconds");
	const results = {};
	async function play(name) {
		const player = page.getByRole("dialog").locator("video");
		await player.waitFor();
		await player.evaluate((v) => v.play());
		await page.waitForFunction(() =>
			Array.from(document.querySelectorAll("[role=dialog] video")).some(
				(v) => v.readyState >= 2 && v.videoWidth > 0 && v.currentTime > 0.25,
			),
		);
		const data = await player.evaluate((v) => ({
			time: v.currentTime,
			width: v.videoWidth,
			height: v.videoHeight,
		}));
		await player.evaluate((v) => v.pause());
		await page.screenshot({ path: join(output, name + "-play.png") });
		await page.keyboard.press("Escape");
		return data;
	}
	for (const name of ["操作演示", "产品展示"]) {
		await more.click();
		const [chooser] = await Promise.all([
			page.waitForEvent("filechooser"),
			page.getByRole("menuitem", { name: "上传" + name }).click(),
		]);
		await chooser.setFiles({
			name: name + ".mp4",
			mimeType: "video/mp4",
			buffer: await readFile(
				join(root, "verification/ad-workbench/kitchen-scissors.mp4"),
			),
		});
		await Promise.all([
			page.waitForResponse((response) => {
				const url = new URL(response.url());
				return (
					url.pathname.endsWith("/upload") &&
					url.searchParams.get("uploadCategory") === name &&
					response.ok()
				);
			}),
			page
				.getByRole("dialog", { name: "导入媒体" })
				.getByRole("button", { name: "导入媒体" })
				.click(),
		]);
	}
	for (const a of (await media.execute(project, "listAssets")).assets.filter(
		(a) => a.filename.includes("演示") || a.filename.includes("展示"),
	)) {
		assert.equal(a.boundSkuId, null);
		assert.equal(a.latestRunId, null);
	}
	const display = seeds.display;
	assert.ok(display.segments.length >= 2);
	for (const category of ["操作演示", "产品展示"]) {
		await categoryTab(category).click();
		await mediaCard(category + ".mp4").waitFor();
		const other = category === "操作演示" ? "产品展示" : "操作演示";
		assert.equal(await mediaCard(other + ".mp4").count(), 0);
		assert.equal(await mediaCard("crossing.mp4").count(), category === "操作演示" ? 1 : 0);
		assert.equal(await mediaCard("display.mp4").count(), category === "产品展示" ? 1 : 0);
		if (category === "产品展示") {
			await mediaCard("display.mp4").click();
			assert.ok(display.segments.every((segment) => segment.category === category));
			await detail.getByText(display.segments[0].description, { exact: true }).waitFor();
			assert.equal(await detail.getByRole("listitem").count(), display.segments.length);
		}
	}
	await categoryTab("全部").click();
	for (const filename of ["crossing.mp4", "display.mp4", "操作演示.mp4", "产品展示.mp4"]) {
		await mediaCard(filename).waitFor();
	}
	await mediaCard("display.mp4").click();
	await detail.getByText(display.segments[0].description, { exact: true }).waitFor();
	await detail.getByText(display.description, { exact: true }).first().waitFor();
	const detailFields = await detail.locator(":scope > dl dt").allTextContents();
	for (const name of ["视频类型", "所属商品", "商品规格", "视频描述"]) {
		assert.ok(detailFields.includes(name));
	}
	for (const segment of display.segments) {
		const card = detail.getByRole("listitem").filter({ hasText: segment.description });
		assert.ok((await card.textContent()).includes(
			segment.sourceInSec.toFixed(2) + "–" + segment.sourceOutSec.toFixed(2) + " 秒",
		));
		const tags = await card.locator("dl > div").evaluateAll((fields) =>
			fields.flatMap((field) => Array.from(field.querySelectorAll("dd > div > div"),
				(badge) => field.querySelector("dt").textContent + "/" + badge.textContent)),
		);
		assert.deepEqual(tags.sort(), [...segment.tags].sort());
	}
	await list.getByRole("option", { name: "crossing.mp4", exact: true }).click();
	await detail.getByText(source.description, { exact: true }).waitFor();
	assert.equal(await detail.getByText("定位原片", { exact: true }).count(), 0);
	assert.equal(
		await detail
			.locator("select")
			.filter({ has: page.getByRole("option", { name: "动作开场" }) })
			.count(),
		0,
	);
	await page.screenshot({ path: join(output, "detail-entry.png") });
	await detail
		.getByRole("listitem")
		.filter({ hasText: source.description })
		.getByRole("button", { name: "播放短片" })
		.click();
	results.detail = await play("detail");
	await detail
		.getByRole("listitem")
		.filter({ hasText: source.description })
		.getByRole("button", { name: "添加片段到时间线" })
		.click();
	await page.getByText("片段已添加到时间线", { exact: true }).waitFor();
	assert.equal(await mediaCard(source.description + ".mp4").count(), 0);
	assert.equal(await mediaCard("crossing.mp4").count(), 1);
	await more.click();
	await page.getByRole("menuitem", { name: "查找片段" }).click();
	const search = page.getByRole("tabpanel", { name: "查找片段" });
	await search.getByLabel("商品规格").selectOption(sku.skuId);
	await search.getByLabel("画面要求").fill("西兰花");
	await search.getByRole("button", { name: "查找片段" }).click();
	await search.getByText(source.description, { exact: true }).waitFor();
	await page.screenshot({ path: join(output, "search-entry.png") });
	await search
		.getByRole("listitem")
		.filter({ hasText: source.description })
		.getByRole("button", { name: "播放短片" })
		.click();
	results.search = await play("search");
	await page.reload();
	await mediaCard("crossing.mp4").waitFor();
	assert.equal(await mediaCard(source.description + ".mp4").count(), 0);
	await mediaCard("crossing.mp4").click();
	await detail.getByText(source.description, { exact: true }).waitFor();
	const persisted = await page.evaluate(async (id) => {
		const db = await new Promise((ok, fail) => {
			const r = indexedDB.open("video-editor-media-" + id);
			r.onsuccess = () => ok(r.result);
			r.onerror = () => fail(r.error);
		});
		return await new Promise((ok, fail) => {
			const r = db
				.transaction("media-metadata")
				.objectStore("media-metadata")
				.getAll();
			r.onsuccess = () => {
				ok(r.result.map(({ id, adSource }) => ({ id, adSource })));
				db.close();
			};
			r.onerror = () => fail(r.error);
		});
	}, editorProject);
	const mediaAsset = persisted.find((a) => a.adSource?.clipId === source.segmentId);
	assert.ok(mediaAsset);
	const { adSource: imported } = mediaAsset;
	assert.deepEqual(
		[
			imported.sourceAssetId,
			imported.skuId,
			imported.sourceIn,
			imported.sourceOut,
		],
		[
			source.sourceAssetId,
			source.skuId,
			source.sourceInSec,
			source.sourceOutSec,
		],
	);
	assert.ok(imported.key.includes(encodeURIComponent(source.previewRef)));
	const timelineVideoIds = await page.evaluate((id) => new Promise((ok, fail) => {
		const request = indexedDB.open("video-editor-projects");
		request.onerror = () => fail(request.error);
		request.onsuccess = () => {
			const db = request.result;
			const project = db.transaction("projects").objectStore("projects").get(id);
			project.onerror = () => fail(project.error);
			project.onsuccess = () => {
				ok(project.result.scenes.flatMap(({ tracks }) =>
					[tracks.main, ...tracks.overlay].flatMap(({ elements }) =>
						elements.filter(({ type }) => type === "video").map(({ mediaId }) => mediaId),
					),
				));
				db.close();
			};
		};
	}), editorProject);
	assert.ok(timelineVideoIds.includes(mediaAsset.id));
	const command = async (id, name, body) => {
		const q = new URL("/api/ad-library/command/" + name, origin);
		q.searchParams.set("projectId", id);
		const response = await handle(
			new Request(q, {
				method: "POST",
				headers: { host: q.host, "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			["command", name],
		);
		return { status: response.status, body: await response.json() };
	};
	const criteria = {
		targetSkuId: sku.skuId,
		criteria: { category: "产品展示" },
	};
	const matched = (await command(editorProject, "find_clips", criteria)).body;
	assert.equal(
		matched.matches.filter((c) => c.assetId === display.assetId).length,
		seeds.display.segments.filter((c) => c.category === "产品展示").length,
	);
	await command("excluded-project", "setProjectAssetsExcluded", {
		assetIds: [display.assetId],
		excluded: true,
	});
	const excluded = (await command("excluded-project", "find_clips", criteria))
		.body;
	assert.equal(
		excluded.matches.filter((c) => c.assetId === display.assetId).length,
		0,
	);
	assert.ok(!JSON.stringify(excluded.coverage).includes(display.assetId));
	assert.equal(
		(
			await command("excluded-project", "clip_inspect", {
				skuId: sku.skuId,
				clipId: matched.matches.find((c) => c.assetId === display.assetId)
					.clipId,
			})
		).status,
		404,
	);
	// Force a permanent local configuration error for this UI branch, so the retry cannot reach a provider.
	catalog.db
		.prepare("UPDATE ad_profile SET profile=? WHERE projectId=?")
		.run("{}", project.id);
	await command(editorProject, "saveSku", {
		...sku,
		description: "用于厨房剪切的新规格说明",
		expectedRevision: sku.revision,
	});
	await page.getByRole("button", { name: "商品管理", exact: true }).click();
	await page.getByRole("tab", { name: "商品规格" }).click();
	const affectedButton = page.getByRole("button", { name: /受影响原片/ });
	await affectedButton.click();
	const confirm = page.getByRole("dialog", { name: "重新解析受影响原片" });
	await confirm.getByText(/2 条原片/).waitFor();
	assert.equal(
		(await media.execute(project, "getAsset", seeds.crossing)).latestRunId,
		seeds.crossing.latestRunId,
	);
	await page.screenshot({ path: join(output, "affected.png") });
	await confirm.getByRole("button", { name: "确认重新解析" }).click();
	await confirm.waitFor({ state: "hidden" });
	await page.getByRole("button", { name: "媒体", exact: true }).click();
	await list.getByRole("option", { name: "crossing.mp4", exact: true }).click();
	await detail.getByRole("button", { name: "查看解析失败原因" }).click();
	await detail.getByRole("alert").waitFor();
	const firstFail = await media.execute(project, "getAsset", seeds.crossing);
	assert.equal(firstFail.errorCode, "PROFILE_INVALID");
	assert.equal(firstFail.publishedRunId, seeds.crossing.publishedRunId);
	const [retry] = await Promise.all([
		page.waitForResponse((r) => r.url().includes("/command/process_footage")),
		detail.getByRole("button", { name: "重新解析", exact: true }).click(),
	]);
	const retryJob = await retry.json();
	assert.notEqual(retryJob.jobRef, firstFail.latestRunId);
	await page.screenshot({ path: join(output, "retry.png") });
	// Hold list refreshes after one new upload. Binding must use its saved receipt even with the previous list on screen.
	const staleCatalog = (await command(editorProject, "listAssets", {})).body;
	let uploads = 0,
		lookedUp = false;
	const raceName = "正在刷新时绑定.mp4";
	await page.route("**/command/listAssets?**", (route) =>
		route.fulfill({ json: staleCatalog }),
	);
	page.on("request", (req) => {
		const url = new URL(req.url());
		if (
			url.pathname.endsWith("/upload") &&
			url.searchParams.get("name") === raceName
		)
			uploads++;
		if (url.pathname.endsWith("/command/getAsset")) lookedUp = true;
	});
	await more.click();
	const [raceChooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "上传操作演示" }).click(),
	]);
	await raceChooser.setFiles({
		name: raceName,
		mimeType: "video/mp4",
		buffer: await readFile(
			join(root, "verification/ad-workbench/kitchen-scissors.mp4"),
		),
	});
	const [uploadResponse] = await Promise.all([
		page.waitForResponse((r) => r.url().includes("/upload?")),
		page
			.getByRole("dialog", { name: "导入媒体" })
			.getByRole("button", { name: "导入媒体" })
			.click(),
	]);
	const uploaded = await uploadResponse.json();
	await detail.getByLabel("绑定规格").selectOption(sku.skuId);
	const [bindResponse] = await Promise.all([
		page.waitForResponse((r) => r.url().includes("/command/bindAsset")),
		detail.getByRole("button", { name: "绑定并解析" }).click(),
	]);
	const job = await bindResponse.json();
	assert.equal(job.assetId, uploaded.assetId);
	assert.equal(job.bindingRevision, 1);
	assert.equal(job.skuId, sku.skuId);
	assert.equal(uploads, 1);
	assert.equal(lookedUp, true);
	const afterBind = (
		await command(editorProject, "listAssets", {})
	).body.assets.filter((a) => a.filename === raceName);
	assert.equal(afterBind.length, 1);
	assert.equal(afterBind[0].uploadCategory, "操作演示");
	assert.equal(afterBind[0].boundSkuId, sku.skuId);
	await writeFile(
		join(output, "binding-race.json"),
		JSON.stringify(
			{
				originalId: uploaded.assetId,
				jobRef: job.jobRef,
				boundId: job.assetId,
				bindingRevision: job.bindingRevision,
				skuId: job.skuId,
				uploadCount: uploads,
				registeredCount: afterBind.length,
				uploadCategory: afterBind[0].uploadCategory,
				lookedUp,
			},
			null,
			2,
		) + "\n",
	);
	await writeFile(
		join(output, "browser.json"),
		JSON.stringify(
			{
				project: editorProject,
				model: "gpt-5.6-luna",
				playback: results,
				affectedCount: 2,
				retryJob: retryJob.jobRef,
				source,
				imported,
				actualDisplay: matched.matches.map((c) => ({
					assetId: c.assetId,
					clipId: c.clipId,
					category: c.category,
					sourceIn: c.sourceIn,
					sourceOut: c.sourceOut,
				})),
				excludedStatus: excluded.outcome,
			},
			null,
			2,
		),
	);
	await page.unroute("**/command/listAssets?**");
	await page.reload();
	const crossing = mediaCard("crossing.mp4");
	const otherProject = await page.evaluate(async ({ projectId, mediaId }) => {
		const open = (name, store) => new Promise((resolve, reject) => {
			const request = indexedDB.open(name, 1);
			request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: "id" });
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const another = crypto.randomUUID();
		const projects = await open("video-editor-projects", "projects");
		const media = await open("video-editor-media-" + projectId, "media-metadata");
		const get = (db, store, id) => new Promise((resolve, reject) => {
			const request = db.transaction(store).objectStore(store).get(id);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const put = (db, store, value) => new Promise((resolve, reject) => {
			const tx = db.transaction(store, "readwrite");
			tx.objectStore(store).put(value);
			tx.oncomplete = resolve;
			tx.onabort = () => reject(tx.error);
		});
		const saved = await get(projects, "projects", projectId);
		const details = await get(media, "media-metadata", mediaId);
		const copied = await open("video-editor-media-" + another, "media-metadata");
		await put(copied, "media-metadata", details);
		const root = await navigator.storage.getDirectory();
		const from = await root.getDirectoryHandle("media-files-" + projectId);
		const to = await root.getDirectoryHandle("media-files-" + another, { create: true });
		const original = await (await from.getFileHandle(mediaId)).getFile();
		const writer = await (await to.getFileHandle(mediaId, { create: true })).createWritable();
		await writer.write(original);
		await writer.close();
		await put(projects, "projects", { ...saved, id: another, metadata: {
			...saved.metadata, id: another, name: "共享素材回归第二项目",
		} });
		for (const db of [projects, media, copied]) db.close();
		return another;
	}, { projectId: editorProject, mediaId: mediaAsset.id });
	await crossing.click({ button: "right" });
	let confirmation = page.waitForEvent("dialog").then(async (dialog) => {
		assert.match(dialog.message(), /1 个时间轴片段/);
		assert.match(dialog.message(), /共享素材回归第二项目/);
		await dialog.dismiss();
	});
	await page.getByRole("menuitem", { name: "删除", exact: true }).click();
	await confirmation;
	assert.equal(await crossing.count(), 1);
	assert.ok(existsSync(join(project.path, seeds.crossing.mediaRef)));
	assert.ok(existsSync(join(project.path, source.previewRef)));
	await crossing.click({ button: "right" });
	confirmation = page.waitForEvent("dialog").then((dialog) => dialog.accept());
	await page.getByRole("menuitem", { name: "删除", exact: true }).click();
	await confirmation;
	await page.getByText("已删除素材副本", { exact: true }).waitFor();
	await crossing.waitFor({ state: "hidden" });
	assert.ok(!existsSync(join(project.path, seeds.crossing.mediaRef)));
	assert.ok(!existsSync(join(project.path, source.previewRef)));
	assert.ok(existsSync(join(sourceDir, "使用/IMG_1880.MOV")));
	assert.ok(!(await command(otherProject, "listAssets", {})).body.assets.some((asset) => asset.assetId === seeds.crossing.assetId));
	const browserCopies = await page.evaluate(async ({ projects, mediaId }) => {
		const root = await navigator.storage.getDirectory();
		const db = await new Promise((resolve, reject) => {
			const request = indexedDB.open("video-editor-projects");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return await Promise.all(projects.map(async (projectId) => {
			const saved = await new Promise((resolve, reject) => {
				const request = db.transaction("projects").objectStore("projects").get(projectId);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const onTimeline = saved.scenes.some(({ tracks }) =>
				[tracks.main, ...tracks.overlay, ...tracks.audio].some(({ elements }) =>
					elements.some((element) => element.mediaId === mediaId)));
			const directory = await root.getDirectoryHandle("media-files-" + projectId);
			try { await directory.getFileHandle(mediaId); return { onTimeline, hasFile: true }; }
			catch (error) { if (error.name === "NotFoundError") return { onTimeline, hasFile: false }; throw error; }
		})).finally(() => db.close());
	}, { projects: [editorProject, otherProject], mediaId: mediaAsset.id });
	assert.deepEqual(browserCopies, [
		{ onTimeline: false, hasFile: false },
		{ onTimeline: false, hasFile: false },
	]);
	await page.reload();
	await mediaCard("display.mp4").waitFor();
	assert.equal(await crossing.count(), 0);
	console.log(
		JSON.stringify({
			uploadCategories: 2,
			playback: results,
			persisted: imported.clipId,
			displayClips: matched.matches.length,
			excluded: excluded.matches.length,
		}),
	);
} finally {
	await browser?.close();
	await media.close();
	catalog.close();
	await rm(scratch, { force: true, recursive: true });
}
