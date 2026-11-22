import type { Module } from "node:module";
import { resolve } from "node:path";

export function skillRegistry(): typeof import("../../../../../skills/registry.mjs") {
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	const requireLocal = nodeModule.createRequire(resolve(process.cwd(), "package.json"));
	return requireLocal("../../skills/registry.mjs");
}
