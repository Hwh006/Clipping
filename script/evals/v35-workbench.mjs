// Run a Page case through the OpenCut workbench using a single fixture configuration.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cases = new Map([
	["OC-01", "edits"],
	["OC-02", "facts"],
	["OC-03", "facts"],
	["OC-04", "facts"],
	["OC-05A", "edits"],
	["OC-05B", "edits"],
	["OC-06", "edits"],
	["OC-07", "preview"],
	["OC-08", "edits"],
	["OC-09", "tasks"],
	["OC-10", "tasks"],
]);
const [id, evidence] = process.argv.slice(2);
if (!cases.has(id) || !evidence)
	throw new Error(
		"用法：node script/evals/v35-workbench.mjs <用例> <证据输出路径>。用例：" +
			[...cases.keys()].join("、"),
	);
const env = { ...process.env };
for (const key of [
	"OPENCUT_AD_ORIGIN",
	"OPENCUT_FIXTURE_ORIGIN",
	"OPENCUT_FIXTURE_PROJECT",
	"OPENCUT_FIXTURE_PROFILE",
	"OPENCUT_LIBRARY_DB",
])
	if (!env[key]) throw new Error("缺少隔离验收配置 " + key);
Object.assign(env, {
	OPENCUT_V35_CASE: id,
	OPENCUT_TEST_CASE: id,
	OPENCUT_TEST_EVIDENCE: evidence,
	OPENCUT_EVIDENCE_FILE: evidence,
	OPENCUT_TEST_PROFILE: env.OPENCUT_FIXTURE_PROFILE,
	OPENCUT_FIXTURE_DB: env.OPENCUT_LIBRARY_DB,
	OPENCUT_SEED_LIBRARY: env.OPENCUT_LIBRARY_DB,
});
const script = fileURLToPath(
	new URL("./v35-project-" + cases.get(id) + ".mjs", import.meta.url),
);
const result = spawnSync(process.execPath, [script], { env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
