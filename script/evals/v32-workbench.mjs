// Isolated browser storage, fixed model and media receipts, actual editor playback and MP4 export.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const toolkit = new URL(
	"../../../OpenFilm-Ads/packages/openfilm/package.json",
	import.meta.url,
);
const { chromium } = createRequire(toolkit)("playwright-core");
const ffmpeg = fileURLToPath(new URL(".dev/tools/bin/ffmpeg", toolkit));
const ffprobe = fileURLToPath(new URL(".dev/tools/bin/ffprobe", toolkit));
const original = fileURLToPath(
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
const captionBreaks = {
	"seg-1": ["都应该和瑞士力康", "好好学一学"],
	"seg-3": ["就轻松多了", "不用反复使劲捏", "处理鸡肉"],
};
const estimatedDurations = meanings.map((_, index) =>
	[...copy.slice(bounds[index], bounds[index + 1]).matchAll(/[\p{L}\p{N}]/gu)].length / 6,
);
const sourceStarts = estimatedDurations.map((_, index) =>
	estimatedDurations.slice(0, index).reduce((total, duration) => total + duration, 0),
);
const testFiles = mkdtempSync(join(tmpdir(), "opencut-v32-workbench-"));
const sourceFile = join(testFiles, "fixture-scissors.mp4");
process.once("exit", () => rmSync(testFiles, { recursive: true, force: true }));
// The real export uses a single decodable source. Give each segment its own non-overlapping interval.
execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-stream_loop", "8", "-i", original,
	"-t", "42", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale=480:-2", "-pix_fmt", "yuv420p",
	"-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-c:a", "aac", "-b:a", "64k",
	"-movflags", "+faststart", sourceFile]);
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
let newTasksEnabled = true;
let searchLonger = false;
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
const selection = ({ projectId, taskId, copyRevision, segment, adjustment, window }) => {
	const index = Number(segment.id.split("-")[1]) - 1;
	const coverage = [];
	const pictures = [];
	for (const [position, target] of segment.targets.entries()) {
		if (!adjustment && target.description === "剪鱼") {
			coverage.push({
				targetId: target.id,
				status: "missing",
				detail: `固定回包缺少${target.description}画面`,
			});
			continue;
		}
		const sourceIn = adjustment ? 2.5 : sourceStarts[index] + (index === 2 && position === 2 ? 3 : 0);
		const duration = adjustment
			? (window ? window.endSec - window.startSec : (target.description === "剪鸡" ? 3 : estimatedDurations[2] - 3) + 1)
			: index === 2 ? (position === 0 ? 3 : estimatedDurations[index] - 3) : estimatedDurations[index];
		const picked = adjustment
			? {
					...asset,
					assetId: `source-edit-${target.id}`,
					sourceFingerprint: `fixture-edit-${target.id}`,
					sourceName:
						target.description === "剪鱼"
							? "fixture-fish.mp4"
							: "fixture-alt-crab.mp4",
				}
			: asset;
		const id = target.id + ":picture";
		pictures.push({
			id,
			source: {
				...picked,
				sourceIn,
				sourceOut: sourceIn + duration,
			},
			description: (index === 4 ? "刀套展示" : target.description) + (adjustment ? "（调整夹具）" : "（夹具）"),
			reason: "固定回包证据",
			targetIds: [target.id],
			evidence: [0.25, 0.75].map((ratio, evidenceIndex) => ({
					id: position * 2 + evidenceIndex + 1,
					assetId: picked.assetId,
					publishedRunId: picked.publishedRunId,
					requestedAtSec: sourceIn + duration * ratio,
					frameAtSec: sourceIn + duration * ratio,
					frameRef: "fixture-frame",
			})),
		});
		coverage.push({ targetId: target.id, status: index === 4 ? "partial" : "covered", pictureIds: [id],
			...(index === 4 && { detail: "缺少磁吸到冰箱侧面的实际动作" }),
		});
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
		const breaks =
			captionBreaks[segmentId]?.map((anchor) => {
				const index = text.indexOf(anchor);
				assert.ok(index > 0, `missing caption break: ${anchor}`);
				return index;
			}) ??
			Array.from(
				{ length: count - 1 },
				(_, index) =>
					counted[Math.floor(((index + 1) * counted.length) / count)].index,
			);
		const cuts = [
			range.start,
			...breaks.map((index) => range.start + index),
			range.end,
		];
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
await page.route("**/api/ad-runtime/pi", (route) => route.fulfill({ json: { enabled: false } }));
await page.route("**/api/ad-runtime/semantic", async (route) => {
	if (route.request().method() === "GET") {
		return route.fulfill({ json: { newTasksEnabled } });
	}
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
				// Existing action pictures still illustrate the surrounding food demonstration.
				targets,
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
		const adjustment = !Array.isArray(input.contextSegments);
		if (adjustment) {
			assert.equal(input.segment.id, "seg-3");
			assert.equal(input.segment.targets.length, 1);
			calls.push(`${action}:${input.segment.targets[0].description}`);
		} else {
			assert.equal(input.window.endSec - input.window.startSec > 0, true);
			assert.ok(
				Math.abs(
					input.window.endSec -
						input.window.startSec -
						input.segment.estimatedSeconds,
				) < 1e-8,
			);
			calls.push(action);
		}
		const result = selection({
			...input,
			adjustment,
			projectId: url.searchParams.get("projectId"),
		});
		if (adjustment && input.manuscript !== copy) {
			assert.equal(input.segment.targets[0].description, "剪鱼");
			result.pictures = [];
			result.coverage = [{ targetId: input.segment.targets[0].id, status: "missing", detail: "改稿复核仍无剪鱼实拍。" }];
		}
		if (
			searchLonger &&
			input.window &&
			adjustment
		) {
			result.pictures = [];
			result.coverage = [
				{
					targetId: input.segment.targets[0].id,
					status: "missing",
					detail: "原窗无已核对的新区间",
				},
			];
		}
		return route.fulfill({
			json: {
				selection: result,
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
			settings: project.settings,
		};
	}, projectId);
}

const food = (version) =>
	version.arrangement.segments.find(({ id }) => id === "seg-3");
const sourceFor = (version, description) =>
	food(version).selection.pictures.find((item) =>
		item.description.startsWith(description),
	)?.source;

function checkEstimatedCaptions(version) {
	assert.equal(version.snapshot.scene.tracks.audio.length, 0);
	return [0, 2].map((index) => {
		const { range, timeline, text } = version.arrangement.segments[index];
		const { subtitles } = version.segmentElements[index];
		assert.equal(timeline.basis, "estimated");
		assert.equal(subtitles.length, index === 0 ? 3 : 4);
		let previous = range.start;
		let elapsed = 0;
		const cards = subtitles.map(({ range: cardRange, timeline: window }) => {
			const content = copy.slice(cardRange.start, cardRange.end);
			const characters = [...content.matchAll(/[\p{L}\p{N}]/gu)].length;
			assert.equal(cardRange.start, previous);
			assert.ok(characters >= 4 && characters <= 18);
			assert.ok(
				Math.abs(window.startSec - (timeline.startSec + elapsed)) < 0.001,
			);
			elapsed += characters / 6;
			assert.ok(
				Math.abs(window.endSec - (timeline.startSec + elapsed)) < 0.001,
			);
			previous = cardRange.end;
			return { content, characters, ...window };
		});
		assert.equal(previous, range.end);
		assert.equal(cards.map(({ content }) => content).join(""), text);
		return cards;
	});
}

async function exportVersion(version) {
	const { number, revision, sceneId, snapshot, segmentElements } = version;
	await page
		.getByRole("button", { name: `查看视频 V${number}`, exact: true })
		.click();
	await page
		.getByRole("dialog", { name: new RegExp(`视频 V${number} ·`) })
		.waitFor();
	await page.keyboard.press("Escape");
	await checkPreviewSettings(snapshot.settings);
	const play = page.getByRole("button", { name: "播放时间线", exact: true });
	const pause = page.getByRole("button", { name: "暂停时间线", exact: true });
	const timecode = play.or(pause).locator("..").getByTitle("点击编辑时间");
	const beforePlayback = await timecode.innerText();
	await play.click();
	await timecode.filter({ hasNotText: beforePlayback }).waitFor();
	await pause.click();
	const afterPlayback = await timecode.innerText();
	assert.notEqual(beforePlayback, afterPlayback);

	await page.getByRole("button", { name: "导出", exact: true }).click();
	await page
		.getByText(`${snapshot.scene.name} · 剪辑版本 ${revision}`)
		.waitFor();
	const download = page.waitForEvent("download", { timeout: 180000 });
	await page
		.getByRole("button", { name: "确认版本并导出", exact: true })
		.click();
	const file = await download;
	assert.match(file.suggestedFilename(), /\.mp4$/);
	const path = await file.path();
	const metadata = JSON.parse(
		execFileSync(
			ffprobe,
			["-v", "error", "-show_streams", "-show_format", "-of", "json", path],
			{ encoding: "utf8" },
		),
	);
	assert.ok(metadata.format.format_name.split(",").includes("mp4"));
	const video = metadata.streams.find(
		({ codec_type }) => codec_type === "video",
	);
	const audio = metadata.streams.find(
		({ codec_type }) => codec_type === "audio",
	);
	const { canvasSize, fps } = snapshot.settings;
	assert.deepEqual({ width: video.width, height: video.height }, canvasSize);
	assert.equal(video.codec_name, "h264");
	assert.equal(video.r_frame_rate, `${fps.numerator}/${fps.denominator}`);
	assert.equal(audio.codec_name, "aac");
	const expectedDuration = version.arrangement.segments.at(-1).timeline.endSec;
	assert.ok(
		Math.abs(Number(video.duration) - expectedDuration) <=
			(2 * fps.denominator) / fps.numerator,
	);
	execFileSync(ffmpeg, [
		"-v",
		"error",
		"-xerror",
		"-i",
		path,
		"-f",
		"null",
		"-",
	]);

	const selectedPicture = segmentElements[0].pictures[0].timeline;
	const midpoint = ({ startSec, endSec }) => (startSec + endSec) / 2;
	const samples = [
		selectedPicture,
		...segmentElements[4].subtitles.map(({ timeline }) => timeline),
	];
	const frames = samples.map((sample) => {
		const time = midpoint(sample);
		const rgb = execFileSync(ffmpeg, [
			"-v",
			"error",
			"-ss",
			String(time),
			"-i",
			path,
			"-frames:v",
			"1",
			"-vf",
			"scale=320:-2",
			"-pix_fmt",
			"rgb24",
			"-f",
			"rawvideo",
			"-",
		]);
		let upperBright = 0;
		let lowerBright = 0;
		for (let offset = 0; offset < rgb.length; offset += 3) {
			if (
				rgb[offset] <= 160 ||
				rgb[offset + 1] <= 160 ||
				rgb[offset + 2] <= 160
			)
				continue;
			if (offset < rgb.length / 2) upperBright++;
			else lowerBright++;
		}
		if (sample === selectedPicture) {
			assert.ok(upperBright > 500, `missing source footage at ${time}s`);
		} else {
			assert.ok(
				lowerBright > 40,
				`missing subtitle overlay sample at ${time}s`,
			);
		}
		return {
			time,
			upperBright,
			lowerBright,
			hash: createHash("sha256").update(rgb).digest("hex"),
		};
	});
	assert.equal(new Set(frames.map(({ hash }) => hash)).size, frames.length);
	const pcm = execFileSync(ffmpeg, [
		"-v",
		"error",
		"-i",
		path,
		"-t",
		String(selectedPicture.endSec),
		"-vn",
		"-ac",
		"1",
		"-f",
		"s16le",
		"-",
	]);
	let audioPeak = 0;
	for (let offset = 0; offset < pcm.length; offset += 2)
		audioPeak = Math.max(audioPeak, Math.abs(pcm.readInt16LE(offset)));
	assert.ok(
		audioPeak > 100,
		"the scene's source audio should be audible in the export",
	);
	return {
		number,
		sceneId,
		revision,
		beforePlayback,
		afterPlayback,
		bytes: statSync(path).size,
		duration: Number(video.duration),
		canvasSize,
		fps: video.r_frame_rate,
		video: video.codec_name,
		audio: audio.codec_name,
		audioPeak,
		frames,
	};
}

async function checkPreviewSettings({ canvasSize, background }) {
	await page.waitForFunction(
		({ canvasSize, background }) => {
			const expected = document.createElement("div").style;
			expected.background = background.color;
			return [...document.querySelectorAll("canvas")].some(
				(canvas) =>
					canvas.width === canvasSize.width &&
					canvas.height === canvasSize.height &&
					canvas.parentElement.style.background === expected.background,
			);
		},
		{ canvasSize, background },
	);
}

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
	assert.equal(version.segmentElements[4].pictures.length, 1);
	assert.ok(version.segmentElements[4].subtitles.length > 0);
	assert.equal(version.snapshot.scene.tracks.main.elements.length, 9);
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
	async function send(text, expected, state = "done") {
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
		assert.equal(await replyRows.last().getAttribute("data-state"), state);
	}
	const originalChicken = sourceFor(version, "剪鸡");
	const originalCrab = sourceFor(version, "剪蟹");
	await send(
		"只看换片方案：把剪蟹那段换掉",
		/V1 的调整方案[\s\S]*fixture-alt-crab\.mp4 原片 2\.5–5\.167 秒/,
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
	await send("把缺的剪鱼补上", /剪鱼.*原成片窗口为 0 秒.*请确认调整范围/, "error");
	assert.deepEqual(await savedState(projectId), state);
	await send("把剪蟹那段换成 V1 的剪蟹画面", /已保存视频 V3/);
	state = await savedState(projectId);
	const referenced = state.versions.find(({ number }) => number === 3);
	assert.equal(referenced.sourceVersionNumber, 1);
	assert.deepEqual(sourceFor(referenced, "剪蟹"), originalCrab);
	assert.equal(sourceFor(referenced, "剪鱼"), undefined);
	assert.deepEqual(
		referenced.segmentElements[2].subtitles,
		version.segmentElements[2].subtitles,
	);
	await send("删掉「蟹」", /已保存视频 V4/);
	state = await savedState(projectId);
	const revisedCopy = state.versions.find(({ number }) => number === 4);
	assert.equal(revisedCopy.arrangement.copy.text, copy.replace("蟹", ""));
	assert.deepEqual(sourceFor(revisedCopy, "剪蟹"), originalCrab);
	assert.deepEqual(sourceFor(revisedCopy, "剪鸡"), originalChicken);
	assert.equal(sourceFor(revisedCopy, "剪鱼"), undefined);
	assert.deepEqual(
		revisedCopy.segmentElements
			.filter(({ segmentId }) => segmentId !== "seg-3")
			.flatMap(({ pictures, subtitles }) => [
				pictures,
				subtitles.map(({ elementId, timeline }) => ({ elementId, timeline })),
			]),
		referenced.segmentElements
			.filter(({ segmentId }) => segmentId !== "seg-3")
			.flatMap(({ pictures, subtitles }) => [
				pictures,
				subtitles.map(({ elementId, timeline }) => ({ elementId, timeline })),
			]),
	);
	await send("回到 V1", /已保存视频 V5/);
	state = await savedState(projectId);
	const restored = state.versions.find(({ number }) => number === 5);
	assert.equal(restored.sourceVersionNumber, 1);
	assert.deepEqual(restored.arrangement.copy, version.arrangement.copy);
	assert.deepEqual(restored.segmentElements, version.segmentElements);
	assert.deepEqual(restored.snapshot.settings, version.snapshot.settings);
	assert.deepEqual(
		state.versions.find(({ number }) => number === 1),
		version,
		"restore and local edits must preserve the historical V1 record",
	);
	assert.equal(state.versions.length, 5);
	assert.equal(state.scenes.length, initial.scenes.length + 4);
	const estimatedCaptions = checkEstimatedCaptions(version);
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await page.getByRole("button", { name: "9:16", exact: true }).click();
	await page
		.getByRole("combobox")
		.filter({ hasText: /帧\/秒/ })
		.click();
	await page.getByRole("option", { name: "24 帧/秒", exact: true }).click();
	await page.getByRole("tab", { name: "背景", exact: true }).click();
	await page.getByRole("button", { name: "颜色", exact: true }).click();
	await page
		.getByRole("button", { name: "选择背景 #ffffff", exact: true })
		.click();
	await page.getByRole("tab", { name: "项目信息", exact: true }).click();
	const liveSettings = {
		...state.settings,
		canvasSize: { width: 1080, height: 1920 },
		fps: { numerator: 24, denominator: 1 },
		background: { type: "color", color: "#ffffff" },
	};
	await checkPreviewSettings(liveSettings);
	state = { ...state, settings: liveSettings };
	const exports = [await exportVersion(version), await exportVersion(restored)];
	assert.deepEqual(exports[0].frames, exports[1].frames);
	assert.deepEqual(await savedState(projectId), state);
	await page
		.getByRole("button", { name: restored.snapshot.scene.name, exact: true })
		.locator("..")
		.locator('button[aria-haspopup="dialog"]')
		.click();
	await page
		.getByRole("dialog", { name: "场景" })
		.getByRole("button", { name: "主场景", exact: true })
		.click();
	await page.keyboard.press("Escape");
	await checkPreviewSettings(liveSettings);
	await page.getByRole("button", { name: "查看视频 V5", exact: true }).click();
	await page.getByRole("dialog", { name: /视频 V5 ·/ }).waitFor();
	await page.keyboard.press("Escape");
	await checkPreviewSettings(restored.snapshot.settings);
	await page.getByRole("combobox").filter({ hasText: "24 帧/秒" }).click();
	await page.getByRole("option", { name: "25 帧/秒", exact: true }).click();
	const settingsAfterEdit = {
		...liveSettings,
		fps: { numerator: 25, denominator: 1 },
	};
	await checkPreviewSettings(settingsAfterEdit);
	state = { ...state, settings: settingsAfterEdit };
	const saveDeadline = Date.now() + 10000;
	let savedAfterEdit = await savedState(projectId);
	while (
		savedAfterEdit.settings.fps.numerator !== 25 &&
		Date.now() < saveDeadline
	) {
		await delay(100);
		savedAfterEdit = await savedState(projectId);
	}
	assert.equal(
		savedAfterEdit.settings.fps.numerator,
		25,
		"project settings did not autosave",
	);
	assert.deepEqual(savedAfterEdit, state);
	assert.deepEqual(calls.slice(10), [
		"select_semantic_segment:剪蟹",
		"reanalyze",
		"select_semantic_segment:剪鱼",
		"captions",
	]);
	searchLonger = true;
	await send(
		"把剪鸡那段换掉",
		/延长 1 秒[\s\S]*受影响画面「剪蟹（夹具）」在成片 9–11\.667 秒（占用主轨）[\s\S]*请先指明允许调整的范围/,
	);
	assert.equal(
		calls.filter((call) => call === "select_semantic_segment:剪鸡").length,
		2,
	);
	const expansionBlocked = await replyRows.last().innerText();
	assert.deepEqual(await savedState(projectId), state);
	await send(
		"把剪蟹那段换掉",
		/延长 1 秒[\s\S]*延长会越过本段时间窗[\s\S]*请先指明允许调整的范围/,
	);
	const expansionBeyondEnd = await replyRows.last().innerText();
	assert.deepEqual(await savedState(projectId), state);
	const legacyTaskId = "v31-published-fixture";
	const legacySubtitle = "旧版分镜字幕";
	await page.evaluate(
		async ({
			projectId,
			legacyTaskId,
			legacySubtitle,
			scene,
			settings,
			product,
			skuId,
		}) => {
			const version = {
				number: 1,
				operationId: "v31-publish",
				sceneId: scene.id,
				revision: "v31-fixture",
				createdAt: 1,
			};
			const task = {
				id: legacyTaskId,
				projectId,
				revision: 1,
				updatedAt: 1,
				sceneId: scene.id,
				query: "创建分镜",
				productId: product.id,
				productName: product.name,
				skuId,
				skuName: product.skus[0].name,
				engine: "codex",
				clips: {},
				failures: {},
				focus: "使用演示",
				focusSuggested: false,
				method: "v3.1",
				versions: [version],
				shots: [
					{
						conditionsProtocol: "v3.1",
						id: "shot-1",
						productId: product.id,
						skuId,
						section: "开头",
						duration: 1,
						transition: 0,
						visual: "展示厨房剪刀",
						subject: "厨房剪刀",
						action: "展示",
						shotSize: "近景",
						camera: "固定",
						subtitle: legacySubtitle,
						voiceover: legacySubtitle,
						keywords: [],
						tags: [],
						candidateIds: [],
						selectedIds: [],
						gap: "",
					},
				],
			};
			await new Promise((resolve, reject) => {
				const request = indexedDB.open("opencut-ad-storyboards");
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result;
					const transaction = db.transaction(
						["tasks", "storyboardWrites"],
						"readwrite",
					);
					transaction.oncomplete = () => {
						db.close();
						resolve();
					};
					transaction.onabort = () => {
						db.close();
						reject(transaction.error);
					};
					transaction.objectStore("tasks").put(task);
					transaction
						.objectStore("storyboardWrites")
						.put({ task, version, scene, settings }, [
							"version",
							projectId,
							legacyTaskId,
							1,
						]);
				};
			});
		},
		{
			projectId,
			legacyTaskId,
			legacySubtitle,
			scene: initial.scenes[0],
			settings: restored.snapshot.settings,
			product,
			skuId,
		},
	);
	newTasksEnabled = false;
	const callCountBeforeStop = calls.length;
	await send(
		"用这段文案生成视频，商品是瑞士力康磁吸厨房剪刀。",
		/文案直剪的新任务入口已关闭/,
	);
	assert.equal(
		calls.length,
		callCountBeforeStop,
		"creation stop must precede model and media calls",
	);
	const editorUrl = new URL(page.url());
	editorUrl.search = new URLSearchParams({
		videoTask: restored.arrangement.taskId,
		videoVersion: String(restored.number),
	});
	await page.goto(editorUrl.href);
	await page
		.getByRole("dialog", { name: /视频 V5 ·/ })
		.getByText(/fixture-scissors\.mp4 · 原片/)
		.first()
		.waitFor();
	editorUrl.search = new URLSearchParams({
		storyboard: legacyTaskId,
		version: "1",
	});
	await page.goto(editorUrl.href);
	const history = page.getByRole("dialog", { name: "历史工程记录 V1" });
	await history.getByText(legacySubtitle, { exact: true }).waitFor();
	assert.equal(await history.getByRole("button", { name: /编辑分镜|确认生成|恢复分镜/ }).count(), 0);
	assert.deepEqual(await savedState(projectId), state);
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
			estimatedCaptions,
			exports,
			liveSettings,
			settingsAfterEdit,
			overWindowReplacement: {
				blocked: expansionBlocked,
				beyondEnd: expansionBeyondEnd,
				unchangedVersion: restored.number,
			},
			creationStop: {
				blockedNewTask: true,
				existingSemanticVersion: restored.number,
				existingLegacyVersion: 1,
			},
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
	await page.context().close();
	await browser.close();
}
