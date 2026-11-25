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
const selection = ({ projectId, taskId, copyRevision, segment, window }) => {
	const index = Number(segment.id.split("-")[1]) - 1;
	const coverage = [];
	const pictures = [];
	for (const [position, target] of segment.targets.entries()) {
		if (!window && (target.description === "剪鱼" || index === 4)) {
			coverage.push({
				targetId: target.id,
				status: "missing",
				detail: `固定回包缺少${target.description}画面`,
			});
			continue;
		}
		const sourceIn = window
			? target.description === "剪鱼"
				? 3.5
				: 2.5
			: 0.5 * position;
		const picked = window
			? {
					...asset,
					assetId: `source-edit-${target.id}`,
					sourceName:
						target.description === "剪鱼"
							? "fixture-fish.mp4"
							: "fixture-alt-crab.mp4",
				}
			: asset;
		const id = target.id + ":picture";
		pictures.push({
			id,
			source: { ...picked, sourceIn, sourceOut: sourceIn + 0.5 },
			description: target.description + (window ? "（调整夹具）" : "（夹具）"),
			reason: "固定回包证据",
			targetIds: [target.id],
			evidence: [
				{
					id: position + 1,
					assetId: picked.assetId,
					publishedRunId: picked.publishedRunId,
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
		...(!window &&
			index === 2 && {
				pictureOffsets: pictures.map(({ id }, index) => ({
					pictureId: id,
					startSec: index,
				})),
			}),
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
	if (input.action === "reanalyze") {
		const { baseline, range, replacement, copyRevision, criteriaRevision } =
			input;
		assert.equal(baseline.copy.text.slice(range.start, range.end), "蟹");
		assert.equal(replacement, "");
		const next = {
			...baseline.copy,
			text:
				baseline.copy.text.slice(0, range.start) +
				replacement +
				baseline.copy.text.slice(range.end),
			revision: copyRevision,
		};
		const delta = replacement.length - (range.end - range.start);
		const segments = baseline.segments.map(
			({
				id,
				range: original,
				meaning,
				targets,
				criteriaRevision: priorRevision,
				contextSegmentIds,
			}) => {
				const changed = id === "seg-3";
				const shifted = original.start >= range.end;
				const from = shifted ? original.start + delta : original.start;
				const to = changed || shifted ? original.end + delta : original.end;
				return {
					id,
					meaning,
					contextSegmentIds,
					range: { start: from, end: to },
					text: next.text.slice(from, to),
					criteriaRevision: changed ? criteriaRevision : priorRevision,
					targets: changed
						? targets.filter(({ description }) => description !== "剪蟹")
						: targets,
				};
			},
		);
		return route.fulfill({
			json: {
				copy: next,
				segments,
				affectedSegmentIds: ["seg-3"],
				changedTextSegmentIds: ["seg-3"],
			},
		});
	}
	assert.equal(input.action, "captions");
	assert.equal(input.selections.length, 8);
	if (input.captionSegmentIds)
		assert.deepEqual(input.captionSegmentIds, ["seg-3"]);
	return route.fulfill({
		json: {
			captions: captions(
				input.segments.filter(
					({ id }) =>
						!input.captionSegmentIds || input.captionSegmentIds.includes(id),
				),
			),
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
		if (input.window) {
			assert.equal(input.segment.id, "seg-3");
			assert.equal(input.segment.targets.length, 1);
			calls.push(`${action}:${input.segment.targets[0].description}`);
		} else calls.push(action);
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
					sourceUrl:
						"/api/ad-library/media?ref=" + encodeURIComponent(source.assetId),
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

async function savedState(projectId) {
	return page.evaluate(async (projectId) => {
		const read = ({ name, store, key }) =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open(name);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const rows = db.transaction(store).objectStore(store);
					const request = key ? rows.get(key) : rows.getAll();
					request.onsuccess = () => {
						db.close();
						resolve(request.result);
					};
					request.onerror = () => {
						db.close();
						reject(request.error);
					};
				};
			});
		const [records, project] = await Promise.all([
			read({ name: "opencut-ad-storyboards", store: "storyboardWrites" }),
			read({
				name: "video-editor-projects",
				store: "projects",
				key: projectId,
			}),
		]);
		return {
			versions: records.filter((row) => row?.format === "semantic-cut-v1"),
			scenes: project.scenes,
		};
	}, projectId);
}

const food = (version) =>
	version.arrangement.segments.find(({ id }) => id === "seg-3");
const sourceFor = (version, description) =>
	food(version).selection.pictures.find((item) =>
		item.description.startsWith(description),
	)?.source;

try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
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
	const initial = await savedState(projectId);
	const snapshot = initial.versions;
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
	await page.keyboard.press("Escape");
	const replyRows = page.locator('[data-role="assistant"]');
	async function send(text, expected) {
		const before = await replyRows.count();
		await field.fill(text);
		await field.press("Enter");
		await page.waitForFunction(
			(before) => {
				const all = document.querySelectorAll('[data-role="assistant"]');
				return (
					all.length > before &&
					["done", "error"].includes(
						all[all.length - 1].getAttribute("data-state"),
					)
				);
			},
			before,
			{ timeout: 90000 },
		);
		assert.match(await replyRows.last().innerText(), expected);
		assert.equal(await replyRows.last().getAttribute("data-state"), "done");
	}
	const originalChicken = sourceFor(version, "剪鸡");
	const originalCrab = sourceFor(version, "剪蟹");
	await send(
		"只看换片方案：把剪蟹那段换掉",
		/V1 的调整方案[\s\S]*fixture-alt-crab\.mp4 原片 2\.5–3 秒/,
	);
	assert.deepEqual(
		await savedState(projectId),
		initial,
		"preview must preserve every saved version and project scene",
	);
	assert.equal(calls.at(-1), "select_semantic_segment:剪蟹");
	await send("确认执行方案", /已保存视频 V2/);
	let state = await savedState(projectId);
	const v2 = state.versions.find(({ number }) => number === 2);
	assert.equal(state.scenes.length, initial.scenes.length + 1);
	assert.equal(
		calls.filter((item) => item === "select_semantic_segment:剪蟹").length,
		1,
		"confirm should use exactly the preview's candidate",
	);
	assert.equal(sourceFor(v2, "剪蟹").sourceName, "fixture-alt-crab.mp4");
	assert.deepEqual(
		v2.segmentElements[2].subtitles,
		version.segmentElements[2].subtitles,
	);
	assert.deepEqual(
		v2.segmentElements[2].pictures.map(({ elementId, timeline }) => ({
			elementId,
			timeline,
		})),
		version.segmentElements[2].pictures.map(({ elementId, timeline }) => ({
			elementId,
			timeline,
		})),
	);
	assert.deepEqual(sourceFor(v2, "剪鸡"), originalChicken);
	await send("把缺的剪鱼补上", /已保存视频 V3/);
	state = await savedState(projectId);
	const v3 = state.versions.find(({ number }) => number === 3);
	assert.equal(sourceFor(v3, "剪鱼").sourceName, "fixture-fish.mp4");
	assert.deepEqual(
		food(v3).selection.pictures.map(({ description }) =>
			description.slice(0, 2),
		),
		["剪鸡", "剪鱼", "剪蟹"],
	);
	assert.equal(
		food(v3).selection.coverage.find(
			({ targetId }) => targetId === "seg-3:target:2",
		).status,
		"covered",
	);
	assert.deepEqual(
		v3.segmentElements[2].pictures.filter(({ elementId }) =>
			v2.segmentElements[2].pictures.some(
				(prior) => prior.elementId === elementId,
			),
		),
		v2.segmentElements[2].pictures,
	);
	assert.deepEqual(
		v3.segmentElements[2].subtitles,
		version.segmentElements[2].subtitles,
	);
	await send("把剪蟹那段换成 V1 的剪蟹画面", /已保存视频 V4/);
	state = await savedState(projectId);
	const v4 = state.versions.find(({ number }) => number === 4);
	assert.equal(v4.sourceVersionNumber, 1);
	assert.deepEqual(sourceFor(v4, "剪蟹"), originalCrab);
	assert.deepEqual(sourceFor(v4, "剪鱼"), sourceFor(v3, "剪鱼"));
	assert.deepEqual(
		v4.segmentElements[2].subtitles,
		version.segmentElements[2].subtitles,
	);
	await send("删掉「蟹」", /已保存视频 V5/);
	state = await savedState(projectId);
	const v5 = state.versions.find(({ number }) => number === 5);
	assert.equal(v5.arrangement.copy.text, copy.replace("蟹", ""));
	assert.equal(sourceFor(v5, "剪蟹"), undefined);
	assert.deepEqual(sourceFor(v5, "剪鸡"), originalChicken);
	assert.deepEqual(sourceFor(v5, "剪鱼"), sourceFor(v4, "剪鱼"));
	assert.deepEqual(
		v5.segmentElements
			.filter(({ segmentId }) => segmentId !== "seg-3")
			.flatMap(({ pictures, subtitles }) => [
				pictures,
				subtitles.map(({ elementId, timeline }) => ({ elementId, timeline })),
			]),
		v4.segmentElements
			.filter(({ segmentId }) => segmentId !== "seg-3")
			.flatMap(({ pictures, subtitles }) => [
				pictures,
				subtitles.map(({ elementId, timeline }) => ({ elementId, timeline })),
			]),
	);
	await send("回到 V1", /已保存视频 V6/);
	state = await savedState(projectId);
	const v6 = state.versions.find(({ number }) => number === 6);
	assert.equal(v6.sourceVersionNumber, 1);
	assert.deepEqual(v6.arrangement.copy, version.arrangement.copy);
	assert.deepEqual(v6.segmentElements, version.segmentElements);
	assert.deepEqual(v6.snapshot.settings, version.snapshot.settings);
	assert.deepEqual(
		state.versions.find(({ number }) => number === 1),
		version,
		"restore and local edits must preserve the historical V1 record",
	);
	assert.equal(state.versions.length, 6);
	assert.equal(state.scenes.length, initial.scenes.length + 5);
	assert.deepEqual(calls.slice(10), [
		"select_semantic_segment:剪蟹",
		"select_semantic_segment:剪鱼",
		"reanalyze",
		"captions",
	]);
	console.log(
		JSON.stringify({
			projectId: version.arrangement.projectId,
			taskId: version.arrangement.taskId,
			version: version.number,
			sceneId: version.sceneId,
			revision: version.revision,
			versions: state.versions.map(
				({ number, revision, sourceVersionNumber }) => ({
					number,
					revision,
					sourceVersionNumber,
				}),
			),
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
