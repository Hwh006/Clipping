import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { activateSkill, adCopySkill, clipSelectionSkill, listSkills, modelSkillPrompt, preprocessingSkill, storyboardSkill } from "./registry.mjs";

test("discovery publishes names and descriptions; activation supplies only the chosen SOP", () => {
	const catalog = listSkills();
	assert.deepEqual(catalog.map(({ name }) => name), ["ad-copy", "clip-selection", "storyboard", "video-preprocessing"]);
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

test("storyboard activation carries the picture-tag rules beside the flow", () => {
	const prompt = storyboardSkill();
	assert.ok(prompt.includes("# 分镜与逐镜查片标签"));
	assert.match(prompt, /一行一镜/);
	assert.match(prompt, /# 查片标签规则/);
	assert.match(prompt, /catalogTags/);
	assert.match(prompt, /标签是入口，不是门槛/);
	assert.match(prompt, /只写画面能证的/);
	assert.doesNotMatch(prompt, /304、316 可以写|钛金刀片/);
	// 材质证不证牌号由用户要求决定，不由字幕提到决定
	assert.match(prompt, /要不要在画面里证牌号，由用户要求决定/);
	assert.match(prompt, /标识可读/);
	// N2 交来的实拍要求按对应字幕落进该镜 visual，不改写成标签
	assert.match(prompt, /## N2 交来的实拍要求/);
	assert.match(prompt, /把 `requirement` 写进该镜的画面要点/);
	assert.match(prompt, /N2 说哪句要证什么，N3 落到镜上/);
	// 交付是固定八个键，越界字段（入出点/景别/排除项/备用标签/参数上屏）都不在交付里
	assert.match(prompt, /八个键，一个不多/);
	assert.match(prompt, /备用标签/);
	assert.match(prompt, /参数上屏/);
	// 读口播先定位主语，「挂回去」挂的是剪刀不是鸡
	assert.match(prompt, /先定位主语/);
	assert.match(prompt, /挂回去的是\*\*剪刀\*\*，不是鸡/);
	// 画面要点写要什么，不写不要什么；性能主张不是单帧能证的
	assert.match(prompt, /写「要什么」，不写「不要什么」/);
	assert.match(prompt, /性能主张也不是单帧能证的/);
	// 没有检索词字段，不许用自由词绕过目录
	assert.match(prompt, /也没有「检索词」这个字段/);
	// 反衬是剪辑关系，不把旧方案的具体画面写进要点
	assert.match(prompt, /「反衬」不是画面内容/);
	assert.doesNotMatch(prompt, /反衬旧方案溅得到处都是/);
	// 标签按实际命中给，允许零到四个；缺入口不等于缺画面
	assert.match(prompt, /命中几个给几个，零到四个/);
	assert.match(prompt, /空标签不是缺口/);
	assert.doesNotMatch(prompt, /二到四个/);
	// 改字幕后的重选口径
	assert.match(prompt, /按\*\*新字幕加该镜仍有效的标签\*\*重选/);
	// 收敛后的交付里不再出现条件清单式写法
	assert.doesNotMatch(prompt, /序号 \+ 素材类型 \+ 冒号/);
	assert.doesNotMatch(prompt, /displayCount/);
	assert.doesNotMatch(prompt, /# 分镜素材选段/);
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
	for (const name of ["unregistered", "../ad-copy", "constructor"])
		assert.throws(() => activateSkill(name), /未登记的 Skill/);
});

test("a missing or malformed package cannot activate", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "opencut-skill-errors-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	cpSync(new URL("./", import.meta.url), directory, { recursive: true });
	const registry = await import(pathToFileURL(join(directory, "registry.mjs")).href);
	writeFileSync(join(directory, "ad-copy/references/writing-guide.md"), "");
	assert.throws(() => registry.adCopySkill(), /口播写作手册为空/);
	rmSync(join(directory, "ad-copy/references/writing-guide.md"));
	assert.throws(() => registry.adCopySkill(), /无法读取 Skill「ad-copy\/references\/writing-guide.md」/);
	writeFileSync(join(directory, "storyboard/references/conditions.md"), "");
	assert.throws(() => registry.storyboardSkill(), /查片条件规则为空/);
	rmSync(join(directory, "ad-copy/SKILL.md"));
	writeFileSync(join(directory, "storyboard/SKILL.md"), "# Missing metadata");
	assert.throws(() => registry.activateSkill("ad-copy"), /无法读取 Skill「ad-copy」/);
	assert.throws(() => registry.activateSkill("storyboard"), /元数据或正文无效/);
	assert.equal(registry.activateSkill("video-preprocessing").name, "video-preprocessing");
});

test("video preprocessing exposes stable versioned instructions for both categories", () => {
	const first = preprocessingSkill();
	assert.deepEqual(preprocessingSkill(), first);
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
