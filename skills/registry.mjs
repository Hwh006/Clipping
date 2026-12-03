import { readFileSync } from "node:fs";

const dialogueReferences = {
	"ad-copy": { files: ["writing-guide.md"], empty: "广告口播写作手册为空。" },
	"clip-selection": { files: ["search.md", "boundaries.md"], empty: "选段规则为空。" },
	storyboard: { files: ["conditions.md"], empty: "查片条件规则为空。" },
};

/** @typedef {"v3.1" | "v3.2" | "v3.3"} DialogueWorkflow */

function checkWorkflow(workflow) {
	if (workflow !== "v3.1" && workflow !== "v3.2" && workflow !== "v3.3")
		throw new Error(`未登记的 Skill 流程「${workflow}」。`);
}

function packageDirectory(name, workflow) {
	if (!Object.hasOwn(dialogueReferences, name))
		throw new Error(`未登记的 Skill「${name}」。`);
	// Existing callers still send version 3.1 storyboard and per-shot schemas.
	// The v3.2 selector and persisted N4 v19 checkpoints use the interval-only package.
	const frozen = workflow === "v3.1" || (workflow === "v3.2" && name === "clip-selection");
	return (frozen ? "compat/" + workflow + "/" : "") + name + "/";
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
			const { name, description } = definition(id, new URL(packageDirectory(id, workflow), import.meta.url));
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
	return definition(name, new URL(packageDirectory(name, workflow), import.meta.url));
}

export function modelSkillPrompt(skill) {
	return `本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}`;
}

/** @param {string} name @param {DialogueWorkflow} [workflow] */
export function activateDialogueSkill(name, workflow = "v3.1") {
	checkWorkflow(workflow);
	return readDialoguePackage(name, packageDirectory(name, workflow));
}

/** @param {"clip-selection" | "storyboard"} name */
export function activateArchivedN4V20Skill(name) {
	return readDialoguePackage(name, "compat/n4-v20/" + name + "/");
}

function readDialoguePackage(name, directory) {
	const root = new URL(directory, import.meta.url);
	const skill = definition(name, root);
	const { files, empty } = dialogueReferences[name];
	const references = files.map((file) => {
		const relative = "references/" + file;
		return readPackageFile(new URL(relative, root), name + "/" + relative).trim();
	});
	if (references.some((reference) => !reference)) throw new Error(empty);
	return { ...skill, path: "skills/" + directory + "SKILL.md", body: [skill.body, ...references].join("\n\n") };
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
