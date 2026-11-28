// Real chat, browser persistence and timeline executor. Only model, footage and the named interruption are fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, file, fixedSelection, origin, product, state } from "./v33-production-workbench.mjs";

const mode = process.argv[2] ?? "multi";
assert.ok(["multi", "replay", "constrained", "before-issue", "uncertain"].includes(mode));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
page.setDefaultTimeout(30_000);
const field = page.getByLabel("给剪辑 Agent 发消息");
const failure = Promise.withResolvers(),
	firstGap = Promise.withResolvers();
void failure.promise.catch(() => {});
const lines = [
	"轻松料理食材。",
	"厨房剪刀开合。",
	"握柄贴合手掌。",
	"剪刀处理鸡肉。",
	"剪刀打开包装。",
	"刀口清晰可见。",
	"洗净擦干刀刃。",
	"剪刀贴上冰箱。",
	"展示收纳效果。",
];
const gapNumber = (project) => (project === projectA ? 8 : 3);
const manuscript = lines.join("");
const batch = "用刚才那版文案，给项目甲、项目乙各做一条磁吸厨房剪刀视频。";
const catalog = {
	publishRevision: "fixture",
	productFacts: { skuId: "sku", skuRevision: 1 },
};
const commands = new Map(),
	applied = [];
let projectA,
	projectB,
	failNextDecision = mode === "uncertain";
const route = (glob, run) =>
	page.route(glob, async (request) => {
		try {
			await run(request);
		} catch (error) {
			failure.reject(error);
			await request.abort().catch(() => {});
		}
	});
const json = (r, value) => r.fulfill({ json: value });
await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
await page.addInitScript(() => {
	const original = Crypto.prototype.randomUUID;
	Crypto.prototype.randomUUID = function () {
		const forced = window.answerMessageId;
		if (!forced) return original.call(this);
		delete window.answerMessageId;
		return forced;
	};
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await route("**/api/ai-settings", (r) =>
	json(
		r,
		r.request().method() === "POST"
			? { token: "fixture" }
			: {
					provider: "codex",
					revision: "fixture",
					chatModel: "fixture",
					mediaModel: "fixture",
					deepseekSource: null,
				},
	),
);
await route("**/api/ad-runtime/query-rewrite", (r) => {
	const { query } = r.request().postDataJSON();
	return json(r, {
		original_query: query,
		rewritten_query: query,
		need_clarification: false,
		clarification_question: null,
	});
});
await route("**/api/ad-runtime/intent", (r) => {
	const { original_query: q } = r.request().postDataJSON();
	const tasks =
		q === batch
			? ["甲", "乙"].map((name, index) => ({
					query_task_id: "q" + index,
					intent: "script_generate",
					user_request: "项目" + name,
					rewritten_request:
						"在项目" +
						name +
						"用文案 V1 直接制作一条磁吸厨房剪刀广告视频" +
						(name === "乙" && mode === "constrained" ? "，保留全部字幕" : ""),
				}))
			: [
					{
						query_task_id: "q",
						intent: q.startsWith("给") ? "copy_generate" : "fallback",
						user_request: q,
						rewritten_request: q,
					},
				];
	return json(r, {
		status: "recognized",
		tasks,
		execution_order: tasks.map((t) => t.query_task_id),
		relations: [],
		response_constraints: [],
		clarification_question: null,
	});
});
await route("**/api/ad-library/**", (r) => {
	const name = new URL(r.request().url()).pathname.split("/").at(-1);
	if (name === "catalog") return json(r, { products: [product], clips: [] });
	if (name === "media") return r.fulfill({ path: file, contentType: "video/mp4" });
	const input = r.request().method() === "POST" ? r.request().postDataJSON() : {};
	if (name === "lookup_product")
		return json(r, {
			status: "resolved",
			taskId: input.taskId,
			targetSkuId: "sku",
		});
	if (name === "clip_search") {
		const projectId = new URL(r.request().url()).searchParams.get("projectId");
		return json(r, {
			...catalog,
			projectId,
			taskId: input.taskId,
			targetSkuId: "sku",
			queryStatus: "succeeded",
			outcome: "complete",
			unprocessedAssetIds: [],
		});
	}
	if (name === "inspect_semantic_picture") {
		const s = input.source;
		return json(r, {
			clip: {
				id: s.clipId,
				productId: product.id,
				skuId: "sku",
				sourceAssetId: s.assetId,
				sourceName: s.sourceName,
				sourceUrl: "/api/ad-library/media?ref=" + s.assetId,
				outputKind: "clip_index",
				previewUrl: "",
				label: s.sourceName,
				tags: [],
				sourceIn: s.sourceIn,
				sourceOut: s.sourceOut,
			},
		});
	}
	return json(r, name === "listProducts" ? [] : { assets: [] });
});
await route("**/api/ad-runtime/semantic", (r) => {
	if (r.request().method() === "GET") return json(r, { newTasksEnabled: true });
	const input = r.request().postDataJSON();
	if (input.action === "manuscript") {
		if (input.request.mode === "compose")
			return json(r, {
				copy: {
					text: manuscript,
					skuId: "sku",
					source: "compose",
					revision: 1,
					retain: [],
				},
				skills: [{ name: "ad-copy", version: "6" }],
			});
		assert.equal(input.request.copy.text, manuscript);
		return json(r, {
			copy: {
				...input.request.copy,
				revision: input.copyRevision,
				skuId: "sku",
			},
			skills: [],
		});
	}
	if (input.action === "analyze") {
		let end = 0;
		return json(r, {
			copy: input.copy,
			skills: [{ name: "storyboard", version: "19" }],
			segments: lines.map((text, i) => {
				const id = "segment-" + (i + 1),
					start = end;
				end += text.length;
				return {
					id,
					text,
					meaning: text,
					range: { start, end },
					criteriaRevision: input.criteriaRevision,
					targets: ["must", "flexible"].map((level) => ({
						id: id + "-" + level,
						description: text,
						level,
						tags: [],
					})),
				};
			}),
		});
	}
	assert.equal(input.action, "captions");
	return json(r, {
		skill: { version: "18" },
		captions: input.segments
			.filter((s) => input.captionSegmentIds.includes(s.id))
			.map((s) => ({ segmentId: s.id, ranges: [s.range] })),
	});
});
await route("**/api/ad-runtime/pi/segment", async (r) => {
	const { projectId, input } = r.request().postDataJSON();
	const missing = input.segment.id === "segment-" + gapNumber(projectId);
	if (projectId === projectB && missing) await firstGap.promise;
	return json(r, await fixedSelection(input, projectId, missing, catalog));
});
await route("**/api/ad-runtime/pi", async (r) => {
	if (r.request().method() === "GET") return json(r, { enabled: true, productionEnabled: true });
	const data = r.request().postDataJSON(),
		{ projectId } = data.context;
	if (r.request().method() === "PUT") {
		const cmd = commands.get(data.requestId);
		assert.ok(
			["completed", "waiting"].includes(data.status),
			JSON.stringify([cmd.name, data.status, data.value]),
		);
		applied.push({
			projectId,
			stage: cmd.stage,
			name: cmd.name,
			status: data.status,
		});
		if (projectId === projectA && data.status === "waiting") firstGap.resolve();
		return r.fulfill({ status: 204 });
	}
	const pair = [
		["select_semantic_segment", "search"],
		["timeline_write_segment", "write"],
	];
	const writtenPairs = (count) => Array.from({ length: count }, () => pair).flat();
	let steps;
	if (data.initialStage === "adopt") {
		steps = [
			["manuscript_adopt", "adopt"],
			["analyze_manuscript", "analyze"],
			...writtenPairs(gapNumber(projectId) - 1),
			["select_semantic_segment", "search"],
		];
	} else if (data.initialStage === "decision") {
		if (failNextDecision && projectId === projectA) {
			failNextDecision = false;
			return r.fulfill({
				status: 503,
				json: { error: "夹具中断：待答决定已登记，尚未执行制作工具。" },
			});
		}
		steps = [
			["task_segment_update", "decision"],
			...writtenPairs(lines.length - gapNumber(projectId)),
			["timeline_save", "save"],
			["timeline_get", "verify"],
		];
	} else if (data.initialStage === "search") steps = [["select_semantic_segment", "search"]];
	else throw new Error("未预期的制作阶段 " + data.initialStage);
	const token = randomUUID();
	const frames = steps.map(([name, stage]) => {
		const cmd = {
			type: "tool",
			name,
			stage,
			args: {},
			context: data.context,
			token,
			requestId: randomUUID(),
			callId: randomUUID(),
		};
		commands.set(cmd.requestId, cmd);
		return cmd;
	});
	return r.fulfill({
		contentType: "application/x-ndjson",
		body: [...frames, { type: "done", reason: "complete", text: "", calls: frames.length }]
			.map((x) => JSON.stringify(x) + "\n")
			.join(""),
	});
});
async function send(text, id) {
	console.log("工作台输入", text);
	await field.fill(text);
	if (id)
		await page.evaluate((value) => {
			window.answerMessageId = value;
		}, id);
	await field.press("Enter");
}
async function create(name) {
	const before = page.url();
	await send("新建「" + name + "」");
	await page.waitForURL((url) => url.href !== before && url.pathname.startsWith("/editor/"));
	await page.getByText("已创建项目「" + name + "」。").waitFor();
	return new URL(page.url()).pathname.split("/").at(-1);
}
async function chatFor(id) {
	return page.evaluate(async (chatId) => {
		const db = await new Promise((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-conversations");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		try {
			return await new Promise((resolve, reject) => {
				const read = db.transaction("chats").objectStore("chats").get(chatId);
				read.onsuccess = () => resolve(read.result);
				read.onerror = () => reject(read.error);
			});
		} finally {
			db.close();
		}
	}, id);
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let chatId;
async function readUntil(check, label, timeout = 30000) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const chat = await chatFor(chatId);
		if (check(chat)) return chat;
		await pause(70);
	}
	throw new Error("未观察到" + label);
}
function byMessage(chat, id) {
	return chat.questionLedger.decisions.filter((d) => d.messageId === id);
}
async function verify() {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	projectB = await create("项目乙");
	projectA = await create("项目甲");
	await send("给磁吸厨房剪刀白柄写一段口播稿");
	await page.locator('[data-role="assistant"]').filter({ hasText: "文案 V1" }).last().waitFor();
	await send(batch);
	await page
		.getByRole("button", { name: "跳过该段画面和字幕，后续段前移" })
		.first()
		.waitFor({ timeout: 60000 });
	chatId = (await state(page, projectA)).run.chatId;
	const initial = await readUntil(
		(c) => c.questionLedger.questions.filter((q) => q.gap).length === 2,
		"两个项目的待答",
	);
	const questions = initial.questionLedger.questions.filter((q) => q.gap);
	const [a, b] = [projectA, projectB].map((p) => questions.find((q) => q.projectId === p));
	assert.equal(a.status, "asked");
	assert.equal(b.status, "queued");
	assert.deepEqual([a.gap.segmentId, b.gap.segmentId], ["segment-8", "segment-3"]);
	const id = randomUUID(),
		correction = randomUUID();
	const outcome = { mode, chatId, projectA, projectB, sourceMessageId: id };
	if (mode === "multi" || mode === "constrained") {
		const deferId = randomUUID();
		await send("项目甲先放着，先问项目乙", deferId);
		await readUntil((c) => byMessage(c, deferId)[0]?.status === "applied", "暂缓");
		await page.reload({ waitUntil: "domcontentloaded" });
		await field.waitFor();
		const deferred = await chatFor(chatId);
		assert.deepEqual(
			[a, b].map((q) => deferred.questionLedger.questions.find((x) => x.id === q.id).status),
			["deferred", "asked"],
		);
		const text = "项目甲第8段和项目乙第3段都跳过";
		await send(text, id);
		const wanted = mode === "multi" ? 2 : 1;
		const done = await readUntil(
			(c) => byMessage(c, id).filter((d) => d.status === "applied").length === wanted,
			"多项答复回执",
		);
		const rewrite = done.messages.find((m) => m.id === id).questionRewrite;
		assert.equal(rewrite.originalQuery, text);
		assert.deepEqual(
			rewrite.items.map((i) => [
				i.sourceMessageId,
				i.questionId,
				i.projectId,
				i.taskId,
				i.criteriaRevision,
				i.segmentId,
				i.action,
			]),
			[a, b].map((q) => [id, q.id, q.projectId, q.taskId, q.gap.criteriaRevision, q.gap.segmentId, "skip"]),
		);
		assert.deepEqual(
			rewrite.items.map((i) => i.status),
			["accepted", mode === "multi" ? "accepted" : "needs_clarification"],
		);
		for (const q of [a, b]) {
			const target = await state(page, q.projectId);
			const count = q === b && mode === "constrained" ? 0 : 1;
			assert.equal(target.run.track.skips.length, count);
			assert.equal(target.versions.length, count);
		}
		if (mode === "constrained")
			assert.equal(done.questionLedger.questions.find((q) => q.id === b.id).status, "asked");
		outcome.items = rewrite.items.map((i) => ({
			projectId: i.projectId,
			taskId: i.taskId,
			segmentId: i.segmentId,
			queryId: i.queryId,
			status: i.status,
			rewrittenRequest: i.rewrittenRequest,
		}));
	} else if (mode === "replay") {
		await send("跳过", id);
		await readUntil((c) => byMessage(c, id)[0]?.status === "applied", "甲项目跳过回执");
		await page.reload({ waitUntil: "domcontentloaded" });
		await field.waitFor();
		await send("跳过", id);
		await page.waitForFunction(() => window.answerMessageId === undefined);
		await page.waitForFunction(() => document.querySelector('[aria-label="给剪辑 Agent 发消息"]').value === "");
		const replay = await chatFor(chatId);
		assert.equal(replay.messages.filter((m) => m.id === id).length, 1);
		assert.deepEqual(
			byMessage(replay, id).map((d) => d.questionId),
			[a.id],
		);
		assert.equal(replay.questionLedger.questions.find((q) => q.id === b.id).status, "asked");
		assert.equal((await state(page, projectB)).run.track.skips.length, 0);
		await send("跳过", correction);
		const done = await readUntil(
			(c) => byMessage(c, correction)[0]?.status === "applied",
			"同文新消息对乙项目回执",
		);
		assert.deepEqual(
			byMessage(done, correction).map((d) => d.questionId),
			[b.id],
		);
		for (const p of [projectA, projectB]) assert.equal((await state(page, p)).run.track.skips.length, 1);
		outcome.sameIdReceipt = byMessage(done, id)[0].operationId;
		outcome.freshIdReceipt = byMessage(done, correction)[0].operationId;
	} else {
		// Holding the same dispatch lock as a disconnected tab leaves the accepted decision durable before issue.
		const op = JSON.stringify([id, a.id]);
		if (mode === "before-issue")
			await page.evaluate(async (op) => {
				await new Promise((acquired) => {
					void navigator.locks.request("ad-question-decision:" + op, async () => {
						acquired();
						await new Promise((resolve) => {
							window.releaseQuestionLock = resolve;
						});
					});
				});
			}, op);
		await send("跳过", id);
		const expected = mode === "before-issue" ? "accepted" : "unknown";
		const before = await readUntil((c) => byMessage(c, id)[0]?.status === expected, "改口前的 " + expected);
		assert.equal((await state(page, projectA)).run.track.skips.length, 0);
		await send("项目甲第8段别跳了", correction);
		const done = await readUntil((c) => byMessage(c, correction)[0]?.status === "applied", "改口回执");
		if (mode === "before-issue") await page.evaluate(() => window.releaseQuestionLock());
		const prior = byMessage(done, id)[0],
			change = byMessage(done, correction)[0];
		assert.equal(change.previousOperationId, prior.operationId);
		const target = await state(page, projectA);
		assert.equal(target.run.track.skips.length, 0);
		assert.equal(target.versions.length, 0);
		if (mode === "before-issue") assert.equal(prior.status, "superseded");
		else {
			assert.equal(prior.status, "not-applied");
			assert.ok(
				target.run.track.skipRestorations.some(
					(r) => r.originalMessageId === id && r.userMessageId === correction,
				),
			);
		}
		await page.reload({ waitUntil: "domcontentloaded" });
		await field.waitFor();
		await send("跳过", id);
		await page.waitForFunction(() => window.answerMessageId === undefined);
		await page.waitForFunction(() => document.querySelector('[aria-label="给剪辑 Agent 发消息"]').value === "");
		const replay = await chatFor(chatId);
		assert.equal(byMessage(replay, id).length, 1);
		assert.equal(byMessage(replay, id)[0].status, prior.status);
		const afterReplay = await state(page, projectA);
		assert.equal(afterReplay.run.track.skips.length, 0);
		assert.equal(afterReplay.versions.length, 0);
		assert.equal((await state(page, projectB)).run.track.skips.length, 0);
		outcome.originalState = byMessage(before, id)[0].status;
		outcome.afterState = prior.status;
		outcome.change = change.status;
	}
	console.log(JSON.stringify(outcome));
}
try {
	await Promise.race([verify(), failure.promise]);
} catch (error) {
	console.error(
		"最后回执",
		applied.slice(-5),
		(
			await page
				.locator("body")
				.innerText()
				.catch(() => "")
		).slice(-1500),
	);
	if (chatId)
		console.error(
			"最后决定",
			(await chatFor(chatId)).questionLedger.decisions.map((d) => [d.type, d.status, d.receipt?.slice(0, 90)]),
		);
	throw error;
} finally {
	firstGap.resolve();
	await browser.close();
}
