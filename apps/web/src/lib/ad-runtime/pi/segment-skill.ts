import { createHash } from "node:crypto";
import { projectAssetSearchSkill } from "../../../../../../rust/ad-script/project-asset-search.mjs";
import { skillRegistry } from "../skills-server";

function withFingerprint<T extends { name: string; version: string; description: string; body: string }>(skill: T) {
	const fingerprint = createHash("sha256")
		.update(JSON.stringify([skill.name, skill.version, skill.description, skill.body]))
		.digest("hex");
	return { ...skill, fingerprint };
}

export function readProjectAssetSearchSkill() {
	return withFingerprint(projectAssetSearchSkill);
}

function selectionSkill(workflow: "v3.2" | "v3.3" | "n4-v20") {
	const registry = skillRegistry();
	const skill = workflow === "n4-v20"
		? registry.activateArchivedN4V20Skill("clip-selection")
		: registry.activateDialogueSkill("clip-selection", workflow);
	return withFingerprint(skill);
}

export function readPiSegmentSkill(expectedFingerprint?: string, unpinnedWorkflow: "v3.2" | "v3.3" = "v3.3") {
	if (!expectedFingerprint) return selectionSkill(unpinnedWorkflow);
	const current = selectionSkill("v3.3");
	if (current.fingerprint === expectedFingerprint) return current;
	for (const archive of ["n4-v20", "v3.2"] as const) {
		const previous = selectionSkill(archive);
		if (previous.fingerprint === expectedFingerprint) return previous;
	}
	return current;
}
