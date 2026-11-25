// Isolated browser storage, fixed model and media receipts, actual editor scene and native playback data.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const toolkit = new URL(
	"../../../OpenFilm-Ads/packages/openfilm/package.json",
	import.meta.url,
);
const { chromium } = createRequire(toolkit)("playwright-core");
const sourceFile = fileURLToPath(
	new URL(
		"../../verification/ad-workbench/kitchen-scissors.mp4",
		import.meta.url,
	),
);
const copy = [
	"我觉得所有厨房剪刀都应该和瑞士力康好好学一学",
	"它在开合结构上做了弹簧助力的",
	"这样剪食材的时候就轻松多了不用反复使劲捏",
	"处理鸡肉、鱼蟹这些食材也更顺手",
	"最聪明的是它还做了自磨刃设计",
	"每次开合剪刀刀刃都能得到辅助打磨用起来一直都很顺畅",
	"而且它还配了一个磁吸刀套剪完直接收进去吸在冰箱侧面就行",
	"不用担心随手乱放，也不占抽屉空间",
	"再加上它本身的配色就特别漂亮放在厨房里也像一件精致的小摆件",
	"关键这次活动便宜了大几十",
	"平时舍不得买的这回确实挺合适",
	"我觉得真正好用的厨房剪刀就是这样既把活干好了",
	"又让每天做饭都变得更轻松",
].join("\n");
const bounds = [0, 23, 38, 75, 116, 161, 191, 219, 254];
const meanings = [
	"产品推荐",
	"弹簧结构",
	"食材操作",
	"自磨刃",
	"磁吸收纳",
	"配色摆放",
	"活动优惠",
	"收益收尾",
];
const product = {
	id: "v32-product",
	name: "瑞士力康磁吸厨房剪刀",
	skus: [{ id: "v32-sku", name: "验证规格" }],
};
const skuId = product.skus[0].id;
const settings = {
	provider: "codex",
	revision: "fixture",
	chatModel: "fixture",
	mediaModel: "fixture",
	deepseekSource: null,
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const calls = [];
page.on("pageerror", (error) => console.error(error));
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
const descriptions = (index) =>
	index === 2 ? ["剪鸡", "剪鱼", "剪蟹"] : [meanings[index]];
const segmentRows = (revision) =>
	meanings.map((meaning, index) => ({
		id: `seg-${index + 1}`,
		criteriaRevision: revision,
		range: { start: bounds[index], end: bounds[index + 1] },
		text: copy.slice(bounds[index], bounds[index + 1]),
		meaning,
		targets: descriptions(index).map((description, target) => ({
			id: `seg-${index + 1}:target:${target + 1}`,
			description,
			level: "must",
			tags: [],
		})),
	}));
const asset = {
	skuId,
	assetId: "source",
	sourceFingerprint: "fixture-fingerprint",
	publishedRunId: "fixture-index",
	clipId: "fixture-clip",
	sourceName: "fixture-scissors.mp4",
};
const selection = ({ projectId, taskId, copyRevision, segment }) => {
	const index = Number(segment.id.split("-")[1]) - 1;
	const coverage = [];
	const pictures = [];
	for (const [position, target] of segment.targets.entries()) {
		if (target.description === "剪鱼" || index === 4) {
			coverage.push({
				targetId: target.id,
				status: "missing",
				detail: `固定回包缺少${target.description}画面`,
			});
			continue;
		}
		const sourceIn = 0.5 * position;
		const id = target.id + ":picture";
		pictures.push({
			id,
			source: { ...asset, sourceIn, sourceOut: sourceIn + 0.5 },
			description: target.description + "（夹具）",
			reason: "固定回包证据",
			targetIds: [target.id],
			evidence: [
				{
					id: position + 1,
					assetId: asset.assetId,
					publishedRunId: asset.publishedRunId,
					requestedAtSec: sourceIn + 0.25,
					frameAtSec: sourceIn + 0.25,
					frameRef: "fixture-frame",
				},
			],
		});
		coverage.push({ targetId: target.id, status: "covered", pictureIds: [id] });
	}
	return {
		projectId,
		taskId,
		copyRevision,
		segmentId: segment.id,
		criteriaRevision: segment.criteriaRevision,
		publishRevision: "fixture-publication",
		pictures,
		coverage,
	};
};
function captions(segments) {
	return segments.map(({ id: segmentId, range, text }) => {
		const counted = [...text.matchAll(/[\p{L}\p{N}]/gu)];
		const count = Math.ceil(counted.length / 16);
		const cuts = [range.start];
		for (let index = 1; index < count; index++)
			cuts.push(
				range.start +
					counted[Math.floor((index * counted.length) / count)].index,
			);
		cuts.push(range.end);
		return {
			segmentId,
			ranges: cuts.slice(1).map((end, index) => ({ start: cuts[index], end })),
		};
	});
}
await page.route("**/api/ai-settings", async (route) => {
	if (route.request().method() === "GET")
		return route.fulfill({ json: settings });
	const input = route.request().postDataJSON();
	return route.fulfill({
		json: input.action === "operation" ? { token: "fixture" } : settings,
	});
});
await page.route("**/api/ad-runtime/semantic", async (route) => {
	const input = route.request().postDataJSON();
	calls.push(input.action);
	if (input.action === "prepare") {
		assert.equal(input.request.mode, "adopt");
		assert.equal(input.request.copy.text, copy);
		return route.fulfill({
			json: {
				copy: { ...input.request.copy, revision: input.copyRevision, skuId },
				segments: segmentRows(input.criteriaRevision),
				skills: [{ name: "storyboard", version: "14" }],
			},
		});
	}
	assert.equal(input.action, "captions");
	assert.equal(input.selections.length, 8);
	return route.fulfill({
		json: {
			captions: captions(input.segments),
			skill: { name: "clip-selection", version: "11" },
		},
	});
});
await page.route("**/api/ad-library/**", async (route) => {
	const url = new URL(route.request().url());
	const action = url.pathname.split("/").at(-1);
	if (action === "catalog")
		return route.fulfill({ json: { products: [product], clips: [] } });
	if (action === "listProducts") return route.fulfill({ json: [] });
	if (action === "media")
		return route.fulfill({ path: sourceFile, contentType: "video/mp4" });
	const input = route.request().postDataJSON();
	if (action === "lookup_product")
		return route.fulfill({
			json: { taskId: input.taskId, status: "resolved", targetSkuId: skuId },
		});
	if (action === "select_semantic_segment") {
		calls.push(action);
		return route.fulfill({
			json: {
				selection: selection({
					...input,
					projectId: url.searchParams.get("projectId"),
				}),
				skillVersion: "11",
				trace: [],
			},
		});
	}
	if (action === "inspect_semantic_picture") {
		const { source } = input;
		return route.fulfill({
			json: {
				clip: {
					id: source.clipId,
					projectId: url.searchParams.get("projectId"),
					skuId,
					productId: product.id,
					sourceIn: source.sourceIn,
					sourceOut: source.sourceOut,
					sourceAssetId: source.assetId,
					sourceName: source.sourceName,
					sourceUrl: "/api/ad-library/media?ref=fixture",
					previewUrl: "",
					outputKind: "clip_index",
					label: "夹具画面",
					tags: [],
				},
			},
		});
	}
	return route.fulfill({ json: { assets: [] } });
});
try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const ai = page.getByLabel("AI 服务", { exact: true });
	await ai.selectOption("codex");
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill("文案：\n" + copy);
	await field.press("Enter");
	await page.getByText(/采用稿已保存/).waitFor();
	assert.deepEqual(calls, []);
	assert.equal(
		await page.getByRole("button", { name: "查看视频 V1" }).count(),
		0,
	);
	await field.fill("用这段文案生成视频，商品是瑞士力康磁吸厨房剪刀。");
	await field.press("Enter");
	const reply = page.locator('[data-role="assistant"]').last();
	await page.waitForFunction(
		() => {
			const status = [
				...document.querySelectorAll('[data-role="assistant"]'),
			].at(-1);
			return (
				status &&
				["done", "error"].includes(status.getAttribute("data-state")) &&
				!status.textContent.includes("采用稿已保存")
			);
		},
		undefined,
		{ timeout: 90000 },
	);
	await reply.waitFor({ timeout: 90000 });
	const message = await reply.innerText();
	assert.match(message, /初剪待补.*V1/);
	assert.match(message, /缺少剪鱼/);
	const card = page.getByRole("button", { name: "查看视频 V1" });
	await card.click();
	const dialog = page.getByRole("dialog", { name: /视频 V1/ });
	await dialog.waitFor();
	assert.match(await dialog.innerText(), /fixture-scissors\.mp4.*原片.*成片/);
	const snapshot = await page.evaluate(
		() =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open("opencut-ad-storyboards");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const read = db
						.transaction("storyboardWrites")
						.objectStore("storyboardWrites")
						.getAll();
					read.onsuccess = () => {
						db.close();
						resolve(
							read.result.filter((row) => row?.format === "semantic-cut-v1"),
						);
					};
					read.onerror = () => reject(read.error);
				};
			}),
	);
	assert.equal(snapshot.length, 1);
	const version = snapshot[0];
	assert.equal(version.arrangement.copy.text, copy);
	assert.equal(version.arrangement.segments.length, 8);
	assert.equal(version.segmentElements[2].pictures.length, 2);
	assert.equal(version.segmentElements[4].pictures.length, 0);
	assert.ok(version.segmentElements[4].subtitles.length > 0);
	assert.equal(version.snapshot.scene.tracks.main.elements.length, 8);
	await page.keyboard.press("Escape");
	await page.reload({ waitUntil: "domcontentloaded" });
	await card.waitFor();
	assert.equal(await card.count(), 1);
	await card.click();
	await dialog.waitFor();
	assert.deepEqual(calls, [
		"prepare",
		...Array(8).fill("select_semantic_segment"),
		"captions",
	]);
	console.log(
		JSON.stringify({
			projectId: version.arrangement.projectId,
			taskId: version.arrangement.taskId,
			version: version.number,
			sceneId: version.sceneId,
			revision: version.revision,
			segments: version.segmentElements.map(
				({ segmentId, pictures, subtitles }) => ({
					segmentId,
					pictures: pictures.length,
					subtitles: subtitles.length,
				}),
			),
		}),
	);
} catch (error) {
	console.error((await page.locator("body").innerText()).slice(-4200));
	throw error;
} finally {
	await browser.close();
}
