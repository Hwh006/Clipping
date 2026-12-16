// Run with Node, Bun on PATH, and Chrome installed. All media and provider responses stay inside an isolated browser context.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const web = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const tmp = await mkdtemp(join(tmpdir(), "opencut-rolling-"));
const base = "http://127.0.0.1:32983";
let browser;
try {
	const modules = {
		"components/editor/ad-workbench/work-track-run": "executeWorkTrack",
		"components/editor/ad-workbench/semantic-ledger": "reserveSemanticRun, readSemanticRun, readLatestSemanticVersion",
		"components/editor/ad-workbench/pi-recovery": "claimPiAttempt, pausePiAttempt, finishPiAttempt",
		"components/editor/ad-workbench/task-store": "storyboardDatabase",
		"services/storage/service": "storageService",
		"timeline/scenes": "buildDefaultScene",
	};
	const entry = join(tmp, "entry.ts");
	const bundle = join(tmp, "browser.js");
	await writeFile(entry, Object.entries(modules).map(([path, names]) =>
		"export { " + names + " } from " + JSON.stringify(join(web, "src", path + ".ts")) + ";").join("\n"));
	execFileSync(process.env.BUN_BIN || "bun", ["build", entry, "--target", "browser", "--external", "opencut-wasm", "--outfile", bundle], { cwd: web });
	const glue = createRequire(join(web, "package.json")).resolve("opencut-wasm").replace(/opencut_wasm\.js$/, "opencut_wasm_bg");
	const routes = {
		"/": ["text/html", '<script type="importmap">{"imports":{"opencut-wasm":"/wasm.js"}}</script>'],
		"/browser.js": ["text/javascript", await readFile(bundle)],
		"/wasm.js": ["text/javascript", `import * as glue from "/glue.js";
			const {instance} = await WebAssembly.instantiateStreaming(fetch("/native.wasm"), {"./opencut_wasm_bg.js":glue});
			glue.__wbg_set_wasm(instance.exports); instance.exports.__wbindgen_start(); export * from "/glue.js";`],
		"/glue.js": ["text/javascript", await readFile(glue + ".js")],
		"/native.wasm": ["application/wasm", await readFile(glue + ".wasm")],
	};
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const context = await browser.newContext();
	await context.route("**/*", route => {
		const url = new URL(route.request().url());
		const pair = url.origin === base && routes[url.pathname];
		return pair ? route.fulfill({ contentType: pair[0], body: pair[1] }) : route.abort();
	});
	const page = await context.newPage();
	await page.goto(base);
	for (const pass of [1, 2]) {
		if (pass === 2) await page.reload();
		const result = await page.evaluate(async pass => {
			const app = await import("/browser.js");
			const scope = { projectId: "p", taskId: "task", operationId: "delivery", productionId: "production" };
			const lines = ["先看外观。\n", "再看用法。"];
			const text = lines.join("");
			const request = { mode: "adopt", copy: { text, retain: [], source: "user" } };
			const input = { ...scope, sceneId: "target", chatId: "chat", productId: "product", skuId: "sku",
				instruction: "按原文生成，无配音", request };
			const run = await app.reserveSemanticRun(input);
			if (run.workflow !== "rolling-v3.6.2") throw Error("new run did not opt in");
			const claim = { projectId: "p", runId: "delivery", productionId: "production",
				ownerId: "owner" + pass, mode: pass === 1 ? "start" : "resume" };
			const attempt = await app.claimPiAttempt(claim);
			let scenes = sessionStorage.saved ? JSON.parse(sessionStorage.saved) :
				[app.buildDefaultScene({ name: "Main", isMain: true })];
			let saved = structuredClone(scenes), active = scenes.at(-1).id;
			const log = [];
			const project = { metadata: { id: "p", name: "测试项目" }, settings: { canvasSize: { width: 1080, height: 1920 },
				background: { type: "color", color: "#000000" }, fps: { numerator: 30, denominator: 1 } } };
			let lost = false;
			const assets = lines.map((_, i) => ({
				id: "media" + i, name: i + ".mp4", type: "video", file: new File([], i + ".mp4"), duration: 10, hasAudio: false,
				adSource: { key: "/source/" + i, sourceUrl: "/source/" + i, sourceAssetId: "asset" + i,
					sourceName: i + ".mp4", skuId: "sku", offset: 0 },
			}));
			const editor = {
				project: { getActive: () => project, getActiveOrNull: () => project, saveCurrentProject: async () => {
					saved = structuredClone(scenes);
					sessionStorage.saved = JSON.stringify(saved);
					log.push("save:" + active + ":" + saved.at(-1).tracks.main.elements.length);
					if (pass === 1) lost = true;
				} },
				scenes: { getScenes: () => scenes, getActiveScene: () => scenes.find(s => s.id === active),
					getActiveSceneOrNull: () => scenes.find(s => s.id === active),
					setScenes: next => { scenes = next.scenes; active = next.activeSceneId; },
					switchToScene: async ({ sceneId }) => { active = sceneId; } },
				playback: { pause() {}, seek() {} }, media: { getAssets: () => assets },
			};
			app.storageService.loadProject = async () => {
				if (lost) throw Error("injected receipt loss");
				return { project: { ...project, scenes: structuredClone(saved) } };
			};
			const network = window.fetch.bind(window);
			const json = Response.json.bind(Response);
			let editorRuns = 0;
			window.fetch = async (url, init) => {
				if (!init?.body) return network(url, init);
				const data = JSON.parse(init.body);
				if (url === "/api/ai-settings") return json({ token: "fixture" });
				if (url === "/api/ad-runtime/semantic" && data.action === "manuscript")
					return json({ copy: { ...request.copy, skuId: "sku", revision: run.copyRevision }, skills: [] });
				if (url.includes("lookup_product")) return json({ status: "resolved", taskId: "task", targetSkuId: "sku" });
				if (url.includes("inspect_semantic_picture")) {
					const s = data.source;
					return json({ clip: { ...s, id: s.clipId, sourceAssetId: s.assetId, productId: "product",
						outputKind: "clip_index", tags: [], sourceUrl: "/source/" + s.assetId.at(-1) } });
				}
				if (url === "/api/ad-runtime/plan") {
					const i = data.completed.length;
					if (i !== pass - 1 || data.copy.text !== text || data.cursor !== (i ? lines[0].length : 0))
						throw Error("planning ahead of saved receipt");
					log.push("plan:" + i);
					const range = { start: data.cursor, end: data.cursor + lines[i].length };
					return json({ segment: { id: data.segmentId, criteriaRevision: 1, text: lines[i], range,
						meaning: "展示", estimatedSeconds: 1, targets: [{ id: "goal", description: "展示", level: "must", tags: [] }] },
						captions: [range] });
				}
				if (url === "/api/ad-runtime/pi/rolling") {
					const { role, input } = data;
					const state = input.state;
					if (input.timeline.length !== pass - 1) throw Error("expected actual timeline");
					const i = pass - 1;
					const frame = { assetId: "asset" + i, publishedRunId: "v1", frameAtSec: 2.1, requestedAtSec: 2.1,
						frameRef: "f" + i, playbackRole: "playback", id: 1 };
					const result = { state, detail: "fixture" };
					if (role === "editor") {
						editorRuns++;
						log.push("execute:" + i);
						if (editorRuns > 2) throw Error("unexpected retry");
						result.status = "proposed";
						result.selection = { projectId: "p", taskId: "task", skuId: "sku", protocol: "v3.6.2", mode: "generate",
							segmentId: input.segment.id, criteriaRevision: 1, copyRevision: run.copyRevision, publishRevision: "v1",
							coverage: [{ targetId: "goal", status: "covered", pictureIds: ["cut"] }],
							pictures: [{ id: "cut", targetIds: ["goal"], reason: "符合", description: "展示", evidence: [frame],
								sourceDurationSec: 10, source: { assetId: frame.assetId, skuId: "sku", sourceIn: 2,
									sourceOut: pass === 2 && editorRuns === 1 ? 3.5 : 3, publishedRunId: "v1",
									sourceName: i + ".mp4", sourceFingerprint: "hash" + i, clipId: "clip" + i } }] };
					} else {
						result.status = pass === 2 && editorRuns === 1 ? "failed" : "passed";
						Object.assign(result, { evidence: [frame], fingerprint: input.fingerprint });
						log.push("reflect:" + result.status);
					}
					return new Response(JSON.stringify({ result }) + "\n");
				}
				throw Error("unexpected endpoint " + url);
			};
			const reply = await app.executeWorkTrack({ run, editor, attempt, status: () => {},
				signal: new AbortController().signal, resuming: pass === 2 });
			await (pass === 1 ? app.pausePiAttempt(attempt) : app.finishPiAttempt(attempt));
			const recorded = await app.readSemanticRun(scope);
			const savedVersion = await app.readLatestSemanticVersion(scope);
			return { log, detail: reply.text, phase: recorded.rolling?.core.phase, cursor: recorded.rolling?.core.cursor,
				version: savedVersion?.number, clips: saved.at(-1).tracks.main.elements.map(el => el.mediaId),
				receipts: recorded.rolling?.core.receipts.length, subtitles: saved.at(-1).tracks.overlay.flatMap(t => t.elements.map(e => e.params.content)) };
		}, pass);
		console.log(result);
		if (pass === 1) {
			assert.equal(result.phase, "waiting");
			assert.match(result.detail, /injected receipt loss/);
			assert.equal(result.cursor, 0);
			assert.deepEqual(result.log, ["plan:0", "execute:0", "reflect:passed", "save:target:1"]);
		} else {
			assert.equal(result.phase, "completed");
			assert.equal(result.receipts, 3);
			assert.equal(result.version, 1);
			assert.deepEqual(result.clips, ["media0", "media1"]);
			assert.deepEqual(result.subtitles, ["先看外观。\n", "再看用法。"]);
			assert.deepEqual(result.log, ["plan:1", "execute:1", "reflect:failed", "execute:1", "reflect:passed",
				"save:target:2", "save:target:2"]);
		}
	}
} finally {
	await browser?.close();
	await rm(tmp, { recursive: true, force: true });
}
