import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { activateDialogueSkill, activateSkill, adCopySkill, clipSelectionSkill, listSkills, modelSkillPrompt, preprocessingSkill, storyboardSkill } from "./registry.mjs";

test("discovery publishes names and descriptions; activation supplies only the chosen SOP", () => {
	const catalog = listSkills("v3.2");
	assert.deepEqual(catalog.map(({ name }) => name), ["ad-copy", "clip-selection", "storyboard"]);
	for (const entry of catalog) {
		assert.deepEqual(Object.keys(entry), ["name", "description"]);
		assert.ok(entry.description.trim());
		const skill = activateSkill(entry.name, "v3.2");
		assert.equal(skill.description, entry.description);
		assert.match(skill.version, /^\d+$/);
		assert.ok(skill.body.startsWith("# "));
	}
	const prompt = modelSkillPrompt(activateSkill("ad-copy", "v3.2"));
	assert.match(prompt, /保留句逐字保留/);
	// 只激活自己的 SOP，不带别的 skill 正文
	assert.doesNotMatch(prompt, /视频预处理|# 文案段与段内查片要求/);
	assert.ok(adCopySkill("v3.2").includes(prompt));
	assert.match(adCopySkill("v3.2"), /# 短视频广告口播写作手册/);
	// 两条出口互斥：evidenceGap 非空即整体失败，不能正文加备注
	const copy = adCopySkill("v3.2");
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
	// line 是原文范围，可以跨行跨句；不为排版换行拆成多条
	assert.match(copy, /`line` 是原文范围，不是一行/);
	assert.match(copy, /把两句一起写进 `line`/);
	assert.match(copy, /原文重复时不自己挑一处/);
});

test("storyboard activation carries the picture-tag rules beside the flow", () => {
	const prompt = storyboardSkill("v3.2");
	assert.ok(prompt.includes("# 文案段与段内查片要求"));
	// 分段判据取代逐行建镜：换行是排版，段落由语义定
	assert.match(prompt, /字幕换行是排版，不是语义边界/);
	assert.match(prompt, /# 查片标签规则/);
	assert.match(prompt, /catalogTags/);
	assert.match(prompt, /标签是入口，不是门槛/);
	assert.match(prompt, /只写画面能证的/);
	assert.doesNotMatch(prompt, /304、316 可以写|钛金刀片/);
	// 材质证不证牌号由用户要求决定，不由字幕提到决定
	assert.match(prompt, /要不要在画面里证牌号，由用户要求决定/);
	assert.match(prompt, /标识可读/);
	// 交付是段级契约：原文范围、段意、多目标，不是一镜一标签
	assert.match(prompt, /每个文案段六项/);
	assert.match(prompt, /`targets` \| 有序列表/);
	assert.match(prompt, /一段可以有几个目标/);
	// 目标分三档，核对口径不同
	assert.match(prompt, /`must`/);
	assert.match(prompt, /`support`/);
	assert.match(prompt, /`flexible`/);
	// N2 交来的实拍要求按原文范围对齐到段，跨段说明分段判错
	assert.match(prompt, /## N2 交来的实拍要求/);
	assert.match(prompt, /按原文范围对齐到段，不要按行对齐/);
	assert.match(prompt, /先怀疑分段判错了/);
	// 越界字段（入出点/景别/排除项/备用标签/片段数量）都不在交付里
	assert.match(prompt, /片段数量、几条区间、谁在前/);
	assert.match(prompt, /备用标签/);
	assert.match(prompt, /参数上屏/);
	// 读口播先定位主语，「挂回去」挂的是剪刀不是鸡
	assert.match(prompt, /先定位主语|判断谁在做什么仍然先做/);
	assert.match(prompt, /挂的是\*\*剪刀\*\*，不是鸡/);
	// 目标描述写要什么，不写不要什么；性能主张不是单帧能证的
	assert.match(prompt, /写「要什么」，不写「不要什么」/);
	assert.match(prompt, /性能主张也不是单帧能证的/);
	// 没有检索词字段，不许用自由词绕过目录
	assert.match(prompt, /也没有「检索词」这个字段/);
	// 反衬是剪辑关系，不把旧方案的具体画面写进目标
	assert.match(prompt, /「反衬」不是画面内容/);
	assert.doesNotMatch(prompt, /反衬旧方案溅得到处都是/);
	// 标签按实际命中给，允许零到四个；缺入口不等于缺画面
	assert.match(prompt, /命中几个给几个，零到四个/);
	assert.match(prompt, /空标签不是缺口/);
	assert.doesNotMatch(prompt, /二到四个/);
	// 改稿按段复用，未变的原样返回
	assert.match(prompt, /按基线版本区分改动与可复用/);
	// 收敛后的交付里不再出现条件清单式写法
	assert.doesNotMatch(prompt, /序号 \+ 素材类型 \+ 冒号/);
	assert.doesNotMatch(prompt, /displayCount/);
	assert.doesNotMatch(prompt, /# 分镜素材选段/);
});

test("clip-selection activation carries the search and boundary rules beside the flow", () => {
	const prompt = clipSelectionSkill("v3.2");
	assert.ok(prompt.includes("# 段内查片、选段与定点换片"));
	assert.match(prompt, /## 三种结局/);
	assert.match(prompt, /# 边界与跨段/);
	assert.match(prompt, /# 查片与读帧/);
	assert.match(prompt, /frameAtSec/);
	assert.match(prompt, /同一条原片、时间首尾相接、动作没断/);
	// 段级交付：有序片段清单 + 逐项目标覆盖，不是单条 chosenRange
	assert.match(prompt, /`segments` 是有序片段清单/);
	assert.match(prompt, /`coverage` 是逐项目标结论/);
	assert.match(prompt, /一段可以交多条区间/);
	// 逐项目标推进，不因一项命中就收口
	assert.match(prompt, /## 逐项目标推进/);
	assert.match(prompt, /查到剪鸡只完成三分之一/);
	// 部分覆盖先生成粗剪，缺口随版本交付
	assert.match(prompt, /## 部分覆盖时先出粗剪/);
	assert.match(prompt, /全部目标都没有可用区间时/);
	// 证据范围分两档，默认用途级
	assert.match(prompt, /用途级（默认）/);
	assert.match(prompt, /完整过程级/);
	// 定点换片按元素 ID 与描述定位，不重新全文检索
	assert.match(prompt, /## 定点换片/);
	assert.match(prompt, /不用原文重新全文检索/);
	// 完整动作长于估时按延长处理，只有全片总时长才构成冲突
	assert.match(prompt, /## 交付长度 = 动作真实长度/);
	assert.doesNotMatch(prompt, /时长冲突/);
	assert.doesNotMatch(prompt, /四种结局/);
	// 入点要求「起作用」而不是「接触」，补齐可跨相邻段，静态展示另有一套判据
	assert.match(prompt, /入点：起作用的那一帧/);
	assert.match(prompt, /接触不等于起作用/);
	assert.match(prompt, /当前段不够，就跨到相邻段/);
	assert.match(prompt, /展示类没有起点终点可言|不要求展示类目标走完动作/);
	assert.match(prompt, /特征没变（展示类）/);
	// 材质名称与牌号靠资料或标识，不靠外观；但只在要求证牌号时才找标识
	assert.match(prompt, /## 展示类只证画面能证的/);
	assert.match(prompt, /材质名称和牌号属于商品资料/);
	assert.match(prompt, /只展示实物（默认）/);
	assert.match(prompt, /字幕或原文提到牌号，不等于这段要证牌号/);
	assert.match(prompt, /以商品资料为准，本段展示刀身外观/);
	assert.match(prompt, /同一原片的当前发布版本，索引中的可用段连续覆盖/);
	assert.match(prompt, /不要为了过校验截掉动作起点或结果/);
	assert.doesNotMatch(prompt, /现行校验只认单段|IMG_5647/);
	// 输入是段级目标，标签为零个也能查
	assert.match(prompt, /N3 交来五项/);
	assert.match(prompt, /标签可能是零个/);
	// baseline 里出现过的合理化必须被点名反驳
	assert.match(prompt, /## 常见合理化/);
	assert.match(prompt, /正好 5 秒/);
	assert.match(prompt, /让口播去承担/);
	assert.match(prompt, /轻微降速补足/);
	assert.match(prompt, /一角没查到，整段退回去让用户补素材/);
	// 选段不该拿到分镜主文件，也不该出现写作类规则
	assert.doesNotMatch(prompt, /# 文案段与段内查片要求/);
	assert.doesNotMatch(prompt, /# 短视频广告口播写作手册/);
});

test("legacy callers and semantic-editing callers load their own dialogue contracts", () => {
	assert.deepEqual(listSkills().map(({ name }) => name), ["ad-copy", "clip-selection", "storyboard"]);
	for (const [name, load, prior, next] of [
		["ad-copy", adCopySkill, "5", "6"],
		["storyboard", storyboardSkill, "8", "9"],
		["clip-selection", clipSelectionSkill, "5", "6"],
	]) {
		const old = activateDialogueSkill(name);
		const current = activateDialogueSkill(name, "v3.2");
		assert.equal(old.version, prior);
		assert.equal(current.version, next);
		assert.equal(load(), modelSkillPrompt(old));
		assert.equal(load("v3.2"), modelSkillPrompt(current));
	}
	assert.match(storyboardSkill(), /八个键，一个不多/);
	assert.match(clipSelectionSkill(), /# 逐镜选段/);
	assert.doesNotMatch(clipSelectionSkill(), /`segments` 是有序片段清单/);
	assert.throws(() => activateDialogueSkill("video-preprocessing", "v3.2"), /未登记的对话 Skill/);
	assert.throws(() => listSkills("unknown"), /未登记的 Skill 流程/);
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
	assert.throws(() => registry.adCopySkill("v3.2"), /口播写作手册为空/);
	rmSync(join(directory, "ad-copy/references/writing-guide.md"));
	assert.throws(() => registry.adCopySkill("v3.2"), /无法读取 Skill「ad-copy\/references\/writing-guide.md」/);
	writeFileSync(join(directory, "storyboard/references/conditions.md"), "");
	assert.throws(() => registry.storyboardSkill("v3.2"), /查片条件规则为空/);
	rmSync(join(directory, "ad-copy/SKILL.md"));
	writeFileSync(join(directory, "storyboard/SKILL.md"), "# Missing metadata");
	assert.throws(() => registry.activateSkill("ad-copy", "v3.2"), /无法读取 Skill「ad-copy」/);
	assert.throws(() => registry.activateSkill("storyboard", "v3.2"), /元数据或正文无效/);
	assert.match(registry.adCopySkill(), /版本 5/);
	assert.match(registry.storyboardSkill(), /版本 8/);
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
