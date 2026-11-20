// Recreate the fifth-shot regression in a fresh Chrome profile using the real catalog.
import assert from "node:assert/strict";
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

async function runScenario(browser, repairGap) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	try {
		const page = await context.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push(String(error)));
		await page.addInitScript(() => {
			localStorage.setItem("hasSeenOnboarding", "true");
			localStorage.setItem("opencut-storage-persist-dismissed", "true");
		});
		await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: "创建第一个项目" }).click();
		await page.getByText("请开始对话", { exact: true }).waitFor();
		// Seed a saved draft, bypassing generation by a language model. Everything
		// from candidate selection to the actual timeline write goes through the UI.
		const { id, clip, planned } = await page.evaluate(async () => {
			const projectId = location.pathname.split("/").pop();
			const response = await fetch(
				"/api/ad-library/catalog?projectId=" + projectId,
			);
			const catalog = await response.json();
			const clip = catalog.clips.find(
				(c) =>
					/^IMG_5073\.+MP4$/i.test(c.sourceName) &&
					Math.abs(c.sourceIn - 9.35) < 0.001 &&
					Math.abs(c.sourceOut - 11.756) < 0.001,
			);
			if (!clip) throw new Error("未找到测试原片 9.350–11.756 秒的实拍片段");
			const product = catalog.products.find((p) => p.id === clip.productId);
			const visual = "白色厨房剪刀脱离包装后完整朝向镜头";
			const planned = 3;
			const shots = Array.from({ length: 6 }, (_, index) => ({
				id: crypto.randomUUID(),
				section: "展示",
				productId: clip.productId,
				skuId: clip.skuId,
				duration: index === 4 ? planned : 1,
				transition: 0,
				visual,
				evidenceVisual: visual,
				subject: "白色厨房剪刀",
				action: "取出",
				shotSize: "近景",
				camera: "固定",
				subtitle: "开箱展示",
				voiceover: "",
				keywords: [],
				tags: clip.tags,
				candidateIds: [clip.id],
				selectedIds: [clip.id],
				gap:
					index === 4
						? "候选区间无法按计划时长容纳所需画面，请核对原片并调整时长或补充素材。"
						: "",
			}));
			const id = crypto.randomUUID();
			const task = {
				id,
				projectId,
				revision: 1,
				updatedAt: Date.now(),
				productName: product.name,
				skuName: product.skus.find((s) => s.id === clip.skuId).name,
				productId: product.id,
				skuId: clip.skuId,
				query: visual,
				focus: "外观展示",
				focusSuggested: false,
				method: "实拍",
				engine: "local",
				clips: { [clip.id]: clip },
				failures: {},
				shots,
			};
			await new Promise((resolve, reject) => {
				const req = indexedDB.open("opencut-ad-storyboards", 1);
				req.onerror = () => reject(req.error);
				req.onsuccess = () => {
					const db = req.result;
					const tx = db.transaction("tasks", "readwrite");
					tx.objectStore("tasks").put(task);
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error);
					};
				};
			});
			const now = Date.now();
			await new Promise((resolve, reject) => {
				const req = indexedDB.open("opencut-ad-conversations", 1);
				req.onerror = () => reject(req.error);
				req.onsuccess = () => {
					const db = req.result;
					const tx = db.transaction("chats", "readwrite");
					const chat = {
						id: crypto.randomUUID(),
						projectId,
						updated: now,
						title: "实拍候选测试",
						messages: [
							{
								id: crypto.randomUUID(),
								role: "assistant",
								state: "done",
								text: "分镜已准备。",
								taskId: id,
							},
						],
					};
					tx.objectStore("chats").put(chat);
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error);
					};
				};
			});
			return { id, clip, planned };
		});
		await page.reload({ waitUntil: "domcontentloaded" });
		const openBoard = () =>
			page.getByRole("button", { name: "查看分镜脚本", exact: true }).click();
		await openBoard();
		const fifth = page.locator(".ad-table tbody tr").nth(4);
		async function saveChoice(checked) {
			await fifth.getByRole("button", { name: /[01] 段候选/ }).click();
			const picker = page.getByRole("dialog", { name: "第 5 镜的视频候选" });
			await picker.getByRole("checkbox").setChecked(checked);
			await picker.getByRole("button", { name: "保存选择" }).click();
			await picker.waitFor({ state: "hidden" });
		}
		await saveChoice(!repairGap);
		await page.getByRole("button", { name: "生成", exact: true }).click();
		await page.locator(".ad-board").waitFor({ state: "hidden" });
		await openBoard();
		if (repairGap) {
			// Generate an actual placeholder, then save an allowed candidate to the same scene.
			await fifth.getByRole("button", { name: "0 段候选" }).waitFor();
			await saveChoice(true);
		}
		await fifth.getByRole("button", { name: "1 段候选" }).waitFor();
		assert.doesNotMatch(await fifth.innerText(), /实际采用|预览换片|原片时码/);
		await page.reload({ waitUntil: "domcontentloaded" });
		await openBoard();
		await fifth.getByRole("button", { name: "1 段候选" }).waitFor();
		const receipt = await page.evaluate(
			(id) =>
				new Promise((resolve, reject) => {
					const req = indexedDB.open("opencut-ad-storyboards", 1);
					req.onsuccess = () => {
						const db = req.result,
							get = db.transaction("tasks").objectStore("tasks").get(id);
						get.onsuccess = () => {
							db.close();
							resolve(get.result.receipt);
						};
						get.onerror = () => reject(get.error);
					};
					req.onerror = () => reject(req.error);
				}),
			id,
		);
		const row = receipt.shots[4],
			selected = row.segments[0];
		assert.equal(row.gap, false);
		assert.equal(selected.clipId, clip.id);
		assert.equal(selected.sourceName, clip.sourceName);
		assert.ok(Math.abs(selected.sourceIn - clip.sourceIn) < 0.001);
		assert.ok(Math.abs(selected.sourceOut - clip.sourceOut) < 0.001);
		assert.ok(
			Math.abs(row.duration - (clip.sourceOut - clip.sourceIn)) < 0.001,
		);
		assert.ok(row.duration < planned);
		assert.ok(
			Math.abs(receipt.shots[5].start - (row.start + row.duration)) < 0.001,
		);
		assert.deepEqual(errors, []);
		return {
			scenario: repairGap ? "repair" : "generate",
			source: selected.sourceName,
			sourceIn: selected.sourceIn,
			sourceOut: selected.sourceOut,
			duration: row.duration,
			nextStart: receipt.shots[5].start,
		};
	} finally {
		await context.close();
	}
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	for (const repairGap of [false, true])
		console.log(await runScenario(browser, repairGap));
} finally {
	await browser.close();
}
