import { createHash } from "node:crypto";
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
	const manifest = skill.fingerprint && skill.resources ? `，指纹 ${skill.fingerprint}，已载入 ${skill.resources.join("、")}` : "";
	return `本次启用的 Skill：${skill.name}（版本 ${skill.version}${manifest}）\n${skill.body}`;
}

// These packages are scoped to their stage. Do not add them to the legacy
// discovery list or change the byte content of pinned dialogue packages.
const requestRules = {
	"query-rewrite": {
		required: ["output.md"],
		optional: ["understanding.md", "rewriting.md", "clarification.md", "examples.md"],
	},
	"intent-recognition": {
		required: ["intent-catalog.md", "output.md"],
		optional: ["task-relations.md", "continuation.md", "examples.md"],
	},
};
const rollingRules = {
	storyboard: ["generation-plan.md", "adjustment-plan.md", "conditions.md",
		"visual-targets.md", "narration-alignment.md", "plan-revision.md"],
	"clip-selection": ["search.md", "boundaries.md", "recovery.md"],
};

function readScopedPackage(name, directory, references) {
	const root = new URL(directory, import.meta.url);
	const skill = definition(name, root);
	const resources = [...new Set(references)];
	const files = new Map();
	const parts = resources.map(id => {
		const [file, section] = id.split("#");
		if (!files.has(file)) {
			const relative = "references/" + file;
			files.set(file, readPackageFile(new URL(relative, root), directory + relative).trim());
		}
		let body = files.get(file);
		if (section) {
			const entry = body.split(/^## /m).slice(1).find(row => row.split(/\r?\n/, 1)[0].trim() === section);
			if (!entry || !entry.slice(section.length).trim()) throw new Error("缺少意图承接规则：" + section);
			body = "## " + entry.trim();
		}
		if (!body) throw new Error("Skill 规则为空：" + id);
		return "【" + id + "】\n" + body;
	});
	const body = [skill.body, ...parts].join("\n\n");
	const fingerprint = createHash("sha256").update(JSON.stringify([name, skill.version, skill.description, body])).digest("hex");
	return { ...skill, path: "skills/" + directory + "SKILL.md", body, resources, fingerprint };
}

/**
 * @param {"storyboard"|"clip-selection"} name
 * @param {string[]} references
 */
export function activateRollingSkill(name, references) {
	if (!Object.hasOwn(rollingRules, name) || references.some(id => !rollingRules[name].includes(id)))
		throw new Error("未登记的剪辑 Skill 或规则。");
	return readScopedPackage(name, name + "/v3.6.2/", references);
}

/**
 * @param {"query-rewrite"|"intent-recognition"} name
 * @param {readonly string[]} intents Intent names from the project output schema.
 */
export function requestSkill(name, intents = []) {
	if (!Object.hasOwn(requestRules, name)) throw new Error("未登记的请求 Skill。");
	const { required, optional } = requestRules[name];
	const available = [...optional];
	if (name === "intent-recognition") {
		for (const intent of intents) {
			if (!/^[a-z_]+$/.test(intent)) throw new Error("无效意图名称。");
			available.push("intent-actions.md#" + intent);
		}
	}
	return {
		available: [...available],
		/** @param {string[]} [ids] @param {string} [baseFingerprint] */
		read(ids = [], baseFingerprint) {
			if (ids.some(id => !available.includes(id))) throw new Error("该节点未登记此规则。");
			if (baseFingerprint && readScopedPackage(name, name + "/", required).fingerprint !== baseFingerprint)
				throw new Error("请求 Skill 已变更，请按同一版本重新识别。");
			return readScopedPackage(name, name + "/", [...required, ...ids]);
		},
	};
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
