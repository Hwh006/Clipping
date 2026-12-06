import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const web = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const tmp = await mkdtemp(join(tmpdir(), "opencut-v36-write-lock-"));
const origin = "http://127.0.0.1:32982";
let browser;
try {
	const entry = join(tmp, "entry.ts");
	const bundle = join(tmp, "app.js");
	await writeFile(entry,
		`export { writeWorkTrack } from ${JSON.stringify(join(web, "src/lib/ad-timeline/production-track.ts"))};\n` +
		`export { issueEditorConfirmation, runEditorTool } from ${JSON.stringify(join(web, "src/lib/ad-runtime/host.ts"))};\n`);
	execFileSync("bun", ["build", entry, "--target", "browser", "--external", "opencut-wasm", "--outfile", bundle], { cwd: web });
	const wasm = join(web, "node_modules/opencut-wasm");
	const files = new Map([
		["/", { contentType: "text/html", body: '<script type="importmap">{"imports":{"opencut-wasm":"/wasm.js"}}</script>' }],
		["/app.js", { contentType: "text/javascript", body: await readFile(bundle) }],
		["/wasm.js", { contentType: "text/javascript",
			body: 'import * as glue from "/glue.js"; const { instance } = await WebAssembly.instantiateStreaming(fetch("/core.wasm"), {"./opencut_wasm_bg.js":glue}); glue.__wbg_set_wasm(instance.exports); instance.exports.__wbindgen_start(); export * from "/glue.js";' }],
		["/glue.js", { contentType: "text/javascript", body: await readFile(join(wasm, "opencut_wasm_bg.js")) }],
		["/core.wasm", { contentType: "application/wasm", body: await readFile(join(wasm, "opencut_wasm_bg.wasm")) }],
	]);
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const context = await browser.newContext();
	await context.route(origin + "/**", route => {
		const file = files.get(new URL(route.request().url()).pathname);
		return file ? route.fulfill(file) : route.abort();
	});
	const [productionPage, editPage] = await Promise.all([context.newPage(), context.newPage()]);
	await Promise.all([productionPage.goto(origin), editPage.goto(origin)]);
	await productionPage.evaluate(async () => {
		const { writeWorkTrack } = await import("/app.js");
		const gate = Promise.withResolvers();
		const entered = Promise.withResolvers();
		window.releaseWriter = gate.resolve;
		window.production = writeWorkTrack({
			binding: { projectId: "shared" }, signal: new AbortController().signal,
			verify: async () => {
				entered.resolve();
				await gate.promise;
				throw new Error("fixture stopped before media");
			},
		}).catch(error => error.message);
		await entered.promise;
	});
	const beforeRelease = await editPage.evaluate(async () => {
		const { runEditorTool, issueEditorConfirmation } = await import("/app.js");
		const edit = (projectId) => {
			const runId = crypto.randomUUID();
			const identity = { name: "timeline_update_subtitle", entry: "button", projectId, runId,
				input: { projectId, sceneId: "saved-scene", expectedRevision: "verified" } };
			return runEditorTool({ ...identity, operationId: runId, callId: runId,
				confirmation: issueEditorConfirmation({ ...identity, source: { kind: "button", id: runId } }),
				validateTarget: async () => { window.checkedProjects.push(projectId); },
				execute: async () => ({ result: "success", value: projectId }),
			});
		};
		window.checkedProjects = [];
		window.sameProject = edit("shared");
		await edit("independent");
		return window.checkedProjects.slice();
	});
	assert.deepEqual(beforeRelease, ["independent"]);
	await productionPage.evaluate(() => window.releaseWriter());
	assert.equal(await productionPage.evaluate(() => window.production), "fixture stopped before media");
	const committed = await editPage.evaluate(() => window.sameProject);
	assert.equal(committed.status, "completed");
	assert.equal(committed.value, "shared");
	console.log("AC36-55 passed: an edit waits before validating the project while production holds its write lock; another project proceeds.");
} finally {
	await browser?.close();
	await rm(tmp, { recursive: true, force: true });
}
