import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const dialogueReferences = {
	"ad-copy": { files: ["writing-guide.md"], empty: "广告口播写作手册为空。" },
	"clip-selection": { files: ["search.md", "boundaries.md"], empty: "选段规则为空。" },
	storyboard: { files: ["conditions.md"], empty: "查片条件规则为空。" },
};

/** @typedef {"v3.1" | "v3.2"} DialogueWorkflow */

function checkWorkflow(workflow) {
	if (workflow !== "v3.1" && workflow !== "v3.2")
		throw new Error(`未登记的 Skill 流程「${workflow}」。`);
}

function packageRoot(name, workflow) {
	if (name === "video-preprocessing") return new URL("./video-preprocessing/", import.meta.url);
	if (!Object.hasOwn(dialogueReferences, name))
		throw new Error(`未登记的 Skill「${name}」。`);
	// Existing callers still send version 3.1 storyboard and per-shot schemas.
	const directory = workflow === "v3.1" ? "./compat/v3.1/" : "./";
	return new URL(directory + name + "/", import.meta.url);
}

function readPackageFile(url, label) {
	try {
		return readFileSync(url, "utf8");
	} catch (cause) {
		throw new Error(`无法读取 Skill「${label}」。`, { cause });
	}
}

function definition(name, root) {
	const source = readPackageFile(new URL("SKILL.md", root), name);
	const match = source.match(
		/^---\r?\nname: ([a-z0-9-]+)\r?\ndescription: ([^\r\n]+)\r?\nversion: ([1-9]\d*)\r?\n---\r?\n([\s\S]+)$/,
	);
	if (!match || match[1] !== name || !match[2].trim() || !match[4].trim())
		throw new Error(`Skill「${name}」的元数据或正文无效。`);
	return { name, description: match[2].trim(), version: match[3], body: match[4].trim() };
}

/** @param {DialogueWorkflow} [workflow] */
export function listSkills(workflow = "v3.1") {
	checkWorkflow(workflow);
	return Object.keys(dialogueReferences).flatMap((id) => {
		try {
			const { name, description } = definition(id, packageRoot(id, workflow));
			return [{ name, description }];
		} catch (error) {
			console.warn(error.message);
			return [];
		}
	});
}

/** @param {string} name @param {DialogueWorkflow} [workflow] */
export function activateSkill(name, workflow = "v3.1") {
	checkWorkflow(workflow);
	return definition(name, packageRoot(name, workflow));
}

export function modelSkillPrompt(skill) {
	return `本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}`;
}

/** @param {string} name @param {DialogueWorkflow} [workflow] */
export function activateDialogueSkill(name, workflow = "v3.1") {
	checkWorkflow(workflow);
	if (!Object.hasOwn(dialogueReferences, name))
		throw new Error(`未登记的对话 Skill「${name}」。`);
	const root = packageRoot(name, workflow);
	const skill = definition(name, root);
	const { files, empty } = dialogueReferences[name];
	const references = files.map((file) => {
		const relative = "references/" + file;
		return readPackageFile(new URL(relative, root), name + "/" + relative).trim();
	});
	if (references.some((reference) => !reference)) throw new Error(empty);
	return { ...skill, body: [skill.body, ...references].join("\n\n") };
}

/** @param {DialogueWorkflow} [workflow] */
export function adCopySkill(workflow = "v3.1") {
	return modelSkillPrompt(activateDialogueSkill("ad-copy", workflow));
}

/** @param {DialogueWorkflow} [workflow] */
export function storyboardSkill(workflow = "v3.1") {
	return modelSkillPrompt(activateDialogueSkill("storyboard", workflow));
}

// The V0.3 two-stage selector consumes this frozen single-segment contract.
export function legacySelectionPrompt() {
	return readPackageFile(
		new URL("./storyboard/references/selection-v03.md", import.meta.url),
		"storyboard/references/selection-v03.md",
	).trim();
}

/** @param {DialogueWorkflow} [workflow] */
export function clipSelectionSkill(workflow = "v3.1") {
	return modelSkillPrompt(activateDialogueSkill("clip-selection", workflow));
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
