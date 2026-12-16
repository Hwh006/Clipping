import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { activateArchivedN4V20Skill, activateDialogueSkill, activateRollingSkill, activateSkill, adCopySkill, clipSelectionSkill, listSkills, modelSkillPrompt, requestSkill, storyboardSkill } from "./registry.mjs";
import { loadVideoPreprocessingRules } from "../script/ad-library/video-preprocessing/load-rules.mjs";

test("each stage can only request its own registered resource IDs", () => {
	const query = requestSkill("query-rewrite");
	const intent = requestSkill("intent-recognition", ["script_generate"]);
	query.available.push("../other");
	for (const id of ["../other", "output.md", "intent-actions.md#script_generate", "search.md"])
		assert.throws(() => query.read([id]), /未登记/);
	assert.throws(() => intent.read(["intent-actions.md#copy_generate"]), /未登记/);
	assert.throws(() => requestSkill("intent-recognition", ["../script_adjust"]), /无效/);
	assert.throws(() => requestSkill("constructor"), /未登记/);
	assert.throws(() => activateRollingSkill("clip-selection", ["conditions.md"]), /未登记/);
	assert.throws(() => activateRollingSkill("storyboard", ["../SKILL.md"]), /未登记/);
});

test("discovery publishes names and descriptions; activation supplies only the chosen SOP", () => {
	const catalog = listSkills();
	// 对话目录只列 N2–N4；视频预处理归 N1 Workflow
	assert.deepEqual(catalog.map(({ name }) => name), ["ad-copy", "clip-selection", "storyboard"]);
	for (const entry of catalog) {
		assert.deepEqual(Object.keys(entry), ["name", "description"]);
		assert.ok(entry.description.trim());
		const skill = activateSkill(entry.name);
		assert.equal(skill.description, entry.description);
		assert.match(skill.version, /^\d+$/);
		assert.ok(skill.body.startsWith("# "));
	}
	const prompt = modelSkillPrompt(activateSkill("ad-copy"));
	assert.match(prompt, /保留句逐字保留/);
	assert.doesNotMatch(prompt, /视频预处理|## 改稿/);
	assert.ok(adCopySkill().includes(prompt));
	assert.match(adCopySkill(), /# 短视频广告口播写作手册/);
	// 两条出口互斥：evidenceGap 非空即整体失败，不能正文加备注
	const copy = adCopySkill();
	assert.match(copy, /## 两条出口，互斥/);
	assert.match(copy, /`evidenceGap` 一非空，正文就不会被采用/);
	assert.match(copy, /没有第三种/);
	// 三类句子分开：产品主张要证据，场景铺垫不要，但不进 visualNeeds
	assert.match(copy, /## 哪些句子要证据/);
	assert.match(copy, /场景铺垫不是编造/);
	// visualNeeds 只有三字段，不写成分镜
	assert.match(copy, /0–4 秒用 IMG_5647/);
	assert.match(copy, /归后面两环/);
	// 同规格试查是流程设定，不是缺口
	assert.match(copy, /不是证据缺口/);
});

test("copy and storyboard select their own packages for each workflow", () => {
	for (const [name, load, legacyVersion, semanticVersion] of [
		["ad-copy", adCopySkill, "5", "6"],
		["storyboard", storyboardSkill, "8", "21"],
	]) {
		const legacy = activateDialogueSkill(name, "v3.1");
		const semantic = activateDialogueSkill(name, "v3.2");
		assert.equal(legacy.version, legacyVersion);
		assert.equal(semantic.version, semanticVersion);
		assert.equal(load(), modelSkillPrompt(legacy));
		assert.equal(load("v3.2"), modelSkillPrompt(semantic));
		assert.equal(listSkills("v3.2").find((entry) => entry.name === name).description, semantic.description);
	}
});

test("the Pi selection package explains both modes and the previous N4 checkpoint fingerprint can still resume", () => {
	const current = activateDialogueSkill("clip-selection", "v3.3");
	assert.equal(current.path, "skills/clip-selection/SKILL.md");
	assert.equal(current.version, "21");
	const archived = activateArchivedN4V20Skill("clip-selection");
	assert.equal(archived.version, "20");
	// A Windows checkout with core.autocrlf also has persisted byte-exact CRLF fingerprints.
	assert.equal(createHash("sha256").update(JSON.stringify([archived.name, archived.version, archived.description, archived.body])).digest("hex"),
		archived.body.includes("\r\n") ? "85228974da23781f28289c47dc6e38bab248ffb9be59150f72f69d622994fae9" :
			"54b360853118ae2a2e539d8c02b7da13fdb52ef386c0bc0e77c2184368322e3f");
	assert.equal(activateArchivedN4V20Skill("storyboard").version, "20");
	assert.match(current.body, /新建制作（`generate`）按整条原片去重/);
	assert.match(current.body, /局部调整（`adjust`）按实际源区间去重/);
	const { name, version, description, body, path } = activateDialogueSkill("clip-selection", "v3.2");
	assert.equal(path, "skills/compat/v3.2/clip-selection/SKILL.md");
	assert.equal(createHash("sha256").update(JSON.stringify([name, version, description, body])).digest("hex"),
		body.includes("\r\n") ? "861905c2a1db2cda607bf598ea9689419338c96f150d5f78aa0cfbb2eb58ef03" :
			"124d6cd2d67feb7ccd2714aafe2c40918f1e83842235bc6b877c8f20ba41e428");
});

test("clip-selection activation carries the search and boundary rules beside the flow", () => {
	const prompt = clipSelectionSkill();
	assert.ok(prompt.includes("# 逐镜选段"));
	assert.match(prompt, /## 三种结局/);
	assert.match(prompt, /# 边界与跨段/);
	assert.match(prompt, /# 查片与读帧/);
	assert.match(prompt, /frameAtSec/);
	assert.match(prompt, /同一条原片、时间首尾相接、动作没断/);
	// 完整动作长于估时按延长处理，只有全片总时长才构成冲突（PR03 / AC23 / AC24）
	assert.match(prompt, /## 交付长度 = 动作真实长度/);
	assert.doesNotMatch(prompt, /时长冲突/);
	assert.doesNotMatch(prompt, /四种结局/);
	// 入点要求「起作用」而不是「接触」，补齐可跨相邻段，静态展示另有一套判据
	assert.match(prompt, /入点：起作用的那一帧/);
	assert.match(prompt, /接触不等于起作用/);
	assert.match(prompt, /当前段不够，就跨到相邻段/);
	assert.match(prompt, /展示镜没有起点终点可言|不要求展示镜走完动作/);
	assert.match(prompt, /特征没变（展示镜）/);
	// 材质名称与牌号靠资料或标识，不靠外观；但只在要求证牌号时才找标识
	assert.match(prompt, /## 展示镜只证画面能证的/);
	assert.match(prompt, /材质名称和牌号属于商品资料/);
	assert.match(prompt, /只展示实物（默认）/);
	assert.match(prompt, /字幕提到牌号，不等于这一镜要证牌号/);
	assert.match(prompt, /以商品资料为准，本镜展示刀身外观/);
	assert.match(prompt, /同一原片的当前发布版本，索引中的可用段连续覆盖/);
	assert.match(prompt, /不要为了过校验截掉动作起点或结果/);
	assert.doesNotMatch(prompt, /现行校验只认单段|IMG_5647/);
	// N3 交付里有画面要点，是选段判定的输入之一
	assert.match(prompt, /N3 交来六项/);
	assert.match(prompt, /一句画面要点 `visual`/);
	// 标签可以是零个，缺入口不等于缺画面
	assert.match(prompt, /标签可能是零个/);
	// baseline 里出现过的合理化必须被点名反驳
	assert.match(prompt, /## 常见合理化/);
	assert.match(prompt, /正好 5 秒/);
	assert.match(prompt, /让口播去承担/);
	assert.match(prompt, /轻微降速补足/);
	// 选段不该拿到分镜主文件，也不该出现写作类规则
	assert.doesNotMatch(prompt, /# 分镜与逐镜查片标签/);
	assert.doesNotMatch(prompt, /# 短视频广告口播写作手册/);
});

test("unregistered names cannot resolve files or inherited object keys", () => {
	for (const name of ["unregistered", "../ad-copy", "constructor", "video-preprocessing"])
		assert.throws(() => activateSkill(name), /未登记的 Skill/);
});

test("a missing or malformed package cannot activate", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "opencut-skill-errors-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	cpSync(new URL("./", import.meta.url), directory, { recursive: true });
	const registry = await import(pathToFileURL(join(directory, "registry.mjs")).href);
	writeFileSync(join(directory, "ad-copy/references/writing-guide.md"), "");
	assert.throws(() => registry.adCopySkill("v3.2"), /口播写作手册为空/);
	rmSync(join(directory, "ad-copy/references/writing-guide.md"));
	assert.throws(() => registry.adCopySkill("v3.2"), /无法读取 Skill「ad-copy\/references\/writing-guide.md」/);
	writeFileSync(join(directory, "storyboard/references/conditions.md"), "");
	assert.throws(() => registry.storyboardSkill("v3.2"), /查片条件规则为空/);
	rmSync(join(directory, "ad-copy/SKILL.md"));
	writeFileSync(join(directory, "storyboard/SKILL.md"), "# Missing metadata");
	assert.throws(() => registry.activateSkill("ad-copy", "v3.2"), /无法读取 Skill「ad-copy」/);
	assert.throws(() => registry.activateSkill("storyboard", "v3.2"), /元数据或正文无效/);
});

test("video preprocessing exposes stable versioned instructions for both categories", () => {
	const first = loadVideoPreprocessingRules();
	assert.deepEqual(loadVideoPreprocessingRules(), first);
	assert.match(first.revision, /^\d+:[a-f0-9]{64}$/);
	assert.match(first.rules.segmentation.操作演示, /每次独立操作只建立一条段/);
	assert.match(first.rules.segmentation.操作演示, /同一次操作后紧接的结果停留/);
	assert.match(first.rules.segmentation.产品展示, /产品全貌/);
	assert.match(first.rules.tagging, /同义表达/);
	assert.match(first.rules.descriptionEvidence.outcomeEvidence, /结果形态/);
	assert.match(first.rules.descriptionEvidence.repetitionCall, /同一结果/);
	assert.match(first.rules.descriptionEvidence.subjectClarity, /遮挡/);
	assert.equal(first.rules.selection, undefined);
});
