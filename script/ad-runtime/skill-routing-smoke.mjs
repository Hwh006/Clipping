// Run from the checkout with bun script/ad-runtime/skill-routing-smoke.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { POST as script } from "../../apps/web/src/app/api/ad-script/route.ts";
import { GET as catalog, POST as plan } from "../../apps/web/src/app/api/ad-runtime/turn/route.ts";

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
	const request = (path, data) =>
		new Request("http://127.0.0.1:3101/api/" + path, data
			? { method: "POST", body: JSON.stringify(data) }
			: {});
	let count = 0;
	async function call(handler, path, input, output, status = 200) {
		writeFileSync(response, JSON.stringify(output));
		const result = await handler(request(path, input));
		const value = await result.json();
		assert.equal(result.status, status, JSON.stringify(value));
		const log = readFileSync(prompts, "utf8").trim().split("\n");
		assert.equal(log.length, ++count);
		return { prompt: JSON.parse(log.at(-1)), value };
	}
	const metadata = (await catalog(request("ad-runtime/turn")).json()).skills;
	assert.equal(metadata.length, 3);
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
		label: "厨房剪刀剪辣椒", tags: ["操作演示/剪辣椒", "展示对象/红辣椒"],
	};
	const scope = { productId: "shears", skuId: "red", query: "展示厨房剪刀" };
	globalThis.fetch = async (url) => {
		assert.equal(new URL(url).pathname, "/api/ad-library/catalog");
		return Response.json({
			products: [{ id: "shears", name: "厨房剪刀", skus: [{ id: "red", name: "红色" }] }],
			clips: [clip],
		});
	};
	for (const mode of ["optimize", "compose"]) {
		const retain = mode === "optimize" ? ["一剪成段"] : [];
		const input = { ...scope, action: "copy", trialClipIds: ["s1"], copy: {
			mode, original: retain[0] ?? "", retain, goal: "展示厨房剪刀",
		} };
		const result = await call(script, "ad-script", input, { text: "一剪成段" });
		assert.match(result.prompt, /本次启用的 Skill：ad-copy/);
		assert.doesNotMatch(result.prompt, /## 改稿|# 视频预处理/);
		assert.match(result.prompt, /厨房剪刀剪辣椒/);
		assert.equal(result.value.source, mode);
		if (mode === "optimize")
			await call(script, "ad-script", input, { text: "另一句" }, 422);
	}
	const invalidCopy = await script(request("ad-script", {
		...scope, action: "copy", copy: { mode: "optimize", original: "", retain: [], goal: "展示厨房剪刀" },
	}));
	assert.equal(invalidCopy.status, 422);
	assert.match((await invalidCopy.json()).error, /请提供要优化的原文/);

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
	assert.doesNotMatch(draft.prompt, /# 文案生成与优化/);
	assert.match(draft.prompt, /"adoptedCopy":"一剪成段"/);
	const shots = draft.value.shots;
	assert.deepEqual(shots.map((shot) => shot.candidateIds), [["s1"], []]);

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
	console.log("Skill discovery, planner isolation, copy validation, two-shot draft and targeted amend passed.");
} finally {
	rmSync(temporary, { recursive: true, force: true });
}
