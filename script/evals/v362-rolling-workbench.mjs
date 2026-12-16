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
		"../../../rust/ad-script/rolling-plan": "readCurrentPlan",
		"lib/ad-runtime/generated-audio": "persistGeneratedAudio",
		"components/editor/ad-workbench/semantic-ledger": "reserveSemanticRun, readSemanticRun, saveSemanticRun, readLatestSemanticVersion, readSemanticVersion",
		"components/editor/ad-workbench/semantic-revision-chat": "handleSemanticRevisionChat",
		"components/editor/ad-workbench/semantic-revision-run": "executeSemanticRevision",
		"lib/ad-timeline/receipt": "timelineRevision",
		"timeline/audio-state": "resolveEffectiveAudioGain",
		"wasm/media-time": "mediaTimeFromSeconds",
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
	for (const kind of ["subtitle", "music_volume", "replace", "recognition-unavailable", "bad-words"]) await replay(kind, routes);
} finally {
	await browser?.close();
	await rm(tmp, { recursive: true, force: true });
}

async function replay(kind, routes) {
	const narration = kind === "recognition-unavailable" || kind === "bad-words";
	const captions = narration ? ["先看外观，", "摸摸边缘。\n", "再看用法，", "轻轻一按。"] : ["先看外观。\n", "再看用法。"];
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
		const result = await page.evaluate(async ({ pass, kind, narration, cards }) => {
			const app = await import("/browser.js");
			const visual = kind === "replace";
			const scope = { projectId: "p", taskId: "task", operationId: "delivery", productionId: "production" };
			const lines = narration ? [cards[0] + cards[1], cards[2] + cards[3]] : cards;
			const text = lines.join("");
			const request = { mode: "adopt", copy: { text, retain: [], source: "user" } };
			const input = { ...scope, sceneId: "target", chatId: "chat", productId: "product", skuId: "sku",
				instruction: narration ? "按原文生成，使用已保存的整稿口播" : "按原文生成，无配音", request };
			if (kind === "subtitle") {
				const legacy = { ...input, operationId: "legacy", sceneId: "previous", taskId: "old-task" };
				if (pass === 1) await app.saveSemanticRun({ ...legacy, copyRevision: 7, executor: "semantic" });
				const prior = await app.reserveSemanticRun(legacy);
				if (prior.workflow || prior.rolling || prior.executor !== "semantic" || prior.copyRevision !== 7)
					throw Error("existing task silently migrated or acquired synthetic review history");
			}
			const run = await app.reserveSemanticRun(input);
			if (run.workflow !== "rolling-v3.6.2") throw Error("new run did not opt in");
			const claim = { projectId: "p", runId: "delivery", productionId: "production",
				ownerId: "owner" + pass, mode: pass === 1 ? "start" : "resume" };
			const attempt = await app.claimPiAttempt(claim);
			let scenes = sessionStorage.saved ? JSON.parse(sessionStorage.saved) :
				[app.buildDefaultScene({ name: "Main", isMain: true })];
			let saved = structuredClone(scenes), active = scenes.at(-1).id;
			const log = [];
			let editing, review;
			const project = { metadata: { id: "p", name: "测试项目" }, settings: { canvasSize: { width: 1080, height: 1920 },
				background: { type: "color", color: "#000000" }, fps: { numerator: 30, denominator: 1 } } };
			let lost = false;
			const assets = Array.from({ length: 4 }, (_, i) => ({
				id: "media" + i, name: i + ".mp4", type: "video", file: new File([], i + ".mp4"), duration: 10, hasAudio: false,
				adSource: { key: "/source/" + i, sourceUrl: "/source/" + i, sourceAssetId: "asset" + i,
					sourceName: i + ".mp4", skuId: "sku", offset: 0 },
			}));
			// A decodable mono WAV, optionally silent outside the mock recognition intervals.
			function tone(seconds, speech) {
				const rate = 8000, samples = seconds * rate;
				const wav = new ArrayBuffer(44 + samples);
				const view = new DataView(wav), bytes = new Uint8Array(wav);
				const tag = (offset, name) => bytes.set(new TextEncoder().encode(name), offset);
				tag(0, "RIFF"); tag(8, "WAVEfmt "); tag(36, "data");
				for (const [offset, value] of [[4, samples + 36], [16, 16], [24, rate], [28, rate], [40, samples]])
					view.setUint32(offset, value, true);
				for (const [offset, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) view.setUint16(offset, value, true);
				for (let i = 0; i < samples; i++) {
					const audible = !speech || speech.some(w => w.startSec <= i / rate && i / rate < w.endSec);
					bytes[i + 44] = 128 + (audible ? 64 * Math.sin(2 * Math.PI * 440 * i / rate) : 0);
				}
				return new Blob([wav], { type: "audio/wav" });
			}
			const starts = [0.125, 1, 2.375, 3.125];
			const words = narration ? Array.from(text.replace(/[^\p{L}]/gu, ""), (text, i) => {
				const startSec = starts[Math.floor(i / 4)] + (i % 4) / 8;
				return { text, startSec, endSec: startSec + 0.125 };
			}) : [];
			if (narration && pass === 1) {
				const asset = await app.persistGeneratedAudio({ projectId: scope.projectId, voice: "voice", text,
					requestId: "voice1", blob: tone(4, words) });
				if (asset.duration !== 4 || asset.id !== "narration-voice1") throw Error("WAV ingestion failed");
				run.generatedNarration = { assetId: asset.id, voice: "voice", requestId: "voice1",
					copyRevision: run.copyRevision, durationSec: asset.duration };
			} else if (narration && (run.generatedNarration?.assetId !== "narration-voice1" ||
				run.rolling?.audio?.words?.length !== words.length || !run.rolling?.core.pending))
				throw Error("missing audio state or pending write after reload");
			const editor = {
				project: { getActive: () => project, getActiveOrNull: () => project, saveCurrentProject: async () => {
					if (editing) {
						const snapshot = (await app.readSemanticRun(editing))?.rolling;
						if (!(snapshot?.elapsedMs > 0)) throw Error("active adjustment time was not checkpointed before writing");
						const intent = snapshot.core;
						if (!intent?.pending || intent.pending.operationId !== editing.operationId ||
							intent.pending.fingerprint !== intent.reflect?.fingerprint) throw Error("missing bound write intent");
						review = intent.reflect;
					}
					saved = structuredClone(scenes);
					sessionStorage.saved = JSON.stringify(saved);
					log.push("save:" + active + ":" + saved.at(-1).tracks.main.elements.length);
					if (pass === 1) lost = true;
				} },
				scenes: { getScenes: () => scenes, getActiveScene: () => scenes.find(s => s.id === active),
					getActiveSceneOrNull: () => scenes.find(s => s.id === active),
					setScenes: next => { scenes = next.scenes; active = next.activeSceneId; },
					switchToScene: async ({ sceneId }) => { active = sceneId; } },
				playback: { pause() {}, seek() {} },
				media: { getAssets: () => assets, setAssets: ({ assets: next }) => assets.splice(0, assets.length, ...next) },
				selection: { getSelectedElements: () => [] }, save: { getIsDirty: () => false },
			};
			app.storageService.loadProject = async () => {
				if (lost) throw Error("injected receipt loss");
				return { project: { ...project, scenes: structuredClone(saved) } };
			};
			const network = window.fetch.bind(window);
			const json = Response.json.bind(Response);
			let editorRuns = 0, asr = 0;
			const observed = [];
			window.fetch = async (url, init) => {
				if (url === "/api/ad-script/audio/recognize") {
					if (!narration || pass !== 1 || ++asr > 2 || init.body.size !== 32044) throw Error("unexpected recognition");
					if (asr === 1) return kind === "bad-words" ? json({ words: words.slice(6) })
						: json({ error: "injected ASR failure" }, { status: 503 });
					return json({ words });
				}
				if (typeof url === "string" && url.includes("/audio/")) throw Error("unexpected synthesis " + url);
				if (!init?.body) return network(url, init);
				const data = JSON.parse(init.body);
				if (url === "/api/ai-settings") return json({ token: "fixture" });
				if (url === "/api/ad-runtime/plan/adjust") {
					if (!editing || data.scope.version !== 1 || data.scope.sceneId !== active ||
						data.scope.request.kind !== kind || data.scope.revision !== app.timelineRevision(saved.at(-1).tracks) ||
						data.manuscript !== text || data.timeline.length !== 2) throw Error("wrong adjustment scope");
					log.push("plan:" + kind);
					if (visual) return json({ goal: "替换第二段画面", tasks: ["查找操作特写"], acceptance: ["展示完整操作"] });
					return json(kind === "subtitle"
						? { goal: "修改第二段字幕", tasks: ["替换字幕文本"], acceptance: ["画面、声音和其他字幕不变"] }
						: { goal: "背景音乐音量减半", tasks: ["调整增益"], acceptance: ["画面、字幕和其他声音不变"] });
				}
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
					if (narration) return json(app.readCurrentPlan(data, {
						captions: cards.slice(2 * i, 2 * i + 2), meaning: "展示",
						targets: [{ description: "展示", level: "must", tags: [], searchTerms: [], quote: i ? "用法" : "边缘" }],
					}));
					const range = { start: data.cursor, end: data.cursor + lines[i].length };
					return json({ segment: { id: data.segmentId, criteriaRevision: 1, text: lines[i], range,
						meaning: "展示", estimatedSeconds: 1, targets: [{ id: "goal", description: "展示", level: "must", tags: [] }] },
						captions: [range] });
				}
				if (url === "/api/ad-runtime/pi/rolling") {
					if (editing && !visual) throw Error("non-visual edit must not invoke visual execution or review");
					const { role, input } = data;
					const state = input.state;
					const target = input.segment.targets[0];
					if (narration) {
						const cue = input.cues?.[0], window = input.window;
						if (window?.basis !== "audio-aligned" || !window.requireFullCoverage || input.cues?.length !== 1 ||
							target.id !== cue.targetId) throw Error("missing narration timing or target binding");
						observed.push([role, target.quote, window.startSec, window.endSec, cue.startSec, cue.endSec]);
					}
					if (editing && role === "editor") {
						if (input.timeline.baselineVersion !== 1 || input.timeline.replaceSource?.assetId !== "asset1" ||
							input.mode !== "adjust" || (editorRuns && input.feedback.feedback !== "动作不完整"))
							throw Error("lost version, adjustment scope or main-agent review feedback");
					} else if (input.timeline.length !== (editing ? 2 : pass - 1)) throw Error("expected actual timeline");
					// V1 uses assets 0 and 1. The adjustment tries 2, then 3 after review.
					const i = editing ? 1 + editorRuns + Number(role === "editor") : pass - 1;
					const frame = { assetId: "asset" + i, publishedRunId: "v1", frameAtSec: 2.1, requestedAtSec: 2.1,
						frameRef: "f" + i, playbackRole: "playback", id: 1 };
					const result = { state, detail: "fixture" };
					if (role === "editor") {
						editorRuns++;
						log.push("execute:" + i);
						if (editorRuns > 2) throw Error("unexpected retry");
						result.status = "proposed";
						result.selection = { projectId: "p", taskId: "task", skuId: "sku", protocol: "v3.6.2", mode: input.mode,
							segmentId: input.segment.id, criteriaRevision: input.segment.criteriaRevision, copyRevision: run.copyRevision, publishRevision: "v1",
							coverage: [{ targetId: target.id, status: "covered", pictureIds: ["cut"] }],
							pictures: [{ id: "cut", targetIds: [target.id], reason: "符合", description: "展示", evidence: [frame],
								sourceDurationSec: 10, source: { assetId: frame.assetId, skuId: "sku", sourceIn: 2,
									sourceOut: narration ? (pass === 1 ? 4.375 : 3.625) :
										!editing && pass === 2 && editorRuns === 1 ? 3.5 : 3, publishedRunId: "v1",
									sourceName: i + ".mp4", sourceFingerprint: "hash" + i, clipId: "clip" + i } }] };
					} else {
						if (editing && (input.timeline[0].assetId !== "asset0" || input.timeline[1].assetId !== "asset1" ||
							input.selection.pictures[0].source.assetId !== frame.assetId)) throw Error("reviewing the wrong proposal");
						result.status = pass === 2 && editorRuns === 1 ? "failed" : "passed";
						if (result.status === "failed") result.detail = "动作不完整";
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
			const result = { log: [...log], detail: reply.text, phase: recorded.rolling?.core.phase, cursor: recorded.rolling?.core.cursor,
				version: savedVersion?.number, clips: saved.at(-1).tracks.main.elements.map(el => el.mediaId),
				receipts: recorded.rolling?.core.receipts.length, subtitles: saved.at(-1).tracks.overlay.flatMap(t => t.elements.map(e => e.params.content)) };
			if (narration) {
				const ticks = seconds => app.mediaTimeFromSeconds({ seconds });
				const tracks = saved.at(-1).tracks;
				const subs = tracks.overlay.flatMap(t => t.elements);
				const voice = tracks.audio.flatMap(t => t.elements);
				if (!assets.some(a => a.id === "narration-voice1" && a.file.size === 32044) ||
					voice.length !== 1 || voice[0].mediaId !== "narration-voice1" || voice[0].startTime !== 0 || voice[0].duration !== ticks(4))
					throw Error("missing, duplicated or misplaced native narration");
				if (subs.length !== pass * 2 || subs.some((e, i) => e.params.content !== cards[i] ||
					e.startTime !== ticks(starts[i]) || e.duration !== ticks(0.5))) throw Error("misaligned captions");
				if (tracks.main.elements.length !== pass || tracks.main.elements.some((v, i) =>
					v.startTime !== ticks(i ? 2.375 : 0) || v.duration !== ticks(i ? 1.625 : 2.375))) throw Error("misaligned picture");
				if (recorded.generatedNarration.alignment.length !== pass || recorded.rolling.audio.words.length !== words.length ||
					(pass === 2 && (savedVersion.arrangement.copy.text !== text ||
						JSON.stringify(savedVersion.snapshot.scene.tracks) !== JSON.stringify(tracks)))) throw Error("alignment not persisted");
				return { ...result, asr, observed };
			}
			if (pass === 1 || savedVersion?.number !== 1) return result;
			editing = { projectId: scope.projectId, operationId: kind + "-edit" };
			editorRuns = 0;
			const music = kind === "music_volume";
			let original = structuredClone(saved.at(-1));
			let editReply = await app.handleSemanticRevisionChat({
				editor, status() {}, engine: "codex",
				turn: { message: visual ? "将第二段的视频内容换成操作特写" : music ? "将背景音乐音量降低到原来的 50%" : "把第二段字幕改为「再看细节。」", messageId: editing.operationId,
					chatId: input.chatId, productionId: input.productionId, targetProjectId: scope.projectId,
					signal: new AbortController().signal, semanticCards: [reply.semanticCard] },
			});
			if (music) {
				const blocked = await app.readSemanticRun(editing);
				if (!editReply?.semanticWaiting || blocked?.rolling?.core.wait?.kind !== "blocked" ||
					log.length !== result.log.length || (await app.readLatestSemanticVersion(scope)).number !== 1)
					throw Error("missing independent BGM must block before writing");
				// Add a separate, locally decodable 2-second mono WAV just as a user would after the first prompt.
				const file = new File([tone(2)], "bgm.wav", { type: "audio/wav" });
				const decoded = await new OfflineAudioContext(1, 16000, 8000).decodeAudioData(await file.arrayBuffer());
				if (decoded.duration !== 2 || !decoded.getChannelData(0).some(Boolean)) throw Error("unreadable BGM");
				assets.push({ id: "song", type: "audio", file, name: file.name, duration: decoded.duration, hasAudio: true });
				const current = editor.scenes.getActiveScene();
				current.tracks = { ...current.tracks, audio: [...current.tracks.audio, {
					id: "music", type: "audio", muted: false, name: "背景音乐", elements: [{
						type: "audio", id: "bgm", name: file.name, sourceType: "upload", mediaId: "song", startTime: 0,
						duration: app.mediaTimeFromSeconds({ seconds: decoded.duration }), trimStart: 0, trimEnd: 0, params: { volume: -3 },
					}],
				}] };
				saved = structuredClone(scenes);
				original = structuredClone(saved.at(-1));
				editReply = await app.executeSemanticRevision({ run: blocked, editor, status() {}, signal: new AbortController().signal,
					answer: "已补充独立背景音乐，请继续。" });
			}
			const edit = (await app.readSemanticRun(editing))?.rolling?.core;
			const skip = edit?.history.find(row => row.event.type === "submit")?.reflect;
			if (!visual && (skip?.actor !== "runtime" || skip.result !== "skipped" ||
				skip.fingerprint !== review?.fingerprint || skip.reason !== review?.reason))
				throw Error("skip evidence lost during publication");
			const previous = await app.readSemanticVersion({ ...scope, number: 1 });
			const latest = await app.readLatestSemanticVersion(scope);
			const next = saved.find(scene => scene.id === latest.sceneId);
			const captions = scene => scene.tracks.overlay.flatMap(t => t.elements.map(e => e.params.content));
			const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
			const gain = scene => app.resolveEffectiveAudioGain({ element: scene.tracks.audio.at(-1).elements[0], localTime: 1 });
			result.adjustment = {
				detail: editReply?.text, phase: edit?.phase, history: edit?.history.map(row => row.event.type),
				verdict: review?.result, reason: review?.reason, logs: log.slice(result.log.length),
				version: latest.number, sceneId: latest.sceneId,
				preserved: same(previous, savedVersion) && same(original, saved.find(scene => scene.id === original.id)),
				verified: active === latest.sceneId && same(next, editor.scenes.getActiveScene()) &&
					same(next, latest.snapshot.scene) && latest.revision === app.timelineRevision(next.tracks) &&
					latest.revision === edit?.receipts[0]?.revision && (visual
						? same(next.tracks.main.elements[0], original.tracks.main.elements[0]) &&
							next.tracks.main.elements.length === 2 && next.tracks.main.elements[1].mediaId === "media3"
						: same(next.tracks.main.elements, original.tracks.main.elements)) &&
					(music ? same(next.tracks.overlay, original.tracks.overlay) : same(next.tracks.audio, original.tracks.audio)) &&
					latest.arrangement.copy.text === text,
				gainRatio: music ? gain(next) / gain(original) : undefined,
				captions: captions(next), savedCaptions: captions(latest.snapshot.scene), originalCaptions: captions(previous.snapshot.scene),
			};
			return result;
		}, { pass, kind, narration, cards: captions });
		console.log(kind, result);
		if (narration) {
			assert.equal(result.asr, pass === 1 ? 2 : 0);
			const offsets = pass === 1 ? ["边缘", 0, 2.375, 1, 1.5] : ["用法", 2.375, 4, 0, 0.5];
			const roles = pass === 1 ? ["editor", "main"] : ["editor", "main", "editor", "main"];
			assert.deepEqual(result.observed, roles.map(role => [role, ...offsets]));
		}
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
			assert.deepEqual(result.subtitles, captions);
			assert.deepEqual(result.log, ["plan:1", "execute:1", "reflect:failed", "execute:1", "reflect:passed",
				"save:target:2", "save:target:2"]);
			if (narration) continue;
			const edit = result.adjustment;
			assert.equal(edit.phase, "completed", edit.detail);
			const music = kind === "music_volume";
			const visual = kind === "replace";
			assert.deepEqual(edit.history, [...(music ? ["pause", "resume"] : []), "plan", "submit",
				...(visual ? ["reflect", "submit", "reflect"] : []), "write", "receipt"]);
			assert.equal(edit.verdict, visual ? "passed" : "skipped");
			assert.ok(edit.reason);
			assert.equal(edit.version, 2);
			assert.notEqual(edit.sceneId, "target");
			assert.deepEqual(edit.logs, ["plan:" + kind, ...(visual ? ["execute:2", "reflect:failed", "execute:3", "reflect:passed"] : []),
				"save:" + edit.sceneId + ":2"]);
			assert.equal(edit.preserved, true);
			assert.equal(edit.verified, true);
			if (music) assert.ok(Math.abs(edit.gainRatio - 0.5) < 1e-8);
			assert.deepEqual(edit.captions, kind === "subtitle" ? ["先看外观。\n", "再看细节。"] : result.subtitles);
			assert.deepEqual(edit.savedCaptions, edit.captions);
			assert.deepEqual(edit.originalCaptions, result.subtitles);
		}
	}
	if (narration) {
		await page.reload();
		const persisted = await page.evaluate(async () => {
			const app = await import("/browser.js");
			const version = await app.readLatestSemanticVersion({ projectId: "p", taskId: "task" });
			const tracks = version.snapshot.scene.tracks;
			const voice = await app.storageService.loadMediaAsset({ projectId: "p", id: "narration-voice1" });
			const audio = await new OfflineAudioContext(1, 32000, 8000).decodeAudioData(await voice.file.arrayBuffer());
			const pcm = audio.getChannelData(0);
			return { version: version.number, clips: tracks.main.elements.length, captions: tracks.overlay.flatMap(t => t.elements).length,
				voice: tracks.audio.flatMap(t => t.elements.map(e => e.mediaId)), duration: audio.duration,
				silentGap: pcm.slice(12000, 19000).every(value => Math.abs(value) < 1e-6),
				containsSignal: pcm.some(value => Math.abs(value) > 0.1) };
		});
		assert.deepEqual(persisted, { version: 1, clips: 2, captions: 4, voice: ["narration-voice1"],
			duration: 4, silentGap: true, containsSignal: true });
	}
	await context.close();
}
