import { copyFileSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { prepareRuntime } from "./runtime.mjs";
import { prepareServer } from "./server.mjs";

const { values } = parseArgs({
	options: { "runtime-only": { type: "boolean" }, "server-only": { type: "boolean" } },
});
if (values["runtime-only"] && values["server-only"]) throw new Error("Choose one staging target.");
const desktop = resolve(import.meta.dirname, "..");
const workspace = resolve(desktop, "../..");
const target = process.platform + "-" + process.arch;
const stage = join(desktop, ".stage");
const resources = join(stage, "resources");
mkdirSync(resources, { recursive: true });
if (realpathSync(resources) !== resources)
	throw new Error("Refusing to write through a linked staging path.");

if (!values["server-only"]) {
	const runtime = join(resources, "runtime");
	console.log("Preparing native tools for", target);
	rmSync(runtime, { force: true, recursive: true });
	prepareRuntime({ cache: join(stage, "downloads"), runtime, target });
	copyFileSync(join(desktop, "src/local-server.cjs"), join(runtime, "local-server.cjs"));
}
if (!values["runtime-only"]) {
	const server = join(resources, "server");
	console.log("Preparing local Next.js server");
	rmSync(server, { force: true, recursive: true });
	prepareServer({ workspace, server });
}
console.log("Ready:", resources);
