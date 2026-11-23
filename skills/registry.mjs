import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const definitions = {
	"ad-copy": new URL("./ad-copy/SKILL.md", import.meta.url),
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

export function storyboardSelectionSkill() {
	const skill = activateSkill("storyboard");
	const body = readPackageFile(
		new URL("./storyboard/references/selection.md", import.meta.url),
		"storyboard/references/selection.md",
	).trim();
	if (!body) throw new Error("分镜素材选段规则为空。");
	return modelSkillPrompt({ ...skill, body });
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
	if (![rules?.tagging, ...fields.map((field) => rules?.segmentation?.[field]),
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
