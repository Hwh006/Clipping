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
			kind: data.value?.kind,
			reason: data.value?.detail ?? data.value?.reason,
			operation: data.value?.operationId,
			version: data.value?.semanticCard?.number,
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
const versions = () =>
	page.evaluate(async (projectId) => {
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
						row.arrangement?.projectId === projectId,
				)
				.sort((a, b) => a.number - b.number)
				.map((version) => ({
					number: version.number,
					taskId: version.arrangement.taskId,
					sceneId: version.sceneId,
					operationId: version.operationId,
					revision: version.revision,
					edit: version.edit?.request?.kind,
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
	}, projectId);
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
	const assistants = page.locator('[data-role="assistant"]');
	const before = await assistants.count();
	await field.fill(message, { timeout: 25000 });
	console.log(
		"ready",
		await page
			.getByRole("button", { name: "发送消息", exact: true })
			.isEnabled(),
	);
	await page
		.getByRole("button", { name: "发送消息", exact: true })
		.click({ timeout: 45000 });
	await page.waitForFunction(
		(before) => {
			const nodes = document.querySelectorAll('[data-role="assistant"]');
			return (
				nodes.length > before &&
				["done", "error"].includes(
					nodes[nodes.length - 1].getAttribute("data-state"),
				)
			);
		},
		before,
		{ timeout: 420000, polling: 250 },
	);
	const text = await assistants.last().innerText();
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
				c?.messages.find((m) => m.id === ctx.runId)?.projectTurn ??
				c?.messages.filter((m) => m.projectTurn).at(-1)?.projectTurn
			);
		} finally {
			d.close();
		}
	}, ctx);
	await writes;
	await log({
		phase: "turn",
		context: ctx,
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
		(await versions()).filter((v) => !seed || v.taskId === seed.taskId).at(-1);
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
				lost.add(body.requestId);
				await route.abort("connectionreset");
			} else {
				assert.equal(response.status, 204);
				duplicateCount++;
				await log({
					phase: "replayed-ack",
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
		};
		if (["one-segment", "short-footage"].includes(fault)) {
			const reply = await send("将第二段换成剪鸡的");
			assert.deepEqual(await current(), before);
			assert.match(
				reply,
				fault === "one-segment"
					? /第.?二段|一段|1 段|第 2 段/
					: /时长|时间窗|覆盖|不足|不够/,
			);
		} else if (oc.startsWith("OC-05")) {
			const v1 = (await versions()).find(
				(v) => v.taskId === seed.taskId && v.number === 1,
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
		} else if (oc === "OC-01" || oc === "OC-06") {
			const msg =
				process.env.OPENCUT_V35_SYNONYM ||
				(oc === "OC-01"
					? "将第二段换成剪鸡的"
					: "第二段画面换成剪鸡的，口播照旧");
			await send(msg);
			const changed = await current();
			assert.equal(changed.number, 2);
			unchanged(before, changed);
			assert.ok(
				changed.segments[1].pictures.length &&
					changed.segments[1].pictures.every(
						(p) => p.source.sourceName === "IMG_5647.MP4",
					),
			);
			if (oc === "OC-06") {
				assert.equal(before.segments[1].pictures.length, 2);
				assert.equal(before.segments[1].subtitles.length, 3);
				await send("撤回刚才的换片");
				const undone = await current();
				assert.equal(undone.number, 3);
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
		if (fault === "lost-ack") assert.equal(duplicateCount, 2);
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
