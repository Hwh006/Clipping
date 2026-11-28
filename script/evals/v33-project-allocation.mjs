// Runs the browser's native project storage, project-create host and project-scoped editor in a fresh profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const require = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const temp = await mkdtemp(join(tmpdir(), "opencut-video-project-"));
let browser;
try {
	const entry = join(temp, "fixture.ts");
	const script = join(temp, "app.js");
	await writeFile(entry, [
		["EditorCore", "core/index.ts"],
		["allocateVideoProject, createChatProject", "components/editor/ad-workbench/video-project.ts"],
		["storageService", "services/storage/service.ts"],
	].map(([symbols, path]) => "export {" + symbols + "} from " + JSON.stringify(join(web, "src", path))).join("\n"));
	execFileSync("bun", ["build", entry, "--target", "browser", "--external", "opencut-wasm", "--outfile", script], { cwd: web });
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const page = await browser.newPage();
	const wasmPackage = join(web, "node_modules/opencut-wasm");
	const files = new Map([
		["/", ["text/html", '<script type="importmap">{"imports":{"opencut-wasm":"/wasm.js"}}</script>']],
		["/app.js", ["text/javascript", await readFile(script)]],
		["/wasm.js", ["text/javascript", `import * as glue from "/glue.js";
const { instance } = await WebAssembly.instantiateStreaming(fetch("/core.wasm"), {"./opencut_wasm_bg.js":glue});
glue.__wbg_set_wasm(instance.exports); instance.exports.__wbindgen_start(); export * from "/glue.js";`]],
		["/glue.js", ["text/javascript", await readFile(join(wasmPackage, "opencut_wasm_bg.js"))]],
		["/core.wasm", ["application/wasm", await readFile(join(wasmPackage, "opencut_wasm_bg.wasm"))]],
	]);
	await page.route("http://localhost:32999/**", (route) => {
		const resource = files.get(new URL(route.request().url()).pathname);
		return resource ? route.fulfill({ contentType: resource[0], body: resource[1] }) : route.abort();
	});
	await page.goto("http://localhost:32999/");
	const results = await page.evaluate(async () => {
		const { EditorCore, storageService, allocateVideoProject, createChatProject } = await import("/app.js");
		const editor = EditorCore.getInstance();
		const options = { editor, chatId: "one-chat", sourceMessageId: "source", signal: new AbortController().signal };
		const first = await createChatProject({ ...options, itemId: "standalone" });
		await editor.project.loadProject({ id: first.projectId });
		const a = await allocateVideoProject({ ...options, itemId: "a", currentProjectId: first.projectId, allowCurrent: true });
		const create = editor.project.createNewProject.bind(editor.project);
		let lost = false;
		editor.project.createNewProject = async (args) => {
			const id = await create(args);
			if (!lost) { lost = true; throw Error("fixture: response lost after commit"); }
			return id;
		};
		const bRequest = { ...options, itemId: "b", currentProjectId: first.projectId, allowCurrent: true };
		let lostReported = false;
		try { await allocateVideoProject(bRequest); } catch { lostReported = true; }
		editor.project.createNewProject = create;
		const b = await allocateVideoProject(bRequest);
		const [again, c] = await Promise.all([
			allocateVideoProject(bRequest),
			allocateVideoProject({ ...bRequest, itemId: "c" }),
		]);
		let failOnce = true;
		editor.project.createNewProject = async (args) => {
			if (failOnce) { failOnce = false; throw Error("fixture: stopped before commit"); }
			return create(args);
		};
		const named = { ...options, itemId: "named", name: "指定名称" };
		let interrupted = false;
		try { await createChatProject(named); } catch { interrupted = true; }
		const resumed = await createChatProject(named);
		editor.project.createNewProject = create;
		const [d, e] = await Promise.all(["d", "e"].map((itemId) => allocateVideoProject({ ...bRequest, itemId })));
		let occupiedRefused = false;
		try { await allocateVideoProject({ ...bRequest, itemId: "conflict", explicitProjectId: a.projectId }); }
		catch { occupiedRefused = true; }
		await EditorCore.withProject(editor, b.projectId, async (background) => {
			await background.project.updateSettings({ settings: { canvasSize: { width: 444, height: 888 } } });
			await background.project.saveCurrentProject({ throwOnError: true });
		});
		let concurrentRejected = false;
		await EditorCore.withProject(editor, b.projectId, async (background) => {
			await editor.project.renameProject({ id: b.projectId, name: "用户改名" });
			try { await background.project.saveCurrentProject({ throwOnError: true }); }
			catch { concurrentRejected = true; }
		});
		const storedB = (await storageService.loadProject({ id: b.projectId })).project;
		return { first, a, b, again, c, d, e, resumed, lostReported, interrupted, occupiedRefused, concurrentRejected,
			total: (await storageService.loadAllProjectsMetadata()).length, nameB: storedB.metadata.name,
			widthB: storedB.settings.canvasSize.width, widthA: editor.project.getActive().settings.canvasSize.width,
			visible: editor.project.getActive().metadata.id };
	});
	const { first, a, b, again, c, d, e, resumed } = results;
	assert.equal(first.projectName, "新建项目1");
	assert.equal(a.projectId, first.projectId);
	assert.equal(b.projectName, "新建项目2");
	assert.equal(c.projectName, "新建项目3");
	assert.deepEqual(new Set([d.projectName, e.projectName]), new Set(["新建项目4", "新建项目5"]));
	assert.equal(resumed.projectName, "指定名称");
	assert.equal(again.projectId, b.projectId);
	assert.equal(again.videoId, b.videoId);
	assert.equal(again.operationId, b.operationId);
	assert.notEqual(a.videoId, b.videoId);
	assert.equal(results.total, 6);
	for (const key of ["lostReported", "interrupted", "occupiedRefused", "concurrentRejected"]) assert.equal(results[key], true, key);
	assert.equal(results.visible, a.projectId);
	assert.equal(results.nameB, "用户改名");
	assert.notEqual(results.widthA, results.widthB);
	assert.equal(results.widthB, 444);
	console.log("AC33-06/21 project host: unique names, empty/occupied projects, pre/post-write retries, detached native settings and concurrent edit protection passed");
} finally {
	await browser?.close();
	await rm(temp, { recursive: true, force: true });
}
