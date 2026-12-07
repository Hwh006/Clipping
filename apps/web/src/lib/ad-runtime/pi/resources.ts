import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { readPiSegmentSkill } from "./segment-skill";
import { skillRegistry } from "../skills-server";

const skillNames = {
	production: ["ad-copy", "storyboard", "clip-selection"],
	adjustment: ["ad-copy", "storyboard", "clip-selection"],
	segment: ["storyboard", "clip-selection"],
	query: [],
} as const;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Only repository-owned resources selected by the host can enter a Pi session. */
export function readPiResources(kind: keyof typeof skillNames, pinnedSelection?: ReturnType<typeof readPiSegmentSkill>) {
	const registry = skillRegistry();
	const requireLocal = createRequire(resolve(process.cwd(), "package.json"));
	const root = dirname(requireLocal.resolve("../../skills/registry.mjs"));
	const indexPath = "docs/v3.2/pi-agent-sdk/Agent.md";
	const index = readFileSync(resolve(root, "..", indexPath), "utf8");
	const skills = skillNames[kind].map((name) => {
		let skill;
		if (name === "clip-selection" && pinnedSelection)
			skill = pinnedSelection;
		else if (name === "storyboard" && pinnedSelection && Number(pinnedSelection.version) <= 20)
			// This package also contributes to the checkpoint decision identity.
			skill = registry.activateArchivedN4V20Skill(name);
		else
			skill = registry.activateDialogueSkill(name, "v3.3");
		return { ...skill, fingerprint: digest(skill.body) };
	});
	const agentsFiles = [
		{ path: indexPath, content: index },
		{ path: "OpenCut/active-capabilities", content: skills.length ?
			"当前可用 Skill；按名称用 skill_get 读取已登记的完整规则。\n" +
			skills.map((item) => item.name + "@" + item.version + " · " + item.description).join("\n") :
			"本次只读查询使用已声明的业务工具。" },
	];
	// The scoped N4 agent must be able to apply the original N3 criteria when revising query terms.
	const storyboard = skills.find(({ name }) => name === "storyboard");
	if (kind === "segment" && storyboard)
		agentsFiles.push({ path: storyboard.path, content: storyboard.body });
	return { agentsFiles, skills, indexFingerprint: digest(index) };
}
export type PiResources = ReturnType<typeof readPiResources>;
