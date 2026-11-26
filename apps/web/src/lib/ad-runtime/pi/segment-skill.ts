import { createHash } from "node:crypto";
import { skillRegistry } from "../skills-server";

export function readPiSegmentSkill() {
	const skill = skillRegistry().activateDialogueSkill("clip-selection", "v3.2");
	const fingerprint = createHash("sha256")
		.update(JSON.stringify([skill.name, skill.version, skill.description, skill.body]))
		.digest("hex");
	return { ...skill, fingerprint };
}
