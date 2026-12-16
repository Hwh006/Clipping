import type { Module } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function repositoryRoot() {
	const cwd = process.cwd();
	return existsSync(resolve(cwd, "skills/registry.mjs")) ? cwd : resolve(cwd, "../..");
}

export function skillRegistry(): typeof import("../../../../../skills/registry.mjs") {
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	const requireLocal = nodeModule.createRequire(resolve(repositoryRoot(), "package.json"));
	return requireLocal("./skills/registry.mjs");
}

export function rollingSkillPrompt(name: "storyboard" | "clip-selection", references: string[]) {
	const registry = skillRegistry();
	return registry.modelSkillPrompt(registry.activateRollingSkill(name, references));
}
