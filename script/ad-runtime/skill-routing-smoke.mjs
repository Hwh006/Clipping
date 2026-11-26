// Run from the checkout with bun script/ad-runtime/skill-routing-smoke.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { draftStoryboard } from "../../apps/web/src/lib/ad-script/index.ts";
import { POST as script } from "../../apps/web/src/app/api/ad-script/route.ts";
import { GET as catalog, POST as plan } from "../../apps/web/src/app/api/ad-runtime/turn/route.ts";
import { GET as semanticStatus, POST as semantic } from "../../apps/web/src/app/api/ad-runtime/semantic/route.ts";

const temporary = mkdtempSync(join(tmpdir(), "opencut-skills-"));
const prompts = join(temporary, "prompts");
const response = join(temporary, "response");
const executable = join(temporary, "codex");
process.chdir(fileURLToPath(new URL("../../apps/web", import.meta.url)));
try {
	writeFileSync(executable, `#!/usr/bin/env node
const fs = require("node:fs");
const output = process.argv[process.argv.indexOf("--output-last-message") + 1];
fs.appendFileSync(${JSON.stringify(prompts)}, JSON.stringify(fs.readFileSync(0, "utf8")) + "\\n");
fs.writeFileSync(output, fs.readFileSync(${JSON.stringify(response)}));
`, { mode: 0o700 });
	process.env.PATH = temporary + delimiter + process.env.PATH;
	process.env.OPENCUT_AD_HOME = join(temporary, "library");
	writeFileSync(process.env.OPENCUT_AD_HOME + ".ai-settings.json", '{"provider":"codex"}');
	const request = (path, data) =>
		new Request("http://127.0.0.1:3101/api/" + path, data
			? { method: "POST", body: JSON.stringify(data) }
			: {});
	let count = 0;
	async function call(handler, path, input, output, status = 200, expectedInvocations = 1) {
		writeFileSync(response, JSON.stringify(output));
		const result = await handler(request(path, input));
		const value = await result.json();
		assert.equal(result.status, status, JSON.stringify(value));
		const log = readFileSync(prompts, "utf8").trim().split("\n");
		count += expectedInvocations;
		assert.equal(log.length, count);
		return { prompt: JSON.parse(log.at(-1)), value };
	}
	const runtimeCatalog = await catalog(request("ad-runtime/turn")).json();
	assert.deepEqual(runtimeCatalog.workflows, ["storyboard"]);
	assert.ok(runtimeCatalog.tools.find(({ name, effect }) => name === "asset_get" && effect === "read"));
	assert.ok(!runtimeCatalog.tools.some(({ name }) => name === "clip_search" || name === "timeline_generate"));
	const unavailable = await plan(request("ad-runtime/turn", {
		workflow: "semantic-cut-v1", message: "用这段文案生成视频", history: [], context: {}, evidence: [],
	}));
	assert.equal(unavailable.status, 409);
	assert.match((await unavailable.json()).error, /文案直剪入口尚未启用/);
	const metadata = runtimeCatalog.skills;
	assert.deepEqual(metadata.map((entry) => entry.name).sort(), ["ad-copy", "clip-selection", "storyboard"]);
	const planned = await call(plan, "ad-runtime/turn",
		{ message: "你好，工作台怎么用？", history: [], context: {}, evidence: [] },
		{ kind: "final", intent: "fallback", calls: [], missing: [], plan: {
			action: "answer", text: "你好", query: "", shotNumber: 0, previewOnly: false,
		} },
	);
	assert.match(planned.prompt, /宿主按业务流程启用以下 Skill/);
	assert.doesNotMatch(planned.prompt, /## 起草|## 交付|本次启用的 Skill/);
	const imageDescription = await call(script, "ad-script", {
		action: "describe_product_images",
		images: [{ dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMsXhPEgA0wYRUdtBIAJJ4BgaDQZPkAAAAASUVORK5CYII=" }],
	}, { description: "可见金属刀头和握柄。" });
	assert.equal(imageDescription.value.description, "可见金属刀头和握柄。");
	assert.match(imageDescription.prompt, /仅记录画面中能辨认/);
	assert.match(imageDescription.prompt, /静态图片无法证明/);

	const clip = {
		id: "s1", productId: "shears", skuId: "red", sourceIn: 0, sourceOut: 5,
		sourceUrl: "/source", previewUrl: "/preview",
		sourceName: "chili.mp4",
		label: "厨房剪刀剪辣椒", tags: ["操作演示/剪辣椒", "展示对象/红辣椒"],
	};
	const scope = { productId: "shears", skuId: "red", query: "展示厨房剪刀" };
	globalThis.fetch = async (url) => {
		assert.equal(new URL(url).pathname, "/api/ad-library/catalog");
		return Response.json({
			products: [
				{ id: "shears", name: "厨房剪刀", sellingPoints: "一剪多用，活动价 29元", skus: [{ id: "red", name: "红色" }] },
				{ id: "other", name: "其他商品", sellingPoints: "深蓝色手柄", skus: [{ id: "blue", name: "蓝色" }] },
			],
			clips: [clip],
		});
	};
	let composed;
	for (const mode of ["optimize", "compose"]) {
		const retain = mode === "optimize" ? ["一剪成段"] : [];
		const input = { ...scope, action: "copy", trialClipIds: ["s1"], copy: {
			mode, original: retain[0] ?? "", retain, goal: "展示厨房剪刀",
			primarySellingPoint: "一剪多用",
			request: mode === "optimize" ? "请优化文案，只改开头" : "请拟写一段广告口播",
		} };
		const result = await call(script, "ad-script", input, {
			text: "一剪成段",
			evidenceGap: "",
			visualNeeds: [
				{ line: "一剪成段", requirement: "剪开辣椒", clipId: "s1" },
				{ line: "一剪成段", requirement: "确认切口", clipId: "未返回的片段" },
				{ line: "正文中没有的句子", requirement: "确认切口", clipId: "s1" },
			],
		});
		assert.match(result.prompt, /本次启用的 Skill：ad-copy（版本 5）/);
		assert.match(result.prompt, /选开头：让观众认出自己的问题/);
		assert.match(result.prompt, /中段：把卖点变成能核对的过程/);
		assert.match(result.prompt, /标题、字幕、CTA 的协同/);
		assert.doesNotMatch(result.prompt, /## 改稿|# 视频预处理/);
		assert.match(result.prompt, /厨房剪刀剪辣椒/);
		const task = JSON.parse(result.prompt.slice(result.prompt.lastIndexOf("\n") + 1));
		assert.equal(task.request, input.copy.request);
		assert.equal(task.primarySellingPoint, "一剪多用");
		assert.equal(task.product.sellingPoints, "一剪多用，活动价 29元");
		assert.equal(task.product.sku, "红色");
		assert.deepEqual(task.observations, [{
			clipId: "s1", sourceName: "chili.mp4", fromSec: 0, toSec: 5, description: "厨房剪刀剪辣椒",
		}]);
		assert.doesNotMatch(result.prompt, /深蓝色手柄/);
		assert.equal(result.value.source, mode);
		assert.deepEqual(result.value.visualNeeds, [
			{ line: "一剪成段", requirement: "剪开辣椒", clipId: "s1" },
			{ line: "一剪成段", requirement: "确认切口", clipId: "" },
		]);
		if (mode === "compose") composed = result.value;
		await call(script, "ad-script", input, { text: "一剪成段。活动价29元。", evidenceGap: "", visualNeeds: [] });
		const blocked = await call(script, "ad-script", input, { text: "", evidenceGap: "缺少刀刃实际剪断鸡骨的画面", visualNeeds: [] }, 422);
		assert.match(blocked.value.error, /缺少刀刃实际剪断鸡骨的画面/);
		if (mode === "optimize")
			await call(script, "ad-script", input, { text: "另一句" }, 422);
	}
	const invalidCopy = await script(request("ad-script", {
		...scope, action: "copy", copy: { mode: "optimize", original: "", retain: [], goal: "展示厨房剪刀" },
	}));
	assert.equal(invalidCopy.status, 422);
	assert.match((await invalidCopy.json()).error, /请提供要优化的原文/);

	const original = "看这里。\n剪开辣椒。\n看清切口。";
	const edit = { ...scope, action:"copy", trialClipIds:["s1"], copy:{ mode:"optimize", original, goal:"展示剪辣椒",
		retain:["剪开辣椒。"], request:"只改开头。" } };
	const output = { text:"先看这把剪刀。\n剪开辣椒。\n看清切口。", evidenceGap:"", visualNeeds:[] };
	assert.deepEqual((await call(script,"ad-script",edit,output)).value.text.split("\n").slice(1), original.split("\n").slice(1));
	await call(script,"ad-script",edit,{...output,text:"先看这把剪刀。剪开辣椒。看清切口。"},422,2);
	const compose = { ...scope, action:"copy", trialClipIds:["s1"],copy:{mode:"compose",original:"",retain:[],goal:"演示剪辣椒",targetSeconds:45} };
	const concise = await call(script,"ad-script",compose,{text:"剪开辣椒。",evidenceGap:"",visualNeeds:[{line:"剪开辣椒。",requirement:"辣椒切开",clipId:"s1"}]});
	assert.equal(concise.value.text,"剪开辣椒。");
	assert.equal(concise.value.visualNeeds[0].clipId,"s1");
	for(const [partial,reason] of [
		[{goal:"介绍明确钢材牌号"},"缺少该规格牌号资料。"],
		[{goal:"实拍证明剪鸡骨"},"缺少清晰的鸡骨与断口。"],
		[{mode:"optimize",original:"一定能剪钢板。",retain:["一定能剪钢板。"],goal:"证明保留句"},"缺少钢板被剪断的真实过程。"],
	]) {
		const reply=await call(script,"ad-script",{...compose,copy:{...compose.copy,...partial}},{text:"",evidenceGap:reason,visualNeeds:[]},422);
		assert.ok(reply.value.error.includes(reason));
	}

	const row = {
		shotId: "", section: "开场", subject: "厨房剪刀", action: "剪辣椒",
		shotSize: "近景", camera: "固定", visual: "厨房剪刀剪辣椒", subtitle: "一剪成段",
		voiceover: "", requiredView: "", duration: 2, transition: 0, tags: clip.tags, keywords: [],
	};
	const missing = {
		...row, section: "演示", subject: "钢板", action: "剪钢板",
		visual: "剪钢板", subtitle: "", tags: ["操作演示/剪钢板"],
	};
	const draft = await call(script, "ad-script", {
		...scope, action: "draft", trialClipIds: ["s1"], focus: "使用演示",
		adoptedCopy: { source: "user", text: "一剪成段", retain: [] },
		existingScript: "0–2s 画面：厨房剪刀剪辣椒，字幕：一剪成段\n2–4s 画面：剪钢板",
	}, { focus: "使用演示", rows: [row, missing] });
	assert.match(draft.prompt, /本次启用的 Skill：storyboard/);
	assert.match(draft.prompt, /本次模式：draft/);
	assert.doesNotMatch(draft.prompt, /本次启用的 Skill：ad-copy/);
	assert.match(draft.prompt, /"adoptedCopy":"一剪成段"/);
	const shots = draft.value.shots;
	assert.deepEqual(shots.map((shot) => shot.candidateIds), [["s1"], []]);

	const locked = { ...shots[0], id: "locked-1", subtitle: "一剪成段", voiceover: "一剪成段", duration: 0.8 };
	const condition = { id: locked.id, subtitle: locked.subtitle, voiceover: locked.voiceover, duration: locked.duration,
		subject: "无", tags: [], catalogTags: true, visual: "辣椒剪开后能看见切口" };
	const fromCopy = await call(script, "ad-script", {
		...scope, action: "conditions", focus: "使用演示", adoptedCopy: composed, shots: [locked],
	}, { rows: [condition] });
	assert.match(fromCopy.prompt, /storyboard（版本 8）/);
	assert.match(fromCopy.prompt, /"requirements":\["剪开辣椒","确认切口"\]/);
	assert.equal(fromCopy.value.shots[0].subtitle, composed.text);
	assert.match(fromCopy.value.shots[0].visual, /剪开辣椒/);
	assert.equal(Object.keys(fromCopy.value.shots[0]).length, 8);

	const amended = await call(script, "ad-script", {
		...scope, action: "amend", query: "第二镜字幕改为细节清楚", shots,
	}, { focus: "使用演示", rows: shots.map((shot, index) => ({
		...shot, requiredView: shot.requiredView ?? "", shotId: shot.id,
		subtitle: index === 1 ? "细节清楚" : shot.subtitle,
	})) });
	assert.match(amended.prompt, /本次模式：amend/);
	assert.deepEqual(amended.value.shots.map(({ id }) => id), shots.map(({ id }) => id));
	assert.deepEqual(amended.value.shots[0], shots[0]);
	assert.equal(amended.value.shots[1].subtitle, "细节清楚");
	const semanticRoute = "ad-runtime/semantic";
	const semanticInput = {
		...scope, action: "prepare", projectId: "project", copyRevision: 1, criteriaRevision: 1,
		request: { mode: "adopt", copy: { source: "user", text: "现在看厨房剪刀。", retain: [] } },
	};
	const semanticOutput = { segments: [{ id: "segment-1", text: semanticInput.request.copy.text,
		meaning: "展示剪刀", targets: [{ description: "剪刀全貌", level: "flexible", tags: [] }],
		catalogTags: true, duration: null, start: null, end: null, contextSegmentIds: [] }] };
	const previousAvailability = process.env.OPENCUT_AD_SEMANTIC_NEW_TASKS;
	try {
		delete process.env.OPENCUT_AD_SEMANTIC_NEW_TASKS;
		assert.deepEqual(await semanticStatus(request(semanticRoute)).json(), { newTasksEnabled: true });
		const modern = await call(semantic, semanticRoute, semanticInput, semanticOutput);
		assert.match(modern.prompt, /storyboard（版本 19）/);
		assert.equal(modern.value.copy.text, semanticInput.request.copy.text);
		process.env.OPENCUT_AD_SEMANTIC_NEW_TASKS = "0";
		const disabled = semanticStatus(request(semanticRoute));
		assert.equal(disabled.headers.get("Cache-Control"), "no-store");
		assert.deepEqual(await disabled.json(), { newTasksEnabled: false });
		const denied = await call(semantic, semanticRoute, semanticInput, semanticOutput, 409, 0);
		assert.match(denied.value.error, /新任务入口已关闭/);
		const legacy = await call(script, "ad-script", {
			...scope, action: "conditions", focus: "使用演示", adoptedCopy: composed, shots: [locked],
		}, { rows: [condition] });
		assert.match(legacy.prompt, /storyboard（版本 8）/);
		assert.equal(legacy.value.shots[0].subtitle, composed.text);
	} finally {
		if (previousAvailability === undefined) delete process.env.OPENCUT_AD_SEMANTIC_NEW_TASKS;
		else process.env.OPENCUT_AD_SEMANTIC_NEW_TASKS = previousAvailability;
	}
	const catalogFetch = globalThis.fetch;
	const testCatalog = await (await catalogFetch(new URL("http://localhost/api/ad-library/catalog"))).json();
	let rejectRows = false;
	let latestRequested = [];
	globalThis.fetch = async (url, init) => {
		if (String(url) !== "/api/ad-script") return catalogFetch(url, init);
		const body = JSON.parse(init.body);
		assert.equal(body.action, "conditions");
		latestRequested = body.conditionShotIds;
		const rows = body.shots.filter((row) => latestRequested.includes(row.id)).map((row) => ({
			id: row.id, subtitle: rejectRows ? "越权改写字幕" : row.voiceover, voiceover: row.voiceover, duration: row.duration,
			subject: "无", tags: [], catalogTags: true, visual: "看清" + row.voiceover,
		}));
		writeFileSync(response, JSON.stringify({rows}));
		return script(request("ad-script", body));
	};
	const source = { ...scope, projectId: "project", engine: "codex", catalog: testCatalog, query: "使用原稿展示",
		adoptedCopy: {source: "user", retain: [], text: "第一行。\n\n第二行。"} };
	const first = await draftStoryboard(source);
	assert.equal(first.shots.length, 2);
	assert.deepEqual(first.shots.map((row) => [row.subtitle, row.voiceover]), [["第一行。","第一行。"],["第二行。","第二行。"]]);
	for (const row of first.shots) row.search = {queryId:"old",criteriaRevision:1,criteria:"old",status:"empty",searchedAssetIds:[],pendingAssetIds:[]};
	const edited = { ...source, adoptedCopy: { ...source.adoptedCopy, text:"改第一行。\n第二行。"}, previousShots: first.shots };
	const second = await draftStoryboard(edited);
	assert.deepEqual(latestRequested, [first.shots[0].id]);
	assert.deepEqual(second.shots[1], first.shots[1]);
	assert.equal(second.shots[0].id, first.shots[0].id);
	assert.equal(second.shots[0].subtitle, "改第一行。");
	rejectRows = true;
	await assert.rejects(draftStoryboard(edited), /锁定字幕/);
	globalThis.fetch = catalogFetch;
	console.log("Skill discovery, V3.1 drafting and targeted replanning, V3.2 preparation and creation stop passed.");
} finally {
	rmSync(temporary, { recursive: true, force: true });
}
