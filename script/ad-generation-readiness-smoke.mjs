// Run against a local Classic dev server. Only browser-local projects are created.
// The catalog and media endpoints below always use isolated fixtures.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const toolkit =
	process.env.OPENCUT_AD_TOOLKIT ??
	fileURLToPath(new URL("../../OpenFilm-Ads", import.meta.url));
const { chromium } = createRequire(
	resolve(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
const video = await readFile(
	new URL("../verification/ad-workbench/kitchen-scissors.mp4", import.meta.url),
);
const sku = { id: "ready-sku", name: "标准款" };
const product = {
	id: "test-product",
	name: "验收剪刀",
	skus: [sku],
	status: "active",
};
const clip = {
	id: "published-clip",
	sourceAssetId: "published-original",
	productId: product.id,
	skuId: sku.id,
	sourceName: "剪刀.mp4",
	label: "剪刀剪辣椒",
	tags: ["动作/剪辣椒"],
	sourceUrl: "/api/ad-library/media?ref=ready-original",
	previewUrl: "/api/ad-library/media?ref=ready-preview",
	sourceIn: 1.25,
	sourceOut: 2.75,
};
const plannedGap = 3.25;
const tasksDb = "opencut-ad-storyboards";
const projectsDb = "video-editor-projects";

function draftShot(id, visual, duration, candidates) {
	return {
		id,
		visual,
		evidenceVisual: visual,
		duration,
		candidateIds: candidates,
		selectedIds: null,
		productId: product.id,
		skuId: sku.id,
		section: "展示",
		subject: "剪刀",
		action: visual,
		shotSize: "近景",
		camera: "固定",
		transition: 0,
		subtitle: "",
		voiceover: "",
		keywords: [],
		tags: ["动作/" + visual],
		gap: "",
	};
}

// Seed an existing reviewed draft, then read the same durable records after the UI acts.
function record(page, database, storeName, key, value) {
	return page.evaluate(
		({ database, storeName, key, value }) =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open(database);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(
						storeName,
						value === undefined ? "readonly" : "readwrite",
					);
					const store = tx.objectStore(storeName);
					const request =
						value !== undefined
							? store.put(value)
							: key === undefined
								? store.getAll()
								: store.get(key);
					tx.oncomplete = () => {
						db.close();
						resolve(request.result);
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error);
					};
				};
			}),
		{ database, storeName, key, value },
	);
}

async function checkReadOnlyChat(page, projectId, draftId) {
	await page.getByLabel("对话引擎").selectOption("local");
	const baseline = await record(page, tasksDb, "tasks", draftId);
	const project = await record(page, projectsDb, "projects", projectId);
	const exportJobs = async () => {
		const dbName = "opencut-confirmed-ad-exports";
		const exists = await page.evaluate(
			async (name) =>
				(await indexedDB.databases()).some((db) => db.name === name),
			dbName,
		);
		return exists ? record(page, dbName, "jobs") : [];
	};
	const previousJobs = await exportJobs();
	const replies = page.locator('[data-role="assistant"][data-state="done"]');
	for (const [message, expected] of [
		["第二镜换成剪肉，先给我看看", /待应用[\s\S]*第 2 镜：画面 → 剪肉/],
		["别重做，先看第二镜", /暂不支持/],
		["帮我导出", /点击编辑器顶部的「导出」/],
		[
			"这版可以导出吗",
			new RegExp("版本 " + baseline.receipt.revision + " 的 2 镜通过导出预检"),
		],
		// Neither named project exists in this fixture. Check only that the
		// mounted project was not used instead; a future dispatcher may ask for IDs.
		["帮我在 A 项目和 B 项目生成初剪"],
		["把 A 项目和 B 项目的第二镜字幕改成清洗"],
	]) {
		const index = await replies.count();
		await page.getByLabel("给剪辑 Agent 发消息").fill(message);
		await page.getByRole("button", { name: "发送消息" }).click();
		const reply = replies.nth(index);
		if (expected) await reply.getByText(expected).waitFor();
		else await reply.waitFor();
		assert.deepEqual(
			await record(page, tasksDb, "tasks", draftId),
			baseline,
			message,
		);
		const stored = await record(page, projectsDb, "projects", projectId);
		assert.deepEqual(stored.scenes, project.scenes, message);
		assert.equal(stored.currentSceneId, project.currentSceneId, message);
		assert.deepEqual(await exportJobs(), previousJobs, message);
		assert.equal(
			await page
				.getByRole("button", { name: "导出", exact: true })
				.getAttribute("aria-expanded"),
			"false",
			message,
		);
	}
}

async function installFixtures(page, hasReadyClip) {
	const catalog = {
		products: [product],
		clips: hasReadyClip ? [clip] : [],
		coverage: [
			{
				skuId: sku.id,
				searchedAssetIds: hasReadyClip ? [clip.sourceAssetId] : [],
				unprocessedDetails: [{ assetId: "queued-original", status: "queued" }],
				refreshDetails: [],
			},
		],
	};
	await page.route("**/api/ad-library/**", async (route) => {
		const url = new URL(route.request().url());
		switch (url.pathname.split("/").at(-1)) {
			case "catalog":
				return route.fulfill({ json: catalog });
			case "listAssets":
				return route.fulfill({ json: { assets: [] } });
			case "listProducts":
				return route.fulfill({ json: [] });
			case "getMediaProfile":
				return route.fulfill({ json: {} });
			case "media":
				assert.equal(url.searchParams.get("ref"), "ready-original");
				return route.fulfill({ contentType: "video/mp4", body: video });
			default:
				throw Error("意外访问素材接口 " + url.pathname);
		}
	});
}

async function run(browser, scenario) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	try {
		await context.addInitScript(() => {
			localStorage.setItem("hasSeenOnboarding", "true");
			localStorage.setItem("opencut-storage-persist-dismissed", "true");
		});
		const page = await context.newPage();
		const pageErrors = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));
		const hasReadyClip = scenario !== "all-empty";
		await installFixtures(page, hasReadyClip);
		await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: "创建第一个项目" }).click();
		await page.getByText("请开始对话", { exact: true }).waitFor();
		const projectId = new URL(page.url()).pathname.split("/").at(-1);
		const draft = {
			id: "reviewed-draft",
			projectId,
			revision: 1,
			updatedAt: Date.now(),
			productId: product.id,
			productName: product.name,
			skuId: sku.id,
			skuName: sku.name,
			query: "厨房剪刀演示",
			focus: "使用演示",
			focusSuggested: false,
			method: "实拍",
			engine: "local",
			clips: hasReadyClip ? { [clip.id]: clip } : {},
			failures: {},
			shots: [
				draftShot("picture", "剪辣椒", 1.5, hasReadyClip ? [clip.id] : []),
				draftShot("pending", "冲洗", plannedGap, []),
			],
		};
		await record(page, tasksDb, "tasks", draft.id, draft);
		await record(page, "opencut-ad-conversations", "chats", "fixture-chat", {
			id: "fixture-chat",
			projectId,
			updated: Date.now(),
			title: "初剪验收",
			messages: [
				{
					id: "fixture-message",
					role: "assistant",
					state: "done",
					text: "请核对分镜。",
					taskId: draft.id,
				},
			],
		});
		await page.reload({ waitUntil: "domcontentloaded" });
		await page
			.getByRole("button", { name: "查看分镜脚本", exact: true })
			.click();
		const board = page.getByRole("dialog", { name: "分镜脚本" });
		await board.getByRole("table").waitFor();
		const projectBefore = await record(page, projectsDb, "projects", projectId);
		const generation = board.getByRole("button", { name: "生成", exact: true });
		if (scenario === "all-empty") {
			await generation.click();
			await page
				.getByText(/整份分镜没有可用片段.*待解析/)
				.first()
				.waitFor();
			assert.deepEqual(await record(page, tasksDb, "tasks", draft.id), draft);
			const stored = await record(page, projectsDb, "projects", projectId);
			assert.deepEqual(stored.scenes, projectBefore.scenes);
			assert.equal(stored.currentSceneId, projectBefore.currentSceneId);
		} else {
			if (scenario === "button") {
				await generation.click();
				await board.waitFor({ state: "hidden" });
			} else {
				await page.keyboard.press("Escape");
				await board.waitFor({ state: "hidden" });
				if (scenario === "stale-chat") {
					await record(page, tasksDb, "tasks", draft.id, {
						...draft,
						revision: 2,
						query: "另一处已更新",
					});
				}
				await page.getByLabel("给剪辑 Agent 发消息").fill("按当前这版生成");
				await page.getByRole("button", { name: "发送消息" }).click();
				const reply = page
					.locator('[data-role="assistant"][data-state="done"]')
					.last();
				await reply
					.getByText(
						scenario === "stale-chat" ? /分镜已更新/ : /已按当前分镜生成初剪/,
					)
					.waitFor();
			}
			const saved = await record(page, tasksDb, "tasks", draft.id);
			const stored = await record(page, projectsDb, "projects", projectId);
			if (scenario === "stale-chat") {
				assert.deepEqual(saved, {
					...draft,
					revision: 2,
					query: "另一处已更新",
				});
				assert.deepEqual(stored.scenes, projectBefore.scenes);
				assert.equal(stored.currentSceneId, projectBefore.currentSceneId);
			} else {
				assert.equal(saved.receipt.shots.length, 2);
				assert.equal(saved.receipt.sceneId, stored.currentSceneId);
				const [, , ...sceneRevisions] = JSON.parse(stored.adCutRevision);
				const committedScene = sceneRevisions.find(
					([sceneId]) => sceneId === saved.receipt.sceneId,
				);
				assert.ok(committedScene, "generated scene must have a saved revision");
				const [, , , committedRevision] = committedScene;
				assert.ok(
					typeof committedRevision === "string" && committedRevision.length > 0,
				);
				assert.equal(saved.receipt.revision, committedRevision);
				assert.equal(stored.scenes.length, projectBefore.scenes.length + 1);
				const [ready, pending] = saved.receipt.shots;
				assert.equal(ready.id, "picture");
				assert.equal(ready.gap, false);
				assert.equal(ready.segments.length, 1);
				const [segment] = ready.segments;
				assert.equal(segment.clipId, clip.id);
				assert.equal(segment.sourceUrl, clip.sourceUrl);
				assert.equal(segment.sourceIn, clip.sourceIn);
				assert.equal(segment.sourceOut, clip.sourceOut);
				assert.equal(pending.id, "pending");
				assert.equal(pending.start, ready.duration);
				assert.equal(pending.duration, plannedGap);
				assert.equal(pending.gap, true);
				assert.equal(pending.queryFailed, false);
				assert.deepEqual(pending.segments, []);
				assert.match(pending.gapReason, /待解析/);
				const scene = stored.scenes.find((s) => s.id === saved.sceneId);
				const picture = scene.tracks.main.elements.find(
					(el) => el.id === segment.elementId,
				);
				assert.equal(picture.ad.clipId, clip.id);
				const gap = scene.tracks.overlay
					.flatMap((track) => track.elements)
					.find((el) => el.ad?.role === "gap");
				assert.equal(gap.ad.rowId, pending.id);
				assert.equal(gap.ad.reason, pending.gapReason);
				assert.equal(
					gap.duration / picture.duration,
					plannedGap / ready.duration,
				);
				if (scenario === "button")
					await checkReadOnlyChat(page, projectId, draft.id);
			}
		}
		assert.deepEqual(pageErrors, []);
		console.log("PASS", scenario);
	} finally {
		await context.close();
	}
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	for (const scenario of ["all-empty", "button", "chat", "stale-chat"]) {
		await run(browser, scenario);
	}
} finally {
	await browser.close();
}
