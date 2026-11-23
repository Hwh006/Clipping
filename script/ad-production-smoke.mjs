// Run after bun run build:web. An optional first argument selects another built checkout.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const build = resolve(process.argv[2] ?? checkout);
const web = join(build, "apps/web");
const toolkit = resolve(checkout, "../OpenFilm-Ads");
const indexSmoke = process.env.OPENCUT_V03_SMOKE === "1";
const sample = join(build, "verification/ad-workbench/kitchen-scissors.mp4");
const ffmpeg = join(toolkit, "packages/openfilm/.dev/tools/bin/ffmpeg");
const ffprobe = join(toolkit, "packages/openfilm/.dev/tools/bin/ffprobe");
const next = createRequire(join(web, "package.json")).resolve(
	"next/dist/bin/next",
);
const { chromium } = createRequire(
	join(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
const { initializeHome } = await import(
	pathToFileURL(join(build, "script/ad-library/seed.mjs"))
);
await Promise.all([
	access(join(web, ".next/BUILD_ID")),
	access(indexSmoke ? ffmpeg : sample),
]);

const scratch = await mkdtemp(join(tmpdir(), "opencut-production-smoke-"));
const home = join(scratch, "library");
const fixture = join(scratch, "empty-fixture");
let server, serverExited, browser, cleaning, provider;
let providerCalls = 0;
let selectionCalls = 0;

function cleanup() {
	return (cleaning ??= (async () => {
		try {
			await browser?.close();
		} finally {
			if (server && server.exitCode === null && server.signalCode === null) {
				server.kill("SIGTERM");
				const force = setTimeout(() => server.kill("SIGKILL"), 5000);
				try {
					await serverExited;
				} finally {
					clearTimeout(force);
				}
			}
			if (provider) await new Promise((done) => provider.close(done));
			await rm(scratch, { recursive: true, force: true });
		}
	})());
}
for (const [signal, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
])
	process.once(signal, () => {
		void cleanup().finally(() => process.exit(code));
	});

async function acceptIndex({ origin, context, page, editorPath }) {
	const projectId = editorPath.split("/").at(-1);
	const request = context.request;
	async function command(name, data) {
		const response = await request.post(
			origin +
				"/api/ad-library/command/" +
				name +
				"?projectId=" +
				encodeURIComponent(projectId),
			{ data },
		);
		assert.equal(response.status(), 200, await response.text());
		return response.json();
	}
	const input = join(scratch, "v03-input.mp4");
	execFileSync(ffmpeg, [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=108x192:rate=20",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=330:sample_rate=48000",
		"-t",
		"3",
		"-c:v",
		"libx264",
		"-c:a",
		"aac",
		"-pix_fmt",
		"yuv420p",
		input,
	]);
	const unclassified = await request.post(
		origin + "/api/ad-library/upload?name=v03-unclassified.mp4",
		{ data: await readFile(input) },
	);
	assert.equal(unclassified.status(), 200, await unclassified.text());
	assert.equal((await unclassified.json()).contentType, null);
	const product = await command("saveProduct", {
		name: "验收器具",
		sellingPoints: "铰链",
	});
	const sku = await command("saveSku", {
		productId: product.productId,
		name: "标准款",
	});
	await command("saveMediaProfile", {
		providerRef: "openai",
		modelId: "gpt-6-luna",
		acceptedMediaTypes: ["video"],
	});
	const upload = await request.post(
		origin +
			"/api/ad-library/upload?name=v03-input.mp4&uploadCategory=" +
			encodeURIComponent("产品展示") +
			"&skuId=" +
			sku.skuId,
		{ data: await readFile(input) },
	);
	assert.equal(upload.status(), 200, await upload.text());
	const { assetId } = await upload.json();
	let asset;
	for (let i = 0; i < 100; i++) {
		asset = await command("getAsset", { assetId });
		if (asset.status === "completed" || asset.status === "failed") break;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.equal(asset.outputKind, "clip_index", JSON.stringify(asset));
	assert.equal(asset.contentType, "产品展示");
	assert.equal(asset.indexSegments.length, 2);
	assert.deepEqual(asset.segments, []);
	await page.reload();
	await page.getByRole("button", { name: "媒体", exact: true }).click();
	const tabs = page.getByRole("tablist", { name: "素材分类" });
	const sourceCard = page
		.getByRole("listbox", { name: "素材" })
		.getByRole("option", { name: "v03-input.mp4", exact: true });
	await tabs.getByRole("tab", { name: "操作演示" }).click();
	await sourceCard.waitFor({ state: "hidden" });
	await tabs.getByRole("tab", { name: "产品展示" }).click();
	await sourceCard.click();
	const detail = page.getByRole("region", { name: "素材详情" });
	await detail.getByText("产品展示", { exact: true }).waitFor();
	await detail.getByText(/刀头不清楚/).waitFor();
	await detail.getByRole("button", { name: "关闭素材详情" }).click();
	await tabs.getByRole("tab", { name: "全部" }).click();
	await page
		.getByRole("listbox", { name: "素材" })
		.getByRole("option", { name: "v03-unclassified.mp4", exact: true })
		.click();
	await detail.getByText("未分类", { exact: true }).waitFor();
	await detail.getByRole("button", { name: "关闭素材详情" }).click();
	await page.getByLabel("对话引擎").selectOption("local");
	const box = page.getByLabel("给剪辑 Agent 发消息");
	const message =
		"请按已有脚本起草验收器具 标准款的广告分镜，侧重外观展示。\n" +
		"0–2s 画面：铰链；字幕：部件特写；标签：展示对象/铰链";
	await box.fill(message);
	await box.press("Enter");
	const answer = page.locator('[data-role="assistant"]').last();
	await answer.waitFor();
	await page.waitForFunction(() =>
		["done", "error"].includes(
			Array.from(document.querySelectorAll('[data-role="assistant"]'))
				.at(-1)
				?.getAttribute("data-state"),
		),
	);
	const responseText = await answer.innerText();
	if (/有现成的广告文案/.test(responseText)) {
		await box.fill("没有文案");
		await box.press("Enter");
	}
	await page
		.getByRole("button", { name: "查看分镜脚本", exact: true })
		.last()
		.click({ timeout: 12000 });
	const board = page.getByRole("dialog", { name: "分镜脚本" });
	const read = (db, table) =>
		page.evaluate(
			({ db, table }) =>
				new Promise((resolve, reject) => {
					const open = indexedDB.open(db);
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const value = open.result
							.transaction(table)
							.objectStore(table)
							.getAll();
						value.onsuccess = () => {
							open.result.close();
							resolve(value.result);
						};
						value.onerror = () => reject(value.error);
					};
				}),
			{ db, table },
		);

	const [savedDraft] = await read("opencut-ad-storyboards", "tasks");
	const [selectedShot] = savedDraft.shots;
	assert.equal(selectedShot.selection.source, "skill");
	assert.equal(selectedShot.selection.queryId, selectedShot.search.queryId);
	assert.equal(
		selectedShot.selection.publishRevision,
		selectedShot.search.publishRevision,
	);
	assert.deepEqual(selectedShot.selectedIds, selectedShot.candidateIds);
	assert.equal(selectedShot.selectedIds.length, 1);
	assert.equal(selectedShot.chosenRange, undefined);
	await page.goto(
		origin + editorPath + "?storyboard=" + encodeURIComponent(savedDraft.id),
	);
	await board.waitFor();
	const [reopenedDraft] = await read("opencut-ad-storyboards", "tasks");
	assert.deepEqual(reopenedDraft.shots[0].selection, selectedShot.selection);
	assert.deepEqual(
		reopenedDraft.shots[0].selectedIds,
		selectedShot.selectedIds,
	);
	await board
		.getByRole("button", { name: /段候选/ })
		.first()
		.click();
	const candidates = page.getByRole("dialog", { name: /视频候选/ });
	await candidates.getByRole("button", { name: /代表帧/ }).waitFor();
	const out = candidates.getByRole("slider", { name: "出点" });
	await out.focus();
	await out.press("ArrowLeft");
	assert.equal(Number(await out.inputValue()), 2);
	await candidates.getByRole("button", { name: "保存选段" }).click();
	await candidates.waitFor({ state: "hidden" });
	let task = (await read("opencut-ad-storyboards", "tasks"))[0];
	assert.equal(task.shots[0].chosenRange.sourceIn, 0.5);
	assert.equal(task.shots[0].chosenRange.sourceOut, 2);
	await board.getByRole("button", { name: "生成", exact: true }).click();
	await board.waitFor({ state: "hidden", timeout: 60000 });
	task = (await read("opencut-ad-storyboards", "tasks"))[0];
	assert.equal(task.receipt.shots[0].segments[0].sourceIn, 0.5);
	assert.equal(task.receipt.shots[0].segments[0].sourceOut, 2);
	await page.getByRole("button", { name: "导出", exact: true }).click();
	const pending = page.waitForEvent("download", { timeout: 90000 });
	await page
		.getByRole("button", { name: "确认版本并导出", exact: true })
		.click();
	const output = join(scratch, "v03-output.mp4");
	await (await pending).saveAs(output);
	const probe = JSON.parse(
		execFileSync(
			ffprobe,
			[
				"-v",
				"error",
				"-of",
				"json",
				"-show_entries",
				"format=duration:stream=codec_name,width,height",
				output,
			],
			{ encoding: "utf8" },
		),
	);
	assert.ok(
		probe.streams.some(
			({ codec_name, width, height }) =>
				codec_name === "h264" && width === 1080 && height === 1920,
		),
		JSON.stringify(probe),
	);
	assert.ok(
		probe.streams.some(({ codec_name }) => codec_name === "aac"),
		JSON.stringify(probe),
	);
	assert.ok(Math.abs(Number(probe.format.duration) - 1.5) < 0.1);
	execFileSync(ffmpeg, ["-v", "error", "-i", output, "-f", "null", "-"]);
	const paths = await readdir(join(home, "media", "assets", "ad-library"), {
		recursive: true,
	});
	const videos = paths.filter((path) => path.endsWith(".mp4"));
	assert.equal(videos.length, 2);
	assert.ok(videos.every((path) => path.startsWith("originals/")));
	assert.equal(providerCalls, 1);
	assert.equal(selectionCalls, 2);
	const jobs = await read("opencut-confirmed-ad-exports", "jobs");
	assert.equal(jobs.filter((job) => job.state === "rendered").length, 1);
	console.log(
		JSON.stringify({
			index: asset.indexSegments.length,
			range: [0.5, 2],
			probe,
			intermediateVideos: 0,
			providerCalls,
			selectionCalls,
			selectionPersistedAcrossReload: true,
		}),
	);
}

try {
	await mkdir(fixture);
	await initializeHome(home, fixture, false);
	if (indexSmoke) {
		provider = createServer(async (req, res) => {
			const parts = [];
			for await (const chunk of req) parts.push(chunk);
			const data = JSON.parse(Buffer.concat(parts));
			const reply = (value) =>
				res.end(
					JSON.stringify({
						status: "completed",
						output: [
							{
								type: "message",
								content: [{ type: "output_text", text: JSON.stringify(value) }],
							},
						],
					}),
				);
			const payload = JSON.parse(data.input[0].content[0].text);
			const shape = data.text.format.schema.properties;
			if (shape.assetMatches || shape.selected) {
				selectionCalls++;
				assert.equal(data.input[0].content.length, 1);
				if (shape.assetMatches)
					return reply({
						assetMatches: payload.assets.map(({ assetId }) => ({
							assetId,
							reason: "原片有铰链特写",
						})),
					});
				assert.match(payload.copy, /部件特写/);
				assert.equal(payload.shot, 1);
				const [{ rangeId }] = payload.assets[0].segments;
				return reply({
					selected: [
						{ rangeId, fromSec: 0.5, toSec: 2.5, reason: "铰链在这段清楚可见" },
					],
					missing: null,
				});
			}
			assert.ok(data.text.format.schema.properties.segments);
			providerCalls++;
			const { durationSec } = payload;
			const segments = [
				{
					fromSec: 0,
					toSec: 0.5,
					description: "主体失焦",
					usability: "unusable",
					reason: "刀头不清楚",
				},
				{
					fromSec: 0.5,
					toSec: durationSec,
					description: "铰链特写清楚",
					usability: "usable",
					reason: null,
				},
			];
			const analysis = {
				timeBase: "source_seconds",
				description: "展示铰链",
				tags: ["展示对象/铰链"],
				segments,
			};
			reply(analysis);
		});
		await new Promise((ready) => provider.listen(0, "127.0.0.1", ready));
	}
	// Port zero lets the OS reserve a fresh loopback port for this server.
	server = spawn(
		process.execPath,
		[next, "start", "--hostname", "127.0.0.1", "--port", "0"],
		{
			cwd: web,
			env: {
				...process.env,
				NODE_ENV: "production",
				NEXT_TELEMETRY_DISABLED: "1",
				OPENCUT_AD_HOME: home,
				OPENCUT_AD_FIXTURE: fixture,
				OPENCUT_AD_TOOLKIT: toolkit,
				...(provider
					? {
							OPENFILM_HOME: scratch,
							OPENFILM_AD_LUNA_TRANSPORT: "api",
							OPENAI_API_KEY: "fixture",
							OPENFILM_OPENAI_URL:
								"http://127.0.0.1:" + provider.address().port,
						}
					: {}),
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	serverExited = new Promise((done) => server.once("close", done));
	let timer;
	const origin = await new Promise((ready, fail) => {
		timer = setTimeout(
			() =>
				fail(
					new Error("Next did not announce a local address within 30 seconds"),
				),
			30_000,
		);
		let output = "";
		function read(chunk) {
			output = (output + chunk.toString()).slice(-4000);
			const match = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output);
			if (match) ready(match[1]);
		}
		server.stdout.on("data", read);
		server.stderr.on("data", read);
		server.once("error", fail);
		serverExited.then((code) =>
			fail(new Error("Next exited (" + code + "): " + output)),
		);
	}).finally(() => clearTimeout(timer));

	browser = await chromium.launch({ channel: "chrome", headless: true });
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const errors = [];
	const page = await context.newPage();
	page.on("pageerror", (error) => errors.push(error.message));
	const health = await context.request.get(origin + "/api/health");
	assert.equal(health.status(), 200);
	assert.equal(await health.text(), "OK");
	const projects = await page.goto(origin + "/projects");
	assert.equal(projects.status(), 200);
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	await page.getByRole("banner", { name: "项目栏" }).waitFor();
	await page.getByText("请开始对话", { exact: true }).waitFor();
	const editorPath = new URL(page.url()).pathname;
	const catalog = await context.request.get(
		origin +
			"/api/ad-library/catalog?projectId=" +
			encodeURIComponent(editorPath.split("/").at(-1)),
	);
	assert.equal(catalog.status(), 200, (await catalog.text()).slice(0, 220));
	assert.deepEqual((await catalog.json()).products, []);

	if (indexSmoke) {
		await acceptIndex({ origin, context, page, editorPath });
		assert.deepEqual(errors, []);
	} else {
		const [chooser] = await Promise.all([
			page.waitForEvent("filechooser"),
			page.getByRole("button", { name: "导入", exact: true }).click(),
		]);
		await chooser.setFiles(sample);
		const imported = page.getByText(basename(sample), { exact: true }).first();
		await imported.waitFor();
		const reopened = await page.reload();
		assert.equal(reopened.status(), 200);
		assert.equal(new URL(page.url()).pathname, editorPath);
		await imported.waitFor();
		assert.deepEqual(errors, []);
		console.log(
			JSON.stringify({
				projects: projects.status(),
				editor: editorPath,
				health: health.status(),
				catalog: catalog.status(),
				reopenedImportedMedia: basename(sample),
				pageErrors: errors,
			}),
		);
	}
} finally {
	await cleanup();
}
