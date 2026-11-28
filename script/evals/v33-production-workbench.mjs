// Fixed model and N4 replies. The actual chat, project storage, media import, editor writes and readbacks run in Chrome.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { productFactsKey } from "../../rust/ad-script/semantic-product.mjs";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3173";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const file = fileURLToPath(new URL("../../verification/ad-workbench/kitchen-scissors.mp4", import.meta.url));
const product = { id: "p", name: "磁吸厨房剪刀", skus: [{ id: "sku", name: "白柄" }] };
const fingerprint = "f".repeat(64);
const initial = ["厨房剪刀很顺手。", "剪完放回刀套里。"];
const replacement = "厨房剪刀能挂放。";

const findSegment = (i) => "segment-" + (i + 1);
function segments(copy, revision) {
	const texts = [copy.slice(0, initial[0].length), copy.slice(initial[0].length)];
	let offset = 0;
	return texts.map((text, i) => {
		const start = offset, id = findSegment(i);
		offset += text.length;
		return { id, text, criteriaRevision: revision, range: { start, end: offset }, meaning: text,
			targets: [
				{ id: id + "-must", description: "呈现" + text, level: "must", tags: [] },
				{ id: id + "-flex", description: "可选细节", level: "flexible", tags: [] },
			] };
	});
}
async function fixedSelection(input, projectId, missing, catalog) {
	const { segment } = input;
	const id = segment.id;
	const assetId = "asset-" + id;
	const source = { assetId, sourceName: assetId + ".mp4", sourceFingerprint: "sha-" + id, skuId: "sku",
		clipId: "clip-" + id, publishedRunId: "n1-" + id, sourceIn: 0.5, sourceOut: 1.75 };
	const current = segment.targets[0].id;
	const picture = { id: "picture-" + id, source, sourceDurationSec: 6.083628,
		targetIds: [current], description: segment.text, reason: "两张夹具实帧", evidence: [0.6, 1.2, 1.75].map((time, i) =>
			({ id: i, assetId, publishedRunId: source.publishedRunId, frameAtSec: time, requestedAtSec: time,
				frameRef: "fixture-" + id + "-" + i, playbackRole: i === 2 ? "reference" : "playback" })) };
	const queries = (missing ? ["剪蟹", "蟹壳分开"] : ["厨房剪刀"]).map((term, i) => ({
		queryId: id + "-q" + i, targetId: current, terms: [term], publishRevision: catalog.publishRevision,
		candidates: [{ assetId, publishedRunId: source.publishedRunId, ranges: [{ rangeId: source.clipId }] }],
		...(i && { n3Revision: { skill: "storyboard", version: "19", priorQueryId: id + "-q0", priorTerms: ["剪蟹"], proposedTerms: [term],
			projectId, taskId: input.taskId, copyRevision: input.copyRevision, criteriaRevision: segment.criteriaRevision,
			targetId: current, segmentId: id, skuId: "sku", publishRevision: catalog.publishRevision, tags: [] } }),
	}));
	return { skillVersion: "18", skillFingerprint: fingerprint, trace: queries.map((q) => ({ tool: "clip_search", ...q })),
		pi: { reason: "complete" }, selection: {
			protocol: "v3.3", mode: "generate", projectId, skuId: "sku", taskId: input.taskId, productFactsKey: await productFactsKey(catalog.productFacts),
			segmentId: id, copyRevision: input.copyRevision, criteriaRevision: segment.criteriaRevision,
			searches: queries, publishRevision: catalog.publishRevision, pictures: [picture], coverage: [
				missing ? { targetId: current, status: "partial", pictureIds: [picture.id], detail: "换词后二查仍缺少结果实帧。" }
					: { targetId: current, status: "covered", pictureIds: [picture.id] },
				{ targetId: segment.targets[1].id, status: "missing", detail: "辅助特写不影响当前原文，可省略。" },
			],
		} };
}
async function state(page, projectId) {
	return page.evaluate(async (id) => {
		async function get(name, store, select) {
			const db = await new Promise((resolve, reject) => {
				const request = indexedDB.open(name);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			try { return await new Promise((resolve, reject) => {
				const request = select(db.transaction(store).objectStore(store));
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			}); } finally { db.close(); }
		}
		const [records, project] = await Promise.all([get("opencut-ad-storyboards", "storyboardWrites", (s) => s.getAll()),
			get("video-editor-projects", "projects", (s) => s.get(id))]);
		const run = records.find((r) => r.projectId === id && r.track && r.chatId);
		const versions = records.filter((r) => r.arrangement?.projectId === id && r.number && r.format === "semantic-cut-v1");
		const scene = project.scenes.find((s) => s.id === run?.sceneId);
		return { run, versions, scene, sourceScene: project.scenes.find(s=>s.tracks.audio.some(t=>t.id==="speech") && s.id!==scene?.id) };
	}, projectId);
}
const readFirst = [["timeline_get", "search"], ["product_lookup", "search"]];
const readProduct = [["product_lookup", "search"], ["timeline_get", "search"]];
const search = ["select_semantic_segment", "search"], write = ["timeline_write_segment", "write"];
const finish = [["timeline_save", "save"], ["timeline_get", "verify"]];
async function seedNarration(page, projectId) {
	await page.evaluate(async ({projectId, lines}) => {
		const mediaId = "narration-fixture", length = 2.5, rate = 8000, ticks = 120000;
		const bytes = new Uint8Array(44 + length * rate * 2);
		const view = new DataView(bytes.buffer);
		const ascii = (offset, text) => bytes.set(new TextEncoder().encode(text), offset);
		ascii(0,"RIFF"); view.setUint32(4, bytes.length - 8, true); ascii(8,"WAVEfmt ");
		view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
		view.setUint32(24,rate,true); view.setUint32(28,rate * 2,true);
		view.setUint16(32,2,true); view.setUint16(34,16,true); ascii(36,"data"); view.setUint32(40,bytes.length-44,true);
		for (let sample = 0; sample < rate * length; sample++) view.setInt16(44 + sample*2, 2000 * Math.sin(sample/8), true);
		const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle("media-files-"+projectId,{create:true});
		const writer = await (await directory.getFileHandle(mediaId,{create:true})).createWritable();
		await writer.write(bytes); await writer.close();
		const update = async (dbName, storeName, callback) => {
			const db = await new Promise((resolve,reject) => {
				const r=indexedDB.open(dbName);r.onupgradeneeded=()=>r.result.createObjectStore(storeName,{keyPath:"id"});
				r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
			});
			try { await new Promise((resolve,reject) => {
				const tx=db.transaction(storeName,"readwrite");tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
				callback(tx.objectStore(storeName));
			}); } finally { db.close(); }
		};
		await update("video-editor-media-"+projectId,"media-metadata", s=>s.put({id:mediaId,name:"口播.wav",hasAudio:true,
			type:"audio", duration:length, size:bytes.length, lastModified:1}));
		await update("video-editor-projects","projects",store=>{
			const read=store.get(projectId);
			read.onsuccess=()=>{
				const project=read.result;
				const scene=project.scenes.find(s=>s.id===project.currentSceneId);
				scene.tracks.audio.push({id:"speech",name:"口播",type:"audio",muted:false,elements:[{
					type:"audio",sourceType:"upload",id:"speech-element",mediaId,name:"口播.wav",startTime:0,duration:length*ticks,
					trimStart:0,trimEnd:0,sourceDuration:length*ticks,params:{muted:false}}]});
				scene.tracks.overlay.push({id:"speech-captions",name:"参考字幕",type:"text",hidden:true,elements:lines.map((text,i)=>({
					type:"text",id:"speech-cue-"+i,name:"参考字幕",subtitleTimingSource:"imported",startTime:i*1.25*ticks,
					duration:1.25*ticks,trimStart:0,trimEnd:0,params:{content:text}}))});
				store.put(project);
			};
		});
	},{projectId,lines:initial});
	await page.reload({waitUntil:"domcontentloaded"});
}
async function scenario(browser, mode) {
	const page = await browser.newPage();
	await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
	page.setDefaultTimeout(35000);
	const calls = [], requests = [], commands = new Map();
	const failure = Promise.withResolvers();
	void failure.promise.catch(() => {});
	let id, generated, mid, projectId;
	const supplemented = mode === "new-footage";
	const skipLast = mode === "constrained-last";
	const constrained = mode === "constrained-skip" || skipLast;
	const restoring = mode === "restore-skip";
	const adopting = mode === "adopt-draft";
	const newCopy = initial[0] + "用完挂回墙上。";
	const adoptMessage = "原制作任务改为采用刚保存的新整稿，继续制作。";
	let draftRef;
	const interruptedAnswer = ["accepted-refresh","issued-refresh"].includes(mode);
	const queue = mode === "capacity";
	let queuedContext;
	const skipped = mode === "skip" || queue || restoring || constrained || interruptedAnswer;
	const instruction = "做一条磁吸厨房剪刀的广告，" + (constrained ? "沿用已有配音，保留全部字幕，硬性时长固定为 10 秒，" : "") + "文案：" + initial.join("");
	const stale = mode === "republish" || mode === "product-change";
	const firstAlreadyWritten = stale || skipLast || supplemented || adopting;
	const catalog = { publishRevision: "catalog", productFacts: { skuId: "sku", skuRevision: 1 } };
	let updated = false;
	const implement = (url, handler) => page.route(url, async (route) => {
		try { await handler(route); }
		catch (error) { failure.reject(error); await route.abort().catch(() => {}); }
	});
	const json = (route, value) => route.fulfill({ json: value });
	await page.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	await implement("**/api/ai-settings", (route) => json(route, route.request().method() === "POST" ? { token: "fixture" } :
		{ provider: "deepseek", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: "saved" }));
	await implement("**/api/ad-runtime/query-rewrite", (route) => {
		const input = route.request().postDataJSON();
		const q = input.query;
		if (q === adoptMessage) draftRef = input.business_context.manuscripts?.at(-1)?.messageId;
		return json(route, { original_query: q, rewritten_query: q, need_clarification: false, clarification_question: null });
	});
	await implement("**/api/ad-runtime/intent", (route) => {
		const q = route.request().postDataJSON().original_query;
		const task = { query_task_id: "q1", intent: adopting && q.startsWith("文案：") ? "fallback" : "script_generate",user_request:q,rewritten_request:q };
		if (adopting && q === adoptMessage) {
			assert.ok(draftRef);
			task.continuation = {taskId:id.taskId,operationId:id.runId,action:"adopt_draft",manuscriptRef:draftRef};
		}
		return json(route,{status:"recognized",tasks:[task],execution_order:["q1"],relations:[],response_constraints:[],clarification_question:null});
	});
	await implement("**/api/ad-library/**", (route) => {
		const name = new URL(route.request().url()).pathname.split("/").at(-1);
		if (name === "catalog") return json(route, { products: [product], clips: [] });
		if (name === "lookup_product") return json(route, { status: "resolved", taskId: route.request().postDataJSON().taskId, targetSkuId: "sku" });
		if (name === "clip_search") {
			const scope = route.request().postDataJSON();
			assert.equal(scope.skuId, "sku");
			assert.equal(scope.taskId, id.taskId);
			return json(route, { ...catalog, projectId, taskId: scope.taskId, targetSkuId: scope.skuId,
				queryStatus: "succeeded", outcome: "complete", unprocessedAssetIds: [] });
		}
		if (name === "inspect_semantic_picture") {
			const { source } = route.request().postDataJSON();
			return json(route, { clip: { id: source.clipId, productId: product.id, skuId: "sku", sourceAssetId: source.assetId,
				sourceName: source.sourceName, sourceUrl: "/api/ad-library/media?ref=" + source.assetId, outputKind: "clip_index",
				previewUrl: "", label: "夹具原片", tags: [], sourceIn: source.sourceIn, sourceOut: source.sourceOut } });
		}
		if (name === "media") return route.fulfill({ path: file, contentType: "video/mp4" });
		return json(route, name === "listProducts" ? [] : { assets: [] });
	});
	await implement("**/api/ad-runtime/semantic", (route) => {
		if (route.request().method() === "GET") return json(route, { newTasksEnabled: true });
		const input = route.request().postDataJSON();
		if (input.action === "manuscript") {
			assert.equal(input.request.copy.text, initial.join(""));
			return json(route, { copy: { ...input.request.copy, revision: input.copyRevision, skuId: "sku" }, skills: [] });
		}
		if (input.action === "analyze") return json(route, { copy: input.copy, skills: [{ name: "storyboard", version: "19" }],
			segments: segments(input.copy.text, input.criteriaRevision) });
		if (input.action === "revise_pending_segment") {
			assert.equal(input.replacement, replacement);
			const copy = { ...input.baseline.copy, text: replacement + initial[1], revision: input.copyRevision };
			const next = segments(copy.text, input.criteriaRevision);
			next[1].criteriaRevision = input.baseline.segments[1].criteriaRevision;
			return json(route, { copy, segments: next, skills: [{ name: "storyboard", version: "19" }], affectedSegmentIds: [findSegment(0)] });
		}
		assert.equal(input.action, "captions");
		assert.equal(input.skillFingerprint, fingerprint);
		return json(route, { skill: { version: "18" }, captions: input.segments.filter((s) => input.captionSegmentIds.includes(s.id))
			.map((s) => ({ segmentId: s.id, ranges: [s.range] })) });
	});
	await implement("**/api/ad-runtime/pi/segment", async (route) => {
		const { input, projectId: scoped } = route.request().postDataJSON();
		assert.equal(scoped, projectId); assert.equal(input.selectionMode, "generate"); assert.equal(input.taskId, id.taskId);
		requests.push(input);
		if (input.segment.id === findSegment(1)) assert.deepEqual(input.usedSources.map((s) => s.assetId), skipped && !skipLast ? [] : ["asset-segment-1"]);
		const missing = firstAlreadyWritten ? !updated && input.segment.id === findSegment(1) : mode !== "lost-ack" && input.segment.text === initial[0] && !(restoring && updated);
		const result = await fixedSelection(input, scoped, missing, catalog);
		if (mode === "lost-ack" && input.segment.id === findSegment(0)) {
			const { pictures: [picture], coverage } = result.selection;
			const second = input.segment.targets[1].id;
			picture.targetIds.push(second);
			picture.targetEvidence = picture.targetIds.map((targetId) => ({
				targetId, description: picture.description, reason: "本目标的实帧确认", evidence: picture.evidence,
			}));
			coverage[1] = { targetId: second, status: "covered", pictureIds: [picture.id] };
			result.selection.searches.push({ ...result.selection.searches[0], queryId: "shared-second-query", targetId: second });
		}
		return json(route, result);
	});
	await implement("**/api/ad-runtime/pi", async (route) => {
		if (route.request().method() === "GET") return json(route, { enabled: true, productionEnabled: true });
		const data = route.request().postDataJSON();
		if (route.request().method() === "PUT") {
			const cmd = commands.get(data.requestId);
			assert.deepEqual(data.context, id);
			calls.push({ name: cmd.name, stage: cmd.stage, status: data.status, next: data.nextStage });
			if (cmd.invalid) assert.equal(data.status, "retryable");
			else if (cmd.waiting) assert.equal(data.status, "waiting", JSON.stringify(data.value));
			else assert.equal(data.status, "completed", JSON.stringify({ cmd, data }));
			if (stale && cmd.name === "task_segment_update") { assert.equal(data.value.action, "recheck"); assert.equal(data.nextStage, "search"); }
			if (cmd.name === "timeline_get" && data.value?.status === "empty") assert.equal(data.value.revision, "empty");
			if (cmd.name === write[0] && !mid && (!skipped || skipLast)) {
				mid = await state(page, projectId);
				assert.equal(mid.run.track.writes.length, 1); assert.equal(mid.versions.length, 0);
				assert.equal(mid.scene.tracks.main.elements.length, 1);
				assert.equal(mid.scene.tracks.main.adSemanticGeneration.operationId, mid.run.track.writes[0].operationId);
				if (mode === "lost-ack") return route.fulfill({ status: 409, json: { error: "夹具丢失首次写轨回执" } });
			}
			return route.fulfill({ status: 204 });
		}
		if (queue && !queuedContext) {
			queuedContext = data.context;
			return route.fulfill({status:429, headers:{"Retry-After":"1"}, json:{code:"workbench_capacity",error:"工作台的 8 个执行位置均在使用，正在排队等待空位。"}});
		}
		if (queue && !id) assert.deepEqual(data.context,queuedContext);
		const resume = Boolean(id);
		if (resume) {
			assert.equal(data.context.runId, id.runId);
			assert.equal(data.context.projectId, id.projectId);
			assert.ok(data.context.sequence > id.sequence);
		}
		id = data.context;
		assert.equal(data.kind, "production"); assert.equal(id.projectId, projectId);
		const reads = mode === "lost-ack" ? readFirst : readProduct;
		const begin = [["timeline_save", "adopt", "invalid"], ["manuscript_adopt", "adopt"], ["analyze_manuscript", "analyze"], ...reads];
		const steps = !resume && firstAlreadyWritten ? [...begin, search, write, [...search, "waiting"]] : !resume ? [...begin, mode === "lost-ack" ? search : [...search, "waiting"], ...(mode === "lost-ack" ? [write] : [])] :
			(supplemented || adopting || restoring && updated) ? [search, write, ...finish] : mode === "lost-ack" ? [...readProduct, search, write, ...finish] : skipLast ? [["task_segment_update", "decision"], ...finish] :
			[["task_segment_update", "decision"], ...(mode === "revise" ? [search, write] : []), search, write, ...finish];
		assert.equal(data.initialStage, steps[0][1]);
		const token = randomUUID();
		const frames = steps.map(([name, stage, flag]) => {
			const args = !resume && name === "timeline_write_segment" ? { expectedRevision: "empty" } : {};
			const cmd = { type: "tool", name, stage, args, context: id, token, requestId: randomUUID(), callId: randomUUID() };
			commands.set(cmd.requestId, { ...cmd, invalid: flag === "invalid", waiting: flag === "waiting" });
			return cmd;
		});
		return route.fulfill({ contentType: "application/x-ndjson", body: [...frames,
			{ type: "done", reason: "complete", text: "", calls: frames.length }].map((f) => JSON.stringify(f) + "\n").join("") });
	});
	try {
		await Promise.race([failure.promise, (async () => {
			await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
			await page.getByRole("button", { name: "创建第一个项目" }).click();
			await page.waitForURL("**/editor/**"); projectId = new URL(page.url()).pathname.split("/").at(-1);
			if (constrained) await seedNarration(page, projectId);
			const field = page.getByLabel("给剪辑 Agent 发消息");
			if (adopting) { await field.fill("文案：" + newCopy); await field.press("Enter"); await page.getByText(/文案 V1 已保存/).waitFor(); }
			await field.fill(instruction);
			await page.getByRole("button", { name: "发送消息", exact: true }).click();
			if (mode === "lost-ack") {
				await page.getByRole("button", { name: "继续制作", exact: true }).waitFor();
				assert.equal(mid.run.track.writes.length, 1);
				await page.reload({ waitUntil: "domcontentloaded" });
				await page.getByRole("button", { name: /^(恢复项目任务|继续制作)$/ }).first().click();
			} else {
				const skip = page.getByRole("button", { name: constrained ? /跳过该段画面和字幕.*原场景.*秒.*取消本次固定10 秒/ : "跳过该段画面和字幕，后续段前移" });
				if (queue) {
					await page.getByText("工作台的 8 个执行位置均在使用，正在排队等待空位。").first().waitFor();
					assert.equal(calls.length,0);
				}
				await skip.waitFor();
				const gap = await state(page, projectId);
				assert.equal(gap.versions.length, 0); assert.equal(gap.run.track.writes.length, Number(firstAlreadyWritten));
				assert.equal(gap.run.selections[0].pictures.length, 1);
				const waitingSegment = findSegment(firstAlreadyWritten ? 1 : 0);
				assert.equal(gap.run.track.gap.targetId, waitingSegment + "-must");
				assert.equal(gap.run.track.gap.queryId, waitingSegment + "-q1");
				if (supplemented) {
					await field.fill("先等补片"); await field.press("Enter");
					await page.locator('[data-role="user"]').filter({hasText:"先等补片"}).waitFor();
					catalog.publishRevision = "with-new-footage";
					updated = true;
				}
				if (stale) {
					if (mode === "republish") catalog.publishRevision = "new-catalog";
					else catalog.productFacts.skuRevision++;
					updated = true;
				}
				if (constrained) {
					assert.equal(gap.run.track.gap.canSkip,false);
					assert.deepEqual(gap.run.track.gap.impact,{narration:skipLast ? {startSec:1.25,endSec:2.5} : {startSec:0,endSec:1.25},retainSubtitles:true,duration:{seconds:10,kind:"exact"}});
					await field.fill("先等补片"); await field.press("Enter");
					await page.locator('[data-role="user"]').filter({hasText:"先等补片"}).waitFor();
					await field.fill("跳过这段"); await field.press("Enter");
					await page.getByText("这段有关联配音、字幕或时长要求，需先处理其影响。").waitFor();
					await field.fill("取消硬时长并跳过该段"); await field.press("Enter");
					await page.getByText("请在待处理的文案段下逐项核对配音、字幕和时长", {exact:false}).waitFor();
					const stillWaiting = await state(page,projectId);
					assert.equal(stillWaiting.versions.length,0);
					assert.equal(stillWaiting.run.track.skips.length,0);
				}
				await page.reload({ waitUntil: "domcontentloaded" });
				if (adopting) { updated = true; await field.fill(adoptMessage); await field.press("Enter"); }
				else if (supplemented) await page.getByRole("button",{name:"已补素材，重新查片"}).click();
				else if (mode === "constrained-skip") {
					await field.fill("省略本段配音和字幕，取消时长要求，并跳过这段"); await field.press("Enter");
				} else if (interruptedAnswer) {
					await skip.waitFor();
					await page.evaluate((prefix) => {
						const acquire = navigator.locks.request.bind(navigator.locks);
						navigator.locks.request = (name,...args) => {
							if (!name.startsWith(prefix)) return acquire(name,...args);
							window.answerStoppedAt = name;
							return new Promise(() => {});
						};
					}, mode === "accepted-refresh" ? "ad-question-decision:" : "ad-chat-turn:");
					await skip.click();
					await page.waitForFunction(() => Boolean(window.answerStoppedAt));
					assert.equal((await state(page,projectId)).run.track.skips.length,0);
					await page.reload({waitUntil:"domcontentloaded"});
				} else if (skipped || mode === "republish") await skip.click();
				else {
					await page.getByLabel("该段替换文案").fill(replacement);
					await page.getByRole("button", { name: "改稿后重查" }).click();
				}
			}
			const card = page.getByRole("button", { name: "查看视频 V1" });
			await card.waitFor(); await page.reload({ waitUntil: "domcontentloaded" });
			await card.click(); await page.getByRole("dialog", { name: /视频 V1/ }).waitFor();
			generated = await state(page, projectId);
		})()]);
		const { run, versions: [v], scene } = generated;
		assert.equal(generated.versions.length, 1); assert.equal(v.number, 1);
		assert.equal(v.arrangement.copy.text, adopting ? newCopy : (mode === "revise" ? replacement : initial[0]) + initial[1]);
		const active = skipped ? [findSegment(skipLast ? 0 : 1)] : [findSegment(0), findSegment(1)];
		assert.deepEqual(run.track.writes.map((w) => w.segmentId), active);
		assert.equal(new Set(run.track.writes.map((w) => w.operationId)).size, active.length);
		assert.deepEqual(v.segmentElements.map((s) => s.segmentId), active);
		assert.equal(scene.tracks.main.adSemanticGeneration.operationId, v.operationId);
		const track = scene.tracks.main.elements;
		assert.equal(track.length, active.length);
		const subtitles = scene.tracks.overlay.find((t) => t.name === "广告字幕").elements;
		assert.equal(subtitles.length, active.length);
		assert.equal(v.arrangement.segments[0].timeline.startSec, 0);
		assert.deepEqual(v.arrangement.segments.map((s) => s.text), adopting ? [initial[0],newCopy.slice(initial[0].length)] : skipped ? [initial[skipLast ? 0 : 1]] : [mode === "revise" ? replacement : initial[0], initial[1]]);
		assert.equal(run.track.skips.length, Number(skipped));
		assert.equal(run.track.revisions?.length ?? 0, Number(mode === "revise"));
		if (constrained) {
			assert.equal(run.durationConstraint,undefined);
			assert.ok(run.track.skips[0].userMessageId);
			const original = generated.sourceScene.tracks.audio[0].elements[0];
			const kept = scene.tracks.audio[0].elements[0];
			assert.equal(original.duration,300000); assert.equal(original.trimStart,0);
			assert.equal(kept.startTime,0); assert.equal(kept.duration,150000); assert.equal(kept.trimStart,skipLast ? 0 : 150000);
			assert.equal(kept.trimEnd,skipLast ? 150000 : 0);
			assert.equal(kept.mediaId,original.mediaId);
			assert.deepEqual(v.snapshot.scene.tracks.audio,scene.tracks.audio);
			assert.equal(v.arrangement.segments[0].timeline.basis,"audio-aligned");
		}
		if (mode === "lost-ack") {
			assert.deepEqual(requests.map((i) => i.segment.id), active);
			const first = v.arrangement.segments[0].selection;
			assert.deepEqual(first.coverage.map((item) => item.pictureIds), [[first.pictures[0].id], [first.pictures[0].id]]);
			assert.equal(first.pictures[0].targetEvidence.length, 2);
			assert.equal(v.segmentElements[0].pictures.length, 1);
			assert.equal(v.segmentElements[0].pictures[0].elementId, mid.scene.tracks.main.elements[0].id);
		}
		if (adopting) {
			const change = run.track.manuscriptAdoptions[0];
			assert.equal(change.source.messageId,draftRef); assert.equal(change.source.revision,1); assert.ok(change.source.taskId);
			assert.deepEqual(change.retainedWrites,[mid.run.track.writes[0]]); assert.deepEqual(change.affected,[findSegment(1)]);
			assert.equal(v.segmentElements[0].pictures[0].elementId,mid.scene.tracks.main.elements[0].id);
			assert.deepEqual(requests.map(r => r.segment.text),[...initial,newCopy.slice(initial[0].length)]);
		}
		if (restoring) {
			updated = true;
			await page.keyboard.press("Escape");
			const field = page.getByLabel("给剪辑 Agent 发消息");
			await field.fill("刚才那段别跳了"); await field.press("Enter");
			await Promise.race([failure.promise, page.getByRole("button", {name:"查看视频 V2"}).waitFor()]);
			const restored = await state(page, projectId);
			assert.equal(restored.versions.length, 2);
			const latest = restored.versions.find(row => row.number === 2);
			assert.notEqual(latest.sceneId,v.sceneId);
			assert.deepEqual(restored.versions.find(row => row.number === 1), v);
			assert.deepEqual(latest.segmentElements.map(s => s.segmentId), [findSegment(0),findSegment(1)]);
			assert.equal(latest.segmentElements[1].pictures[0].elementId,v.segmentElements[0].pictures[0].elementId);
			assert.equal(latest.segmentElements[1].subtitles[0].elementId,v.segmentElements[0].subtitles[0].elementId);
			assert.equal(restored.run.track.skipRestorations[0].originalMessageId,run.track.skips[0].userMessageId);
			return {mode,projectId,taskId:id.taskId,versions:[v.number,latest.number],sourceScene:v.sceneId,restoredScene:latest.sceneId};
		}
		if (supplemented) assert.ok(!calls.some(c => c.name === "task_segment_update"));
		if (stale || supplemented) assert.deepEqual(requests.map((i) => i.segment.id), [findSegment(0), findSegment(1), findSegment(1)]);
		return { mode, projectId, taskId: id.taskId, version: v.number, sceneId: v.sceneId, revision: v.revision,
			firstWriteVersionCount: mid?.versions.length, writes: run.track.writes, skipped: run.track.skips, calls };
	} catch (error) {
		console.error(mode, calls, (await page.locator("body").innerText()).slice(-2700)); throw error;
	} finally { await page.context().close(); }
}
export { chromium, file, fingerprint, fixedSelection, origin, product, state };

if (import.meta.main) {
	const browser = await chromium.launch({ channel: "chrome", headless: true });
	try {
		const modes = process.argv.slice(2);
		for (const mode of modes.length ? modes : ["lost-ack", "skip", "revise", "republish", "product-change", "constrained-skip", "constrained-last", "new-footage"])
			console.log(JSON.stringify(await scenario(browser, mode)));
	} finally {
		await browser.close();
	}
}
