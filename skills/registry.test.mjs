import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { activateSkill, listSkills, modelSkillPrompt, preprocessingSkill } from "./registry.mjs";

test("discovery publishes names and descriptions; activation supplies only the chosen SOP", () => {
	const catalog = listSkills();
	assert.deepEqual(catalog.map(({ name }) => name), ["ad-copy", "storyboard", "video-preprocessing"]);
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
	assert.match(first.rules.segmentation.操作演示, /可见结果/);
	assert.match(first.rules.segmentation.产品展示, /商品全貌/);
	assert.equal(first.rules.selection.editingWindows, true);
	assert.match(first.rules.segmentation.操作演示, /各有独立可见结果时分开/);
	assert.match(first.rules.segmentation.产品展示, /重复展示选构图最稳/);
	assert.match(first.rules.tagging, /同义表达/);
	assert.match(first.rules.selection.操作演示, /动作与可见结果/);
	assert.match(first.rules.selection.产品展示, /商品或部件/);
});
