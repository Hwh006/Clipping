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
const indexSmoke = process.env.OPENCUT_V03_SMOKE === "1";
const sample = join(build, "verification/ad-workbench/kitchen-scissors.mp4");
const ffmpeg = "ffmpeg";
const ffprobe = "ffprobe";
const next = createRequire(join(web, "package.json")).resolve(
	"next/dist/bin/next",
);
const { chromium } = createRequire(import.meta.url)("playwright-core");
const { initializeHome } = await import(
	pathToFileURL(join(build, "script/ad-library/seed.mjs"))
);
await access(join(web, ".next/BUILD_ID"));
if (indexSmoke) {
	for (const tool of [ffmpeg, ffprobe])
		execFileSync(tool, ["-version"], { stdio: "ignore" });
} else {
	await access(sample);
}

const scratch = await mkdtemp(join(tmpdir(), "opencut-production-smoke-"));
const home = join(scratch, "library");
const fixture = join(scratch, "empty-fixture");
let server, serverExited, browser, cleaning, provider;
let providerCalls = 0;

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
	const { taskId } = await command("lookup_product", { skuId: sku.skuId });
	const scope = { protocol: "v3.2", taskId, skuId: sku.skuId };
	const found = await command("clip_search", { ...scope, terms: ["铰链"], tags: [] });
	assert.equal(found.candidates[0].assetId, assetId);
	const frameResult = await command("get_frames", {
		...scope,
		assetId,
		publishedRunId: asset.publishedRunId,
		times: [0.51],
	});
	const frame = await request.get(origin + frameResult.frames[0].frameRef);
	assert.equal(frame.status(), 200);
	assert.equal(frame.headers()["content-type"], "image/jpeg");
	assert.ok((await frame.body()).length > 0);

	await tabs.getByRole("tab", { name: "产品展示" }).click();
	await sourceCard.hover();
	await sourceCard.getByRole("button", { name: "将v03-input.mp4添加到时间线", exact: true }).click();
	const exportButton = page.getByRole("button", { name: "导出", exact: true });
	await exportButton.first().click();
	const download = page.waitForEvent("download", { timeout: 90000 });
	await exportButton.last().click();
	const output = join(scratch, "v03-output.mp4");
	await (await download).saveAs(output);
	const probe = JSON.parse(execFileSync(
		ffprobe,
		["-v", "error", "-show_entries", "format=duration:stream=codec_name", "-of", "json", output],
		{ encoding: "utf8" },
	));
	const seconds = Number(probe.format.duration);
	assert.ok(Math.abs(seconds - 3) < 0.15, String(seconds));
	assert.ok(probe.streams.some(({ codec_name }) => codec_name === "h264"));
	assert.ok(probe.streams.some(({ codec_name }) => codec_name === "aac"));
	execFileSync(ffmpeg, ["-v", "error", "-xerror", "-i", output, "-f", "null", "-"]);
	const paths = await readdir(join(home, "media", "assets", "ad-library"), { recursive: true });
	const videos = paths.filter((path) => path.endsWith(".mp4"));
	assert.equal(videos.length, 2);
	assert.ok(videos.every((path) => path.startsWith("originals/")));
	assert.equal(providerCalls, 1);
	console.log(JSON.stringify({
		indexedSegments: asset.indexSegments.length,
		source: found.candidates[0].sourceName,
		frame: frame.status(),
		nativeTimelineExportSec: seconds,
		fullDecodeSucceeded: true,
		providerCalls,
	}));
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
					displayCount: null,
				},
				{
					fromSec: 0.5,
					toSec: durationSec,
					description: "铰链特写清楚",
					usability: "usable",
					reason: null,
					displayCount: "single",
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
