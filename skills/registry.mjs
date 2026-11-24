import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const definitions = {
	"ad-copy": new URL("./ad-copy/SKILL.md", import.meta.url),
	"clip-selection": new URL("./clip-selection/SKILL.md", import.meta.url),
	storyboard: new URL("./storyboard/SKILL.md", import.meta.url),
	"video-preprocessing": new URL("./video-preprocessing/SKILL.md", import.meta.url),
};

function readPackageFile(url, label) {
	try {
		return readFileSync(url, "utf8");
	} catch (cause) {
		throw new Error(`无法读取 Skill「${label}」。`, { cause });
	}
}

function definition(name) {
	if (!Object.hasOwn(definitions, name))
		throw new Error(`未登记的 Skill「${name}」。`);
	const source = readPackageFile(definitions[name], name);
	const match = source.match(
		/^---\r?\nname: ([a-z0-9-]+)\r?\ndescription: ([^\r\n]+)\r?\nversion: ([1-9]\d*)\r?\n---\r?\n([\s\S]+)$/,
	);
	if (!match || match[1] !== name || !match[2].trim() || !match[4].trim())
		throw new Error(`Skill「${name}」的元数据或正文无效。`);
	return { name, description: match[2].trim(), version: match[3], body: match[4].trim() };
}

export function listSkills() {
	return Object.keys(definitions).flatMap((id) => {
		try {
			const { name, description } = definition(id);
			return [{ name, description }];
		} catch (error) {
			console.warn(error.message);
			return [];
		}
	});
}

export function activateSkill(name) {
	return definition(name);
}

export function modelSkillPrompt(skill) {
	return `本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}`;
}

export function adCopySkill() {
	const skill = activateSkill("ad-copy");
	const guide = readPackageFile(
		new URL("./ad-copy/references/writing-guide.md", import.meta.url),
		"ad-copy/references/writing-guide.md",
	).trim();
	if (!guide) throw new Error("广告口播写作手册为空。");
	return modelSkillPrompt({ ...skill, body: skill.body + "\n\n" + guide });
}

export function storyboardSkill() {
	const skill = activateSkill("storyboard");
	const conditions = readPackageFile(
		new URL("./storyboard/references/conditions.md", import.meta.url),
		"storyboard/references/conditions.md",
	).trim();
	if (!conditions) throw new Error("查片条件规则为空。");
	return modelSkillPrompt({ ...skill, body: skill.body + "\n\n" + conditions });
}

// The V0.3 two-stage selector consumes this frozen single-segment contract.
export function legacySelectionPrompt() {
	return readPackageFile(
		new URL("./storyboard/references/selection-v03.md", import.meta.url),
		"storyboard/references/selection-v03.md",
	).trim();
}

export function clipSelectionSkill() {
	const skill = activateSkill("clip-selection");
	const packageRoot = new URL("./clip-selection/", import.meta.url);
	const readRule = (relative) =>
		readPackageFile(new URL(relative, packageRoot), "clip-selection/" + relative).trim();
	const search = readRule("references/search.md");
	const boundaries = readRule("references/boundaries.md");
	if (!search || !boundaries) throw new Error("选段规则为空。");
	return modelSkillPrompt({ ...skill, body: [skill.body, search, boundaries].join("\n\n") });
}

export function preprocessingSkill() {
	const skill = activateSkill("video-preprocessing");
	const packageRoot = new URL("./video-preprocessing/", import.meta.url);
	const readResource = (relative) =>
		readPackageFile(new URL(relative, packageRoot), "video-preprocessing/" + relative);
	const source = readResource("rules.json");
	let rules;
	try {
		rules = JSON.parse(source);
	} catch (cause) {
		throw new Error("视频预处理 Skill 的规则资源格式无效。", { cause });
	}
	const fields = ["操作演示", "产品展示"];
	const evidence = ["outcomeEvidence", "repetitionCall", "subjectClarity"];
	if (![rules?.indexInstructions, rules?.tagging, ...fields.map((field) => rules?.segmentation?.[field]),
		...evidence.map((field) => rules?.descriptionEvidence?.[field]),
	].every((value) => typeof value === "string" && value.trim())) {
		throw new Error("视频预处理 Skill 的分段、打标或描述证据规则不完整。");
	}
	const derivation = readResource("references/derivation.md");
	const cases = readResource("references/cases.md");
	if (!derivation.trim() || !cases.trim()) {
		throw new Error("视频预处理 Skill 的派生模板或案例库为空。");
	}
	const fingerprint = createHash("sha256")
		.update(source + derivation + cases)
		.digest("hex");
	return { revision: `${skill.version}:${fingerprint}`, rules, derivation, cases };
}
