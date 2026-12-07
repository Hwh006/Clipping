import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { initializeHome } from "./ad-library/seed.mjs";
import { activateDialogueSkill } from "../skills/registry.mjs";

const ffmpeg = "ffmpeg";
const available = [ffmpeg, "ffprobe"].every(
	(tool) => spawnSync(tool, ["-version"]).status === 0,
);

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
		let indexDescriptions;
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
			if (requestShape.action?.enum?.includes("clip_search")) {
				const payload = JSON.parse(content[0].text);
				assert.match(request.instructions, /N4 文案配画面与初剪编排/);
				const { activeTarget, candidates, images } = payload;
				const structure = activeTarget.id === "structure";
				const base = { action: "resolve", assetId: "", times: [], terms: [], supplement: false,
					observation: "", gap: "", nextCheck: "", outcome: "", detail: "", candidateDecisions: [], pictures: [] };
				if (!candidates.length)
					return reply({ ...base, action: "clip_search", terms: [structure ? "固定部件" : "手柄开合"] });
				const asset = candidates.find(({ sourceName }) => sourceName === (structure ? "structure.mp4" : "handle.mp4"));
				assert.ok(asset, "The target's expected source must be in the search results");
				const evidence = images.filter(({ assetId }) => assetId === asset.assetId);
				if (!evidence.length)
					return reply({ ...base, action: "get_frames", assetId: asset.assetId, times: [0.5, 1.1] });
				if (evidence.length === 1)
					return reply({ ...base, action: "get_frames", assetId: asset.assetId, times: [0.6], supplement: true });
				assert.equal(content.length, images.length + 1);
				assert.ok(content.slice(1).every((image) => image.image_url.startsWith("data:image/jpeg;base64,")));
				return reply({ ...base, outcome: "covered", pictures: [{ assetId: asset.assetId,
					sourceIn: 0.5, sourceOut: 1.75, description: "固定回包的独立区间", reason: "宿主供给真实 JPEG",
					evidenceIds: evidence.map(({ id }) => id), startOffsetSec: structure ? 0 : 1.25 }] });
			}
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
			assert.deepEqual(frameTimesSec, [0, 1]);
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
				description: indexDescriptions?.summary ?? "器具细节",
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
						description: indexDescriptions?.segment ?? "铰链和握柄清楚可见",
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

		await t.test("V3.2 ranks scoped descriptions and verifies actual frames against the published revision", async (scenario) => {
			const otherSku = await command("saveSku", { productId: product.productId, name: "异规格" });
			const sourceBytes = await readFile(source);
			const waitForAsset = async (id) => {
				for (let i = 0; i < 100; i++) {
					const current = await command("getAsset", { assetId: id });
					if (current.status === "completed" || current.status === "failed") return current;
					await wait(40);
				}
				assert.fail("素材解析未结束：" + id);
			};
			async function uploadSample(name, skuId, summary, segment, status = "completed") {
				indexDescriptions = { summary, segment };
				const query = new URLSearchParams({ name, skuId, uploadCategory: "产品展示" });
				const uploaded = await send("/api/ad-library/upload?" + query, { method: "POST", body: sourceBytes });
				assert.equal(uploaded.status, 200, await uploaded.clone().text());
				const result = await waitForAsset((await uploaded.json()).assetId);
				assert.equal(result.status, status, JSON.stringify(result));
				assert.ok(result.tags.every((tag) => !tag.includes("弹簧")));
				return result;
			}
			const structure = await uploadSample("structure.mp4", sku.skuId, "可见弹簧结构", "固定部件特写");
			const mechanism = await uploadSample("mechanism.mp4", sku.skuId, "可见弹簧结构", "手柄开合并在松手回弹");
			const handle = await uploadSample("handle.mp4", sku.skuId, "手柄细节", "手柄开合");
			const deniedByProject = await uploadSample("private.mp4", sku.skuId, "弹簧结构", "手柄开合和松手回弹");
			const deniedByTask = await uploadSample("omitted.mp4", sku.skuId, "弹簧结构", "手柄开合和松手回弹");
			const wrongSku = await uploadSample("other-sku.mp4", otherSku.skuId, "弹簧结构", "手柄开合和松手回弹");
			const unpublished = await uploadSample("unpublished.mp4", sku.skuId, "弹簧结构", "", "failed");
			await command("setProjectAssetsExcluded", { assetIds: [deniedByProject.assetId], excluded: true });
			const { taskId } = await command("lookup_product", { skuId: sku.skuId });
			const scope = { protocol: "v3.2", taskId, skuId: sku.skuId, excludedAssetIds: [deniedByTask.assetId] };
			const criteria = { terms: ["弹簧结构", "手柄开合", "松手回弹"], tags: [] };
			const callsBefore = requests.length;
			const found = await command("clip_search", { ...scope, ...criteria });
			assert.deepEqual(new Set(found.candidates.map(({ assetId }) => assetId)),
				new Set([structure.assetId, mechanism.assetId, handle.assetId]));
			assert.equal(found.candidates[0].assetId, mechanism.assetId);
			assert.deepEqual(found.candidates.map(({ ranking }) => ranking.score), [6, 2, 2]);
			const [selected] = found.candidates;
			assert.deepEqual(selected.ranking, {
				summaryTerms: ["弹簧结构"], segmentTerms: ["手柄开合", "松手回弹"], matchedTags: [], relatedTags: [], score: 6,
			});
			assert.deepEqual(found.coverage.unprocessedDetails.map(({ assetId, status }) => ({ assetId, status })),
				[{ assetId: unpublished.assetId, status: "failed" }]);
			const frameInput = { ...scope, assetId: selected.assetId, publishedRunId: selected.publishedRunId, times: [0.51] };
			const frameResult = await command("get_frames", frameInput);
			assert.equal(frameResult.publishedRunId, selected.publishedRunId);
			const [read] = frameResult.frames;
			assert.equal(read.requestedAtSec, 0.51);
			assert.equal(read.frameAtSec, 1);
			assert.ok(read.frameAtSec >= selected.ranges[0].sourceIn && read.frameAtSec < selected.ranges[0].sourceOut);
			const image = await send(read.frameRef);
			assert.equal(image.status, 200);
			assert.equal(image.headers.get("content-type"), "image/jpeg");
			assert.ok((await image.arrayBuffer()).byteLength);
			const checkError = async (name, body, status, code, projectId = "editor-a") => {
				const reply = await send("/api/ad-library/command/" + name + "?projectId=" + projectId, {
					method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
				});
				const result = await reply.json();
				assert.equal(reply.status, status, JSON.stringify(result));
				if (code) assert.equal(result.code, code);
			};
			await checkError("clip_search", { ...scope, ...criteria }, 409, "SCOPE_MISMATCH", "editor-b");
			await checkError("clip_search", { ...scope, skuId: otherSku.skuId }, 409, "SCOPE_MISMATCH");
			for (const denied of [deniedByProject, deniedByTask])
				await checkError("get_frames", { ...frameInput, assetId: denied.assetId + " ", publishedRunId: denied.publishedRunId }, 404);
			await checkError("get_frames", { ...frameInput, assetId: wrongSku.assetId, publishedRunId: wrongSku.publishedRunId }, 409, "QUERY_CHANGED");
			await checkError("get_frames", { ...frameInput, publishedRunId: undefined }, 422);
			const ref = new URL(read.frameRef, "http://localhost").searchParams.get("ref");
			await rm(join(scratch, "library", "media", ref));
			const missingFrame = await command("get_frames", frameInput);
			assert.deepEqual(missingFrame.frames, [{ requestedAtSec: 0.51, frameAtSec: 1, frameRef: null }]);
			assert.equal(requests.length, callsBefore, "查询、排序和取帧不调用模型");
			const manuscript = "核对结构和握柄。";
			const selectionInput = { ...scope, copyRevision: 1, manuscript, segment: { id: "demo", text: manuscript,
				range: { start: 0, end: manuscript.length }, meaning: "展示结构与握柄", criteriaRevision: 2,
				targets: [{ id: "structure", level: "must", tags: [], description: "看见结构" },
					{ id: "handle", level: "support", tags: [], description: "看见握柄" }] } };
			const verified = await command("select_semantic_segment", selectionInput);
			assert.equal(verified.skillVersion, activateDialogueSkill("clip-selection", "v3.2").version);
			assert.deepEqual(verified.selection.coverage.map(({ status }) => status), ["covered", "covered"]);
			assert.deepEqual(verified.selection.pictures.map(({ source }) => source.sourceName), ["structure.mp4", "handle.mp4"]);
			assert.deepEqual(verified.selection.pictureOffsets.map(({ startSec }) => startSec), [0, 1.25]);
			assert.ok(verified.selection.pictures.every(({ evidence }) => evidence.length === 2 && evidence.every((ref) => !ref.bytes)));
			const inspectInput = { ...scope, source: verified.selection.pictures[0].source };
			const { clip } = await command("inspect_semantic_picture", inspectInput);
			assert.equal(clip.productId, product.productId);
			assert.equal((await send(clip.sourceUrl)).status, 200);
			assert.deepEqual([clip.sourceIn, clip.sourceOut], [0.5, 1.75]);
			await checkError("inspect_semantic_picture", { ...inspectInput, excludedAssetIds: [clip.sourceAssetId] }, 409, "QUERY_CHANGED");
			const n4Calls = requests.length;
			const repeated = await command("select_semantic_segment", selectionInput);
			assert.deepEqual(repeated.selection, verified.selection);
			assert.ok(repeated.trace.some(({ tool }) => tool === "checkpoint_resume"));
			assert.equal(requests.length, n4Calls, "相同条件复用已核对目标");
			indexDescriptions = { summary: "可见弹簧结构", segment: "手柄开合" };
			await command("bindAsset", {
				assetId: selected.assetId, skuId: otherSku.skuId, expectedBindingRevision: mechanism.bindingRevision,
				requestId: "v32-fixture-rebind",
			});
			const rebound = await waitForAsset(selected.assetId);
			assert.equal(rebound.status, "completed");
			assert.notEqual(rebound.publishedRunId, selected.publishedRunId);
			await checkError("get_frames", frameInput, 409, "QUERY_CHANGED");
			assert.deepEqual(new Set((await command("clip_search", { ...scope, ...criteria })).candidates.map(({ assetId }) => assetId)),
				new Set([structure.assetId, handle.assetId]));
			scenario.diagnostic(JSON.stringify({
				skuId: sku.skuId, taskId, queryId: found.queryId, publishRevision: found.publishRevision,
				terms: criteria.terms, excludedAssetIds: [deniedByProject.assetId, deniedByTask.assetId],
				ranked: found.candidates.map(({ sourceName, assetId, ranking }) => ({ sourceName, assetId, ...ranking })),
				frame: { assetId: selected.assetId, publishedRunId: selected.publishedRunId, requestedAtSec: read.requestedAtSec, frameAtSec: read.frameAtSec },
				frameUnavailable: missingFrame.frames[0], unpublished: found.coverage.unprocessedDetails[0],
				reboundPublishedRunId: rebound.publishedRunId,
			}));
		});
	},
);
