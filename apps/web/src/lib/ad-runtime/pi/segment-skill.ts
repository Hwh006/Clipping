import { createHash } from "node:crypto";
import { skillRegistry } from "../skills-server";

function selectionSkill(workflow: "v3.2" | "v3.3") {
	const skill = skillRegistry().activateDialogueSkill("clip-selection", workflow);
	const fingerprint = createHash("sha256")
		.update(JSON.stringify([skill.name, skill.version, skill.description, skill.body]))
		.digest("hex");
	return { ...skill, fingerprint };
}

export function readPiSegmentSkill(expectedFingerprint?: string, unpinnedWorkflow: "v3.2" | "v3.3" = "v3.3") {
	if (!expectedFingerprint) return selectionSkill(unpinnedWorkflow);
	const current = selectionSkill("v3.3");
	if (expectedFingerprint !== current.fingerprint) {
		const previous = selectionSkill("v3.2");
		if (previous.fingerprint === expectedFingerprint) return previous;
	}
	return current;
}
