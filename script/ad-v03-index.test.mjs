import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { initializeHome } from "./ad-library/seed.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const engine = resolve(root, "../../OpenFilm-Ads");
const bin = join(engine, "packages/openfilm/.dev/tools/bin");
const ffmpeg = join(bin, "ffmpeg");
const available = spawnSync(ffmpeg, ["-version"]).status === 0;

test(
	"Classic publishes a new index and serves authorized original ranges and frames",
	{ skip: !available },
	async (t) => {
		const scratch = await mkdtemp(join(tmpdir(), "opencut-v03-"));
		t.after(() => rm(scratch, { recursive: true, force: true }));
		const fixture = join(scratch, "empty");
		await mkdir(fixture);
		await initializeHome(join(scratch, "library"), fixture, false);
		for (const [key, value] of Object.entries({
			OPENCUT_AD_HOME: join(scratch, "library"),
			OPENCUT_AD_FIXTURE: fixture,
			OPENCUT_AD_TOOLKIT: engine,
			OPENFILM_HOME: scratch,
			OPENFILM_AD_LUNA_TRANSPORT: "api",
			OPENAI_API_KEY: "fixture",
			OPENFILM_OPENAI_URL: "http://127.0.0.1:1",
		})) {
			const previous = process.env[key];
			process.env[key] = value;
			t.after(() => {
				if (previous === undefined) delete process.env[key];
				else process.env[key] = previous;
			});
		}
		const requests = [];
		t.mock.method(globalThis, "fetch", async (url, options) => {
			assert.equal(url, "http://127.0.0.1:1/v1/responses");
			const request = JSON.parse(options.body);
			requests.push(request);
			const content = request.input[0].content;
			const reply = (value) => Response.json({
				status: "completed",
				output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }],
			});
			const requestShape = request.text.format.schema.properties;
			if (requestShape.assetMatches || requestShape.selected) {
				assert.equal(content.length, 1);
				const payload = JSON.parse(content[0].text);
				assert.match(request.instructions, /分镜素材选段/);
				if (requestShape.assetMatches) return reply({
					assetMatches: payload.assets.map(({ assetId }) => ({ assetId, reason: "原片展示铰链" })),
				});
				assert.equal(payload.assets[0].segments.length, 1);
				assert.equal(payload.copy, "全文第一行\n换个说法找转轴");
				const [segment] = payload.assets[0].segments;
				return reply({
					selected: [{ rangeId: segment.rangeId, fromSec: 0.75, toSec: 1.5, reason: "部件特征清楚" }],
					missing: null,
				});
			}
			const { durationSec, frameTimesSec } = JSON.parse(content[0].text);
			assert.equal(frameTimesSec.length, content.length - 1);
			assert.ok(request.text.format.schema.properties.segments);
			assert.ok(!request.text.format.schema.properties.usableRanges);
			assert.ok(!request.text.format.schema.properties.contentTypes);
			assert.deepEqual(
				Object.keys(
					request.text.format.schema.properties.segments.items.properties,
				).sort(),
				["description", "displayCount", "fromSec", "reason", "toSec", "usability"],
			);
			const analysis = {
				timeBase: "source_seconds",
				description: "器具细节",
				tags: ["展示/铰链", "颜色/黄色"],
				segments: [
					{
						fromSec: 0,
						toSec: 0.5,
						description: "主体失焦",
						usability: "unusable",
						reason: "无法看清边缘", displayCount: null,
					},
					{
						fromSec: 0.5,
						toSec: durationSec,
						description: "铰链和握柄清楚可见",
						usability: "usable",
						reason: null, displayCount: "single",
					},
				],
			};
			return reply(analysis);
		});
		const source = join(scratch, "sample.mp4");
		execFileSync(ffmpeg, [
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"testsrc2=size=96x160:rate=10",
			"-t",
			"2",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			source,
		]);
		const { handle } = await import("./ad-library/local-library.mjs");
		function send(path, { method = "GET", body, headers = {} } = {}) {
			const url = new URL(path, "http://localhost");
			return handle(
				new Request(url, {
					method,
					body,
					headers: { host: "localhost", ...headers },
				}),
				url.pathname.replace("/api/ad-library/", "").split("/"),
			);
		}
		async function command(name, input, projectId = "editor-a") {
			const response = await send(
				"/api/ad-library/command/" + name + "?projectId=" + projectId,
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(input),
				},
			);
			const value = await response.json();
			assert.equal(response.status, 200, JSON.stringify(value));
			return value;
		}
		const product = await command("saveProduct", {
			name: "素材夹具",
			sellingPoints: "部件清楚",
		});
		const sku = await command("saveSku", {
			productId: product.productId,
			name: "样品",
		});
		await command("saveMediaProfile", {
			providerRef: "openai",
			modelId: "gpt-6-luna",
			acceptedMediaTypes: ["video"],
		});
		const upload = await send(
			"/api/ad-library/upload?name=sample.mp4&uploadCategory=" +
				encodeURIComponent("产品展示") +
				"&skuId=" +
				sku.skuId,
			{ method: "POST", body: await readFile(source) },
		);
		assert.equal(upload.status, 200, await upload.clone().text());
		const { assetId } = await upload.json();
		let asset;
		for (let i = 0; i < 100; i++) {
			asset = await command("getAsset", { assetId });
			if (asset.status === "completed" || asset.status === "failed") break;
			await wait(40);
		}
		assert.equal(asset.status, "completed", JSON.stringify(asset));
		assert.equal(asset.outputKind, "clip_index");
		assert.equal(asset.contentType, "产品展示");
		assert.deepEqual(asset.tags, ["展示对象/铰链"]);
		assert.equal(asset.indexSegments[0].reason, "无法看清边缘");
		assert.deepEqual(asset.segments, []);
		assert.deepEqual(asset.indexSegments.map((segment) => segment.displayCount), [null, "single"]);
		const criteria = { description: "握柄清楚", category: "产品展示" };
		const found = await command("find_clips", {
			targetSkuId: sku.skuId,
			criteria,
			shotId: "s1",
			criteriaRevision: 1,
			selection: { shot: 2, total: 2, copy: "全文第一行\n换个说法找转轴", visual: "找转轴", durationSec: 1 },
		});
		assert.equal(found.projectId, "editor-a");
		assert.equal(found.matches.length, 1);
		assert.equal(found.candidates[0].ranges[0].sourceIn, 0.75);
		assert.equal(found.selected[0].toSec, 1.5);
		const writeback = {
			projectId: found.projectId,
			shotId: found.shotId,
			queryId: found.queryId,
			criteriaRevision: found.criteriaRevision,
			publishRevision: found.publishRevision,
			selected: found.selected,
			assetMatches: found.assetMatches,
			fallback: found.fallback,
		};
		const invalidSelection = await command("applyShotSelection", {
			...writeback,
			selected: [{ ...found.selected[0], toSec: asset.durationSec + 1 }],
		});
		assert.equal(invalidSelection.accepted, false);
		assert.match(invalidSelection.rejectedReasons[0].reason, /超出索引时码/);
		const staleSelection = await send(
			"/api/ad-library/command/applyShotSelection?projectId=editor-a",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ ...writeback, criteriaRevision: 0 }),
			},
		);
		assert.equal(staleSelection.status, 409);
		assert.equal((await staleSelection.json()).code, "STALE_SELECTION");
		const receipt = await command("applyShotSelection", writeback);
		assert.equal(receipt.accepted, true);
		assert.deepEqual(receipt.selected, found.selected);
		assert.deepEqual(receipt.selectedIds, [found.selected[0].rangeId]);
		assert.equal(receipt.selection.source, "skill");
		assert.equal(receipt.selection.queryId, found.queryId);
		assert.deepEqual(await command("applyShotSelection", writeback), receipt);
		const snapshot = await (
			await send("/api/ad-library/catalog?projectId=editor-a")
		).json();
		assert.equal(snapshot.clips[0].previewUrl, "");
		assert.equal(snapshot.clips[0].sourceUrl, found.candidates[0].sourceUrl);
		assert.equal(
			snapshot.clips[0].sourceFingerprint,
			snapshot.sources[0].fingerprint,
		);
		const frames = await command("get_frames", {
			assetId,
			publishedRunId: asset.publishedRunId,
			times: [0.51],
		});
		assert.equal(frames.frames[0].frameAtSec, 1);
		const frameUrl = frames.frames[0].frameRef;
		const frame = await send(frameUrl);
		assert.equal(frame.status, 200);
		assert.equal((await frame.arrayBuffer()).byteLength > 0, true);
		await command(
			"setProjectAssetsExcluded",
			{ assetIds: [assetId], excluded: true },
			"editor-b",
		);
		const other = frameUrl.replace("editor-a", "editor-b");
		assert.equal((await send(other)).status, 404);
		assert.equal(
			(
				await command(
					"find_clips",
					{ targetSkuId: sku.skuId, criteria },
					"editor-b",
				)
			).outcome,
			"empty",
		);
		assert.equal(requests.length, 3);
		const range = {
			assetId,
			runId: asset.publishedRunId,
			fromSec: 0.5,
			toSec: asset.durationSec,
		};
		const updated = await command("setOpeningTags", {
			...range,
			expectedRevision: 0,
			openingTags: ["部件细节开场"],
		});
		assert.equal(updated.openingRevision, 1);
		assert.deepEqual(updated.openingTags, ["部件细节开场"]);
		const denied = await send(
			"/api/ad-library/command/setOpeningTags?projectId=editor-b",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					...range,
					expectedRevision: 1,
					openingTags: [],
				}),
			},
		);
		assert.equal(denied.status, 404);
		const db = new DatabaseSync(join(scratch, "library", "ad.sqlite"), {
			readOnly: true,
		});
		t.after(() => db.close());
		const row = db
			.prepare("SELECT contentType,tags FROM ad_asset_index WHERE runId=?")
			.get(asset.publishedRunId);
		assert.equal(row.contentType, "产品展示");
		assert.deepEqual(JSON.parse(row.tags), ["展示对象/铰链"]);
		assert.deepEqual(
			db
				.prepare(
					"SELECT category,tags FROM ad_clip_index WHERE runId=? ORDER BY ordinal",
				)
				.all(asset.publishedRunId)
				.map((item) => [item.category, item.tags]),
			[
				["", "[]"],
				["", "[]"],
			],
		);
		await command("deleteLibraryAssets", {
			assetIds: [assetId],
			confirmed: true,
		});
		assert.equal(
			db.prepare("SELECT COUNT(*) AS n FROM ad_asset_index").get().n,
			0,
		);
		assert.equal(
			db.prepare("SELECT COUNT(*) AS n FROM ad_asset_opening_override").get().n,
			0,
		);
	},
);
