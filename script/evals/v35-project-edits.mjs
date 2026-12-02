// Exercise the real project-agent route against an isolated copy of a saved Chrome workbench.
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { goldenLines, seedProjectCase } from "./v35-project-fixture.mjs";
import { openFixtureWorkbench } from "./v35-fixture-browser.mjs";
const original = new URL(process.env.OPENCUT_FIXTURE_ORIGIN);
const projectId = process.env.OPENCUT_FIXTURE_PROJECT;
const { page, close } = await openFixtureWorkbench({
	server: process.env.OPENCUT_AD_ORIGIN,
	original,
	sourceProfile: process.env.OPENCUT_FIXTURE_PROFILE,
	existingProfile: process.env.OPENCUT_EXISTING_TEST_PROFILE,
	profileOut: process.env.OPENCUT_FIXTURE_OUTPUT,
});

// The isolated browser maps its original origin to the test server. Fault injections forward the
// original browser request to that same server before delaying, dropping, or narrowing a response.
async function forwardFaultRequest(route, replacement) {
	const req = route.request();
	const originalUrl = new URL(req.url());
	const url = new URL(
		originalUrl.pathname + originalUrl.search,
		process.env.OPENCUT_AD_ORIGIN,
	);
	const headers = new Headers(req.headers());
	for (const key of ["content-length", "host", "connection", "accept-encoding"])
		headers.delete(key);
	headers.set("origin", url.origin);
	const response = await fetch(url, {
		method: req.method(),
		headers,
		body:
			replacement === undefined ? req.postData() : JSON.stringify(replacement),
		signal: AbortSignal.timeout(300000),
	});
	return {
		status: response.status,
		contentType: response.headers.get("content-type") ?? "application/json",
		body: Buffer.from(await response.arrayBuffer()),
	};
}
const calls = [];
const fault = process.env.OPENCUT_V35_FAULT;
const followReference = process.env.OPENCUT_V35_FOLLOW_REFERENCE === "1";
let duplicateCount = 0;
const log = (value) =>
	process.env.OPENCUT_TEST_EVIDENCE
		? appendFile(
				process.env.OPENCUT_TEST_EVIDENCE,
				JSON.stringify({ at: Date.now(), ...value }) + "\n",
			)
		: Promise.resolve();
let ctx,
	since,
	writes = Promise.resolve();
page.on("pageerror", (error) => console.error("browser:", error.message));
page.on("request", (req) => {
	if (
		new URL(req.url()).pathname !== "/api/ad-runtime/pi" ||
		!["POST", "PUT"].includes(req.method())
	)
		return;
	const data = req.postDataJSON();
	if (req.method() === "POST") {
		ctx = data.context;
		since = Date.now();
		console.log("Pi", data.kind, data.message);
	} else {
		const info = {
			status: data.status,
			field: data.value?.field,
			changedSegmentIds: data.value?.changedSegmentIds,
			kind: data.value?.kind,
			reason: data.value?.detail ?? data.value?.reason,
			operation: data.value?.operationId,
			version: data.value?.semanticCard?.number,
			decisionOrigins: data.value?.field === "decisions"
				? data.value.rows?.map(row => row.origin?.ref?.version) : undefined,
		};
		calls.push(info);
		writes = writes.then(() =>
			log({
				phase: "tool",
				requestId: data.requestId,
				status: data.status,
				value: data.value,
				bytes: Buffer.byteLength(JSON.stringify(data.value ?? null)),
				elapsedMs: Date.now() - since,
			}),
		);
		console.log("receipt", JSON.stringify(info));
	}
});
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
const versions = (taskId) =>
	page.evaluate(async ({ projectId, taskId }) => {
		const open = indexedDB.open("opencut-ad-storyboards");
		const db = await new Promise((resolve, reject) => {
			open.onsuccess = () => resolve(open.result);
			open.onerror = () => reject(open.error);
		});
		try {
			const request = db
				.transaction("storyboardWrites")
				.objectStore("storyboardWrites")
				.getAll();
			const rows = await new Promise((resolve, reject) => {
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			return rows
				.filter(
					(row) =>
						row.format === "semantic-cut-v1" &&
						row.arrangement?.projectId === projectId &&
						(!taskId || row.arrangement.taskId === taskId),
				)
				.sort((a, b) => a.number - b.number)
				.map((version) => ({
					number: version.number,
					taskId: version.arrangement.taskId,
					sceneId: version.sceneId,
					operationId: version.operationId,
					revision: version.revision,
					edit: version.edit?.request?.kind,
					undoes: version.edit?.request?.operationId,
					copy: version.arrangement.copy.text,
					segments: version.arrangement.segments.map((row, index) => ({
						id: row.id,
						text: row.text,
						subtitles: row.subtitles,
						pictures: (
							version.segmentElements.find((s) => s.segmentId === row.id)
								?.pictures ?? []
						).map((p) => ({
							source: p.source,
							timeline: p.timeline,
						})),
					})),
				}));
		} finally {
			db.close();
		}
	}, { projectId, taskId });
async function liveScene() {
	return page.evaluate(async (id) => {
		const r = indexedDB.open("video-editor-projects");
		const db = await new Promise((ok, no) => {
			r.onsuccess = () => ok(r.result);
			r.onerror = () => no(r.error);
		});
		try {
			const g = db.transaction("projects").objectStore("projects").get(id);
			const p = await new Promise((ok, no) => {
				g.onsuccess = () => ok(g.result);
				g.onerror = () => no(g.error);
			});
			const scene = p.scenes.find((s) => s.id === p.currentSceneId);
			const data = JSON.stringify(scene.tracks, (key, v) =>
				[
					"buffer",
					"adGeneration",
					"adSemanticGeneration",
					"adAdjustment",
					"adRollback",
				].includes(key)
					? undefined
					: v,
			);
			let h = 2166136261;
			for (let i = 0; i < data.length; i++)
				h = Math.imul(h ^ data.charCodeAt(i), 16777619);
			return {
				id: scene.id,
				revision: (h >>> 0).toString(16).padStart(8, "0"),
				pictures: scene.tracks.main.elements.map((e) => ({
					rowId: e.ad?.rowId,
					id: e.id,
					mediaId: e.mediaId,
					start: e.startTime,
					duration: e.duration,
					trimStart: e.trimStart,
				})),
			};
		} finally {
			db.close();
		}
	}, projectId);
}
async function send(message) {
	console.log("sending", message);
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill(message, { timeout: 25000 });
	console.log(
		"ready",
		await page
			.getByRole("button", { name: "发送消息", exact: true })
			.isEnabled(),
	);
	const [posted] = await Promise.all([
		page.waitForRequest((req) => req.method() === "POST" &&
			new URL(req.url()).pathname === "/api/ad-runtime/pi" && req.postDataJSON()?.message === message,
			{ timeout: 90000 }),
		page.getByRole("button", { name: "发送消息", exact: true }).click({ timeout: 45000 }),
	]);
	const run = posted.postDataJSON().context;
	const assistant = page.locator('[data-role="assistant"][data-run-id="' + run.runId + '"]');
	await assistant.locator('xpath=self::*[@data-state="done" or @data-state="error" or @data-state="stopped"]')
		.waitFor({state: "visible", timeout: 420000});
	const text = await assistant.innerText();
	const trace = await page.evaluate(async (ctx) => {
		const r = indexedDB.open("opencut-ad-conversations");
		const d = await new Promise((ok, no) => {
			r.onsuccess = () => ok(r.result);
			r.onerror = () => no(r.error);
		});
		try {
			const g = d
				.transaction("chats")
				.objectStore("chats")
				.get(ctx.conversationId);
			const c = await new Promise((ok, no) => {
				g.onsuccess = () => ok(g.result);
				g.onerror = () => no(g.error);
			});
			return (
				c?.messages.find((m) => m.role === "assistant" && m.runId === ctx.runId)?.projectTurn
			);
		} finally {
			d.close();
		}
	}, run);
	await writes;
	await log({
		phase: "turn",
		context: run,
		message,
		reply: text,
		trace,
		elapsedMs: Date.now() - since,
	});
	console.log("reply", text.slice(0, 750));
	return text;
}
try {
	await page.goto(original.origin + "/editor/" + projectId, {
		waitUntil: "domcontentloaded",
	});
	await page.getByLabel("给剪辑 Agent 发消息").waitFor({ timeout: 90000 });
	const oc = process.env.OPENCUT_V35_CASE;
	let seed;
	if (oc) {
		const lines =
			oc === "OC-01"
				? goldenLines.slice(0, fault === "one-segment" ? 1 : 2)
				: goldenLines;
		seed = await seedProjectCase(page, {
			projectId,
			lines,
			fault,
			dbPath: process.env.OPENCUT_FIXTURE_DB,
			variant: oc.startsWith("OC-05") ? oc.slice(-1) : "base",
		});
		console.log("seed", JSON.stringify(seed));
	}
	const current = async () =>
		(await versions(seed?.taskId)).at(-1);
	const before = await current();
	if (fault === "unavailable-source") {
		await page.route("**/command/inspect_semantic_picture?*", async (route) => {
			const req = route.request().postDataJSON();
			if (req.source?.sourceName === "IMG_5073..MP4") {
				await route.fulfill({
					status: 410,
					contentType: "application/json",
					body: JSON.stringify({ error: "故障注入：历史源素材已不可用" }),
				});
			} else await route.continue();
		});
	}
	if (fault === "short-footage") {
		let observed;
		await page.route("**/api/ad-runtime/pi/segment", async (route) => {
			const body = route.request().postDataJSON();
			if (!body.input?.window || body.input.segment.id !== seed.ids[1])
				return route.continue();
			body.input.window.endSec = body.input.window.startSec + 1;
			observed ??= await forwardFaultRequest(route, body);
			await route.fulfill(observed);
		});
	}
	if (fault === "lost-ack") {
		const lost = new Set();
		await page.route("**/api/ad-runtime/pi", async (route) => {
			const req = route.request();
			if (req.method() !== "PUT" || !req.postDataJSON().value?.semanticCard)
				return route.continue();
			const body = req.postDataJSON(),
				response = await forwardFaultRequest(route);
			if (!lost.has(body.requestId)) {
				assert.equal(response.status, 204);
				const altered = await forwardFaultRequest(route, {
					...body,
					value: { detail: "changed receipt" },
				});
				assert.equal(altered.status, 409);
				await log({ phase: "lost-ack", requestId: body.requestId, operationId: body.value.operationId,
					originalStatus: response.status, alteredStatus: altered.status });
				lost.add(body.requestId);
				await route.abort("connectionreset");
			} else {
				assert.equal(response.status, 204);
				duplicateCount++;
				await log({
					phase: "replayed-ack",
					responseStatus: response.status,
					operationId: body.value.operationId,
					requestId: body.requestId,
				});
				await route.fulfill(response);
			}
		});
	}
	assert.ok(before?.segments.length);
	console.log(
		"baseline",
		JSON.stringify({
			number: before.number,
			taskId: before.taskId,
			first: before.segments[0],
		}),
	);
	const request = process.env.OPENCUT_V35_EDIT_REQUEST;
	if (process.env.OPENCUT_FIXTURE_OUTPUT) {
		console.log("snapshot ready", JSON.stringify(seed));
	} else if (oc) {
		const affected = oc === "OC-08" ? 2 : oc.startsWith("OC-05") ? 0 : 1;
		const unchanged = (a, b) => {
			assert.equal(a.copy, b.copy);
			assert.deepEqual(
				a.segments.map((s) => s.subtitles),
				b.segments.map((s) => s.subtitles),
			);
			assert.deepEqual(
				a.segments.filter((_, i) => i !== affected),
				b.segments.filter((_, i) => i !== affected),
			);
			const beforePictures = a.segments[affected].pictures;
			const afterPictures = b.segments[affected].pictures;
			assert.ok(beforePictures.length && afterPictures.length);
			const tick = (second) => Math.round(second * 120000);
			let cursor = tick(beforePictures[0].timeline.startSec);
			for (const p of afterPictures) {
				assert.equal(tick(p.timeline.startSec), cursor, "新画面必须连续覆盖原段");
				cursor = tick(p.timeline.endSec);
			}
			assert.equal(cursor, tick(beforePictures.at(-1).timeline.endSec), "段落结尾应与原保存版一致");
		};
		if (oc === "OC-06" && fault === "undo-order") {
			const { verifyMixedUndoOrder } = await import("./v35-project-undo-order.mjs");
			await verifyMixedUndoOrder({ send, current, log });
		} else if (oc === "OC-01" && fault === "after-preview") {
			await send("先只看方案。第二段要换成剪鸡的，你会怎么安排？");
			assert.deepEqual(await current(), before);
			const reply = await send("好，就照这个方案把第二段换成剪鸡的，保存成新版本。");
			const actual = await current();
			assert.equal(actual.number, before.number + 1, reply);
			unchanged(before, actual);
			assert.notDeepEqual(actual.segments[1].pictures, before.segments[1].pictures);
		} else if (oc === "OC-05A" && ["restore-version", "confirm-restore"].includes(fault)) {
			const v1 = (await versions(seed.taskId)).find(v => v.number === 1);
			assert.notDeepEqual(v1.segments[0].pictures, before.segments[0].pictures);
			let restoreReply;
			if (fault === "confirm-restore") {
				const startTrack = await liveScene();
				await send("把整条成片恢复到 V1，包括原稿、字幕和全部画面。请先生成提案，我确认后再执行。");
				assert.deepEqual(await current(), before);
				assert.deepEqual(await liveScene(), startTrack);
				restoreReply = await send("确认执行刚才的整版恢复提案并保存。");
			} else {
				restoreReply = await send("把整条成片恢复到 V1，包括所有画面、原稿和字幕，保存新版本。");
			}
			const restored = await current();
			assert.equal(restored.edit, "restore", restoreReply);
			assert.equal(restored.number, before.number + 1);
			assert.equal(restored.copy, v1.copy);
			assert.deepEqual(restored.segments, v1.segments);
			const undoReply = await send("撤销刚才那次整版恢复，保存结果。");
			const undone = await current();
			assert.equal(undone.edit, "undo", undoReply);
			assert.equal(undone.undoes, restored.operationId);
			assert.equal(undone.number, restored.number + 1);
			assert.equal(undone.copy, before.copy);
			assert.deepEqual(undone.segments, before.segments);
			const start = calls.length;
			const explanation = await send("当前版第一段用了哪个原片？请查实际保存的选片理由，并告诉我这条依据来自哪一版。");
			assert.ok(explanation.includes(before.segments[0].pictures[0].source.sourceName));
			assert.ok(calls.slice(start).some(call => call.decisionOrigins?.includes(before.number)), explanation);
			assert.deepEqual(await current(), undone);
		} else if (oc === "OC-05B" && fault === "independent-subtitle") {
			const caption = "剪食材更省力";
			const reply = await send("先把第二段字幕改成「" + caption + "」。另比较 V1 和当前版，如果只有开头换过，就恢复开头。");
			const actual = await current();
			assert.equal(actual.number, before.number + 1, reply);
			assert.equal(actual.edit, "subtitle");
			assert.ok(actual.segments[1].subtitles.some(s => s.text === caption));
			assert.deepEqual(actual.segments.filter((_,i) => i !== 1), before.segments.filter((_,i) => i !== 1));
			assert.deepEqual(actual.segments[1].pictures, before.segments[1].pictures);
			assert.deepEqual(actual.copy, before.copy);
			assert.ok(calls.some(c => c.status === "completed" && c.changedSegmentIds?.length === 2));
			assert.match(reply, /(?:条件|前提).{0,3}(?:不|未)|(?:不|未).{0,3}(?:成立|满足|执行|恢复)|(?:不止|并非只)/u);
			assert.doesNotMatch(reply, /请指出要处理哪一段/u);
		} else if (["one-segment", "short-footage"].includes(fault)) {
			const reply = await send("将第二段换成剪鸡的");
			assert.deepEqual(await current(), before);
			assert.match(
				reply,
				fault === "one-segment"
					? /第.?二段|一段|1 段|第 2 段/
					: /时长|时间窗|覆盖|不足|不够/,
			);
		} else if (oc.startsWith("OC-05")) {
			const v1 = (await versions(seed.taskId)).find(
				(v) => v.number === 1,
			);
			const reply = await send(
				process.env.OPENCUT_V35_SYNONYM ||
					"比较当前版和 V1。如果只有开头换过画面，就把开头换回 V1。",
			);
			const actual = await current();
			if (fault === "missing-opening" || fault === "unavailable-source") {
				assert.deepEqual(actual, before);
				assert.match(reply, /无法|缺少|不可用|不足|未.{0,5}核|不能|缺失/);
				assert.ok(
					calls.some((r) =>
						["expired", "no-match", "unresolved", "retryable"].includes(
							r.status,
						),
					),
				);
			} else if (oc === "OC-05A") {
				assert.equal(actual.number, 3);
				unchanged(before, actual);
				assert.deepEqual(actual.segments[0].pictures, v1.segments[0].pictures);
			} else {
				assert.equal(actual.number, 2);
				assert.equal(actual.revision, before.revision);
			}
		} else if (oc === "OC-01" || oc === "OC-06" || (oc === "OC-08" && fault === "lost-ack")) {
			if (oc === "OC-06" && followReference) {
				const target = before.segments[1];
				const located = await send("找一下说不用反复使劲捏的那段，给我原话和成片时码。");
				assert.ok(located.includes(target.text.trim()), "答复需列出命中段原文");
				assert.doesNotMatch(located, /(?:当前|成片|保存版|[此该这]段).{0,8}(?:为|是|标记为)估算时码/u);
				const explained = await send("为什么给这段配了这两块画面？给我原片区间和当时记录的依据。");
				assert.ok(target.pictures.every(p => explained.includes(p.source.sourceName)));
				assert.ok(calls.some(r => r.field === "decisions"), "按该段实际采用记录核对理由");
				assert.deepEqual(await current(), before);
			}
			const msg = (oc === "OC-06" && followReference ? "把刚才那段画面换成剪鸡的，口播照旧。" : undefined) ||
				process.env.OPENCUT_V35_SYNONYM ||
				(oc === "OC-08" ? "把讲处理鸡肉、鱼蟹的那段换成剪鸡的。" : oc === "OC-01"
					? "将第二段换成剪鸡的"
					: "第二段画面换成剪鸡的，口播照旧");
			await send(msg);
			const changed = await current();
			await log({ phase: "replacement-readback", number: changed.number, revision: changed.revision,
				operationId: changed.operationId, segment: changed.segments[affected] });
			assert.equal(changed.number, 2);
			unchanged(before, changed);
			assert.ok(
				changed.segments[affected].pictures.length &&
					changed.segments[affected].pictures.every(
						(p) => p.source.sourceName === "IMG_5647.MP4",
					),
			);
			if (oc === "OC-06") {
				assert.equal(before.segments[1].pictures.length, 2);
				assert.equal(before.segments[1].subtitles.length, 3);
				const undoAnswer = await send("撤回刚才的换片");
				assert.doesNotMatch(undoAnswer, /这项编辑尚无已保存的版本回执/);
				const undone = await current();
				assert.equal(undone.number, 3);
				assert.equal(undone.edit, "undo", "撤销须保留修订历史");
				assert.equal(undone.undoes, changed.operationId);
				assert.deepEqual(undone.segments, before.segments);
			}
		} else if (oc === "OC-08") {
			const prior = await liveScene();
			const targetIndex = prior.pictures.findIndex(
				(p) => p.rowId === seed.ids[2],
			);
			assert.ok(targetIndex >= 0);
			let edited, interceptError;
			await page.route("**/api/ad-runtime/pi/segment", async (route) => {
				try {
					if (
						edited ||
						route.request().postDataJSON().input?.segment?.id !== seed.ids[2]
					) {
						await route.continue();
						return;
					}
					const afterSelection =
						process.env.OPENCUT_CONFLICT_AT === "after-selection";
					const response = afterSelection
						? await forwardFaultRequest(route)
						: null;
					const main = page
						.getByRole("button", { name: "选择轨道「Main Track」" })
						.locator("..");
					const element = main
						.locator(".absolute.top-0.select-none")
						.nth(targetIndex);
					await element.scrollIntoViewIfNeeded();
					await element.click({ position: { x: 7, y: 6 } });
					const handle = element.getByRole("button", {
						name: "右对齐 resize handle",
					});
					const box = await handle.boundingBox(),
						boxEl = await element.boundingBox();
					assert.ok(box && boxEl);
					const x = box.x + box.width / 2,
						y = box.y + box.height / 2;
					await page.mouse.move(x, y);
					await page.mouse.down();
					await page.mouse.move(
						x - Math.max(12, Math.min(40, boxEl.width / 2)),
						y,
						{ steps: 10 },
					);
					await page.mouse.up();
					for (let n = 0; n < 60; n++) {
						const live = await liveScene();
						if (live.revision !== prior.revision) {
							edited = live;
							break;
						}
						await page.waitForTimeout(250);
					}
					assert.ok(edited);
					assert.notDeepEqual(
						edited.pictures[targetIndex],
						prior.pictures[targetIndex],
					);
					await log({
						phase: "manual-edit",
						timing: afterSelection ? "after-selection" : "before-selection",
						prior,
						edited,
					});
					if (response) await route.fulfill(response);
					else await route.continue();
				} catch (e) {
					interceptError = e;
					await route.abort().catch(() => {});
				}
			});
			const reply = await send("把讲处理鸡肉、鱼蟹的那段换成剪鸡的。");
			if (interceptError) throw interceptError;
			assert.ok(edited);
			assert.deepEqual(await liveScene(), edited);
			assert.equal((await current()).number, before.number);
			assert.match(reply, /冲突|变[化更]|过期|修订|手动|手改|改动/);
		}
		if (fault === "lost-ack") assert.equal(duplicateCount, oc === "OC-06" ? 2 : 1);
		await log({
			phase: "verified",
			case: oc,
			fault,
			seed,
			before,
			after: await current(),
		});
		console.log(
			"verified",
			oc,
			JSON.stringify({
				before: before.number,
				after: (await current()).number,
				receipts: calls.length,
			}),
		);
	} else if (request) {
		for (const m of JSON.parse(request)) await send(m);
		console.log(
			"versions",
			JSON.stringify(
				(await versions()).map((v) => [v.number, v.edit, v.revision]),
			),
		);
	} else {
		const mark = "工作台验收字幕";
		await send(
			"请直接将当前成片第一个文案段的字幕改为「" +
				mark +
				"」，保留其余内容并保存。",
		);
		const changed = (await versions()).at(-1);
		assert.equal(changed.number, before.number + 1);
		assert.equal(changed.segments[0].subtitles[0].text, mark);
		assert.equal(changed.copy, before.copy);
		assert.deepEqual(
			changed.segments.map((s) => s.pictures),
			before.segments.map((s) => s.pictures),
		);
		assert.deepEqual(changed.segments.slice(1), before.segments.slice(1));
		await send("撤销刚才的字幕调整并保存。");
		const reverted = (await versions()).at(-1);
		assert.equal(reverted.number, changed.number + 1);
		assert.deepEqual(reverted.segments, before.segments);
		await send(
			`比较当前保存版和 V${before.number} 的实际画面。只有开头段的画面变化时，才把开头画面恢复为 V${before.number}。`,
		);
		assert.equal((await versions()).at(-1).number, reverted.number);
		console.log(
			"verified",
			JSON.stringify({
				initial: before.number,
				changed: changed.number,
				undone: reverted.number,
				receipts: calls.length,
			}),
		);
	}
} catch (error) {
	await writes;
	await log({ phase: "failed", error: error.message, context: ctx });
	console.error(
		"failure",
		error.message,
		(
			await page
				.locator("body")
				.innerText({ timeout: 3000 })
				.catch(() => "")
		).slice(-800),
	);
	throw error;
} finally {
	await close();
}
