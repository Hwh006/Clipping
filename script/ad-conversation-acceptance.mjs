// Creates isolated browser projects and drives the normal chat composer. Optional
// media source for positive lookups must come from a previously published clip.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const mediaOrigin = process.env.OPENCUT_CONVERSATION_SOURCE_ORIGIN ?? origin;
const toolkit =
	process.env.OPENCUT_AD_TOOLKIT ??
	fileURLToPath(new URL("../../OpenFilm-Ads", import.meta.url));
const { chromium } = createRequire(
	resolve(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
	viewport: { width: 1500, height: 960 },
});
context.setDefaultTimeout(45_000);
const page = await context.newPage();
page.on("pageerror", (e) => console.error("Browser error:", e.message));
page.on("console", (m) => {
	if (m.type() === "error")
		console.error("Browser console:", m.text().slice(0, 240));
});
const scenario = process.argv[2] ?? "scope";
const all = (database, store) =>
	page.evaluate(
		({ database, store }) =>
			new Promise((done, fail) => {
				const open = indexedDB.open(database);
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result,
						tx = db.transaction(store),
						req = tx.objectStore(store).getAll();
					tx.oncomplete = () => {
						db.close();
						done(req.result);
					};
					tx.onabort = () => fail(tx.error);
				};
			}),
		{ database, store },
	);
const drafts = () => all("opencut-ad-storyboards", "tasks");
const chats = () => all("opencut-ad-conversations", "chats");
const replies = page.locator(
	'[data-role="assistant"]:not([data-state="running"])',
);
async function send(value, choice) {
	const n = await replies.count();
	if (choice)
		await page
			.getByRole("button", { name: choice, exact: true })
			.last()
			.click();
	else {
		await page.getByLabel("给剪辑 Agent 发消息").fill(value);
		await page.getByRole("button", { name: "发送消息" }).click();
	}
	const reply = replies.nth(n);
	await reply.waitFor();
	const text = await reply.innerText();
	console.log(value || choice, "=>", text.slice(0, 200));
	return {
		text,
		runId: await reply.getAttribute("data-run-id"),
		project: await reply.getAttribute("data-project-id"),
		intent: await reply.getAttribute("data-intent"),
		state: await reply.getAttribute("data-state"),
	};
}
const board =
	"请起草验收剪刀的广告分镜，使用演示，主推好洗。\n0–2s 画面：剪辣椒；字幕：相同字幕\n2–4s 画面：冲洗；字幕：相同字幕";
const named = board.replace("验收剪刀", "验收剪刀黑柄款");
const scopeProject = async (id) => {
	await page.getByLabel("当前对话项目").selectOption(id);
	await page.waitForFunction(
		(id) => document.querySelector('[aria-label="当前对话项目"]').value === id,
		id,
	);
};
async function rename(name) {
	const bar = page.getByRole("banner", { name: "项目栏" });
	await bar.getByTitle("修改项目名称").click();
	const field = bar.getByRole("textbox", { name: "项目名称" });
	await field.fill(name);
	await field.press("Enter");
	await bar
		.getByRole("button", { name: "修改项目名称，当前为" + name })
		.waitFor();
	return new URL(page.url()).pathname.split("/").at(-1);
}
let trace = [],
	held,
	entered;
let sourceCatalog, pepper, blackClips;
const product = {
	id: "shears",
	name: "验收剪刀",
	status: "active",
	skus: [
		{ id: "black", name: "黑柄款" },
		{ id: "white", name: "白柄款" },
	],
	sellingPoints: "易清洁",
};
try {
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	if (scenario === "clips") {
		const base = await context.request.get(
			mediaOrigin +
				"/api/ad-library/catalog?projectId=conversation-verification",
		);
		sourceCatalog = await base.json();
		pepper = sourceCatalog.clips.find(
			(c) =>
				c.sourceName === "IMG_5781.MP4" &&
				c.tags.some((t) => t.includes("剪辣椒")),
		);
		assert.ok(pepper?.previewUrl);
		blackClips = sourceCatalog.clips.filter((c) =>
			c.tags
				.concat([c.label])
				.some((t) => /黑色手柄厨房剪刀|黑色柄剪刀/.test(t)),
		);
		assert.ok(blackClips.length);
		product.skus.push({ id: "red", name: "红柄款" });
	}
	await context.route("**/api/ad-library/**", async (route) => {
		const url = new URL(route.request().url()),
			end = url.pathname.split("/").at(-1),
			project = url.searchParams.get("projectId");
		const body = route.request().postDataJSON();
		if (scenario === "clips" && end === "media")
			return route.fulfill({
				response: await context.request.get(
					mediaOrigin + url.pathname + url.search,
				),
			});
		trace.push({ end, project, body });
		const known = {
			catalog: { products: [product], clips: [], coverage: [] },
			listProducts: [],
			listAssets: { assets: [] },
			getMediaProfile: {},
			find_clips: {
				queryStatus: "succeeded",
				matches: [],
				unprocessedAssetIds: [],
				coverage: { searchedAssetIds: [] },
			},
		};
		if (scenario === "clips") {
			const mapped = [
				...blackClips.map((c) => ({
					...c,
					productId: product.id,
					skuId: "black",
				})),
				{ ...pepper, productId: product.id, skuId: "red" },
			];
			known.catalog.clips = mapped;
			if (end === "find_clips") {
				const raw = await context.request.post(
					mediaOrigin + url.pathname + url.search,
					{ data: { ...body, targetSkuId: pepper.skuId } },
				);
				const found = await raw.json();
				assert.equal(found.queryStatus, "succeeded");
				const allowed = new Set(
					mapped.filter((c) => c.skuId === body.targetSkuId).map((c) => c.id),
				);
				known.find_clips = {
					...found,
					matches: found.matches.filter((m) => allowed.has(m.segmentId)),
				};
			}
		}
		if (
			held && end === "find_clips" && (body?.shotId || scenario === "turn-log")
		) {
			const gate = held;
			held = null;
			entered();
			await gate;
		}
		if (Object.hasOwn(known, end)) return route.fulfill({ json: known[end] });
		return route.continue();
	});
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.getByText("请开始对话", { exact: true }).waitFor();
	const A = await rename("松柏项目");
	const projectUrl = page.url();
	await page.getByLabel("对话引擎").selectOption("local");
	const bootstrap = await send("新建项目，项目名为海岸项目");
	const B = bootstrap.project;
	assert.notEqual(A, B);
	await scopeProject(A);
	console.log("Projects", A, B);
	const getDraft = async (id) =>
		(await drafts()).find((d) => d.projectId === id);
	if (scenario === "turn-log") {
		const logs = page.locator(".ad-chat-runtime");
		const summary = logs.locator("summary");
		const first = replies.last();
		const senders = page.locator(".ad-chat-message .ad-chat-sender");
		assert.deepEqual(await senders.allTextContents(), ["剪辑 Agent"]);
		await first.locator(".ad-chat-runtime summary").click();
		await first.getByText("创建剪辑项目 · 已完成", { exact: true }).waitFor();
		let release;
		held = new Promise((resume) => {
			release = resume;
		});
		const enteredSearch = new Promise((signal) => {
			entered = signal;
		});
		const lookup = send("黑柄款找剪辣椒素材");
		try {
			await Promise.race([
				enteredSearch,
				lookup.then(() => {
					throw new Error("剪辑 Agent 在素材查询开始前已回复。");
				}),
			]);
			await summary.filter({ hasText: "运行素材查询" }).waitFor();
			assert.equal(await logs.count(), 1);
			assert.equal(await first.locator(".ad-chat-runtime").count(), 0);
			await summary.click();
			assert.deepEqual(await logs.locator("li").allTextContents(), [
				"运行素材查询 · 执行中",
			]);
		} finally {
			release();
		}
		const result = await lookup;
		assert.equal(result.state, "done");
		assert.match(result.text, /查到 0 段/);
		await logs.getByText("运行素材查询 · 无匹配", { exact: true }).waitFor();
		assert.deepEqual(await logs.locator("li").allTextContents(), [
			"运行素材查询 · 无匹配",
		]);
		assert.deepEqual(await senders.allTextContents(), [
			"剪辑 Agent", "剪辑 Agent",
		]);
		await page.reload({ waitUntil: "domcontentloaded" });
		await summary.waitFor();
		assert.equal(await logs.count(), 1);
		await summary.click();
		assert.deepEqual(await logs.locator("li").allTextContents(), [
			"运行素材查询 · 无匹配",
		]);
		const draftStart = await send("帮我新建一个项目，项目名为河湾项目，然后起草一份验收剪刀黑柄款广告脚本");
		assert.match(draftStart.text, /使用演示，还是外观展示/);
		await summary.waitFor();
		const continuedDraft = await send("使用演示");
		assert.equal(continuedDraft.runId, draftStart.runId);
		assert.match(continuedDraft.text, /有现成的广告文案吗/);
		assert.equal(await logs.count(), 0);
	} else if (scenario === "clips") {
		const before = await drafts();
		const n = trace.length;
		assert.match((await send("黑柄款找剪辣椒素材")).text, /黑柄款 查到 0 段/);
		assert.match((await send("红柄款找剪辣椒素材")).text, /红柄款 查到 1 段/);
		await replies.last().locator("button.ad-chat-card").click();
		const video = page.locator("section.ad-chat-preview video");
		await video.evaluate((el) => el.play());
		await page.waitForFunction(
			() =>
				document.querySelector("section.ad-chat-preview video")?.currentTime >
				0.05,
		);
		assert.ok(
			await video.evaluate((v) => v.videoWidth > 0 && v.videoHeight > 0),
		);
		assert.deepEqual(await drafts(), before);
		assert.deepEqual(
			trace
				.slice(n)
				.filter((t) => t.end === "find_clips")
				.map((t) => t.body.targetSkuId),
			["black", "red"],
		);
		console.log(
			"ACTUAL PUBLISHED PREVIEW",
			JSON.stringify({
				clip: pepper.id,
				source: pepper.sourceName,
				start: pepper.sourceIn,
				end: pepper.sourceOut,
				preview: pepper.previewUrl,
				blackCount: blackClips.length,
			}),
		);
	} else if (scenario === "removed") {
		await send(named);
		const before = await getDraft(A);
		const question = await send("把字幕为「相同字幕」的镜头字幕改成修订");
		const id = before.shots[1].id;
		await page.evaluate(
			({ draftId, id }) =>
				new Promise((resolve, reject) => {
					const request = indexedDB.open("opencut-ad-storyboards");
					request.onsuccess = () => {
						const db = request.result,
							tx = db.transaction("tasks", "readwrite"),
							store = tx.objectStore("tasks"),
							read = store.get(draftId);
						read.onsuccess = () => {
							const task = read.result;
							task.shots = task.shots.filter((s) => s.id !== id);
							task.revision++;
							store.put(task);
						};
						tx.oncomplete = () => {
							db.close();
							resolve();
						};
						tx.onabort = () => reject(tx.error);
					};
				}),
			{ draftId: before.id, id },
		);
		const shorter = await getDraft(A),
			count = trace.length;
		const result = await send(null, "第 2 镜");
		assert.equal(result.runId, question.runId);
		assert.match(result.text, /原目标镜头已移除/);
		assert.deepEqual(await getDraft(A), shorter);
		assert.ok(!trace.slice(count).some((x) => x.end === "find_clips"));
	} else if (scenario === "ambiguity") {
		await send("新建项目，项目名为海岸项目");
		const duplicate = await page.getByLabel("当前对话项目").inputValue();
		assert.notEqual(duplicate, B);
		await send(named);
		await scopeProject(A);
		const waiting = await send("海岸项目的第二镜字幕改成海岸颜色");
		const candidates = (await chats())
			.flatMap((c) => c.messages)
			.find(
				(m) => m.runId === waiting.runId && m.waitingSlot?.field === "project",
			).waitingSlot.choices;
		assert.deepEqual(
			new Set(candidates.map((c) => c.id)),
			new Set([B, duplicate]),
		);
		const picked = await send(
			null,
			candidates.find((c) => c.id === duplicate).label,
		);
		assert.equal(picked.runId, waiting.runId);
		assert.equal((await getDraft(duplicate)).shots[1].subtitle, "海岸颜色");
		await scopeProject(A);
		product.skus = [
			{ id: "black-short", name: "黑柄标准款" },
			{ id: "black-long", name: "黑柄加长款" },
			{ id: "white", name: "白柄款" },
		];
		const sku = await send(board.replace("验收剪刀", "验收剪刀黑柄"));
		const options = (await chats())
			.flatMap((c) => c.messages)
			.find((m) => m.runId === sku.runId && m.waitingSlot?.field === "sku")
			.waitingSlot.choices;
		assert.deepEqual(
			options.map((c) => c.id),
			["black-short", "black-long"],
		);
		const completed = await send(null, "黑柄标准款");
		assert.equal(completed.runId, sku.runId);
		assert.equal((await getDraft(A)).skuId, "black-short");
	} else if (scenario === "model-wait") {
		await page.getByLabel("对话引擎").selectOption("codex");
		const rounds = [];
		const missing = ["skuId", "", "theme", ""];
		await page.route("**/api/ad-runtime/turn", async (route) => {
			if (route.request().method() === "GET") return route.continue();
			const turn = route.request().postDataJSON(),
				index = rounds.length;
			rounds.push({ runId: turn.context.runId, message: turn.message });
			const field = missing[index];
			const plan = {
				action: "answer",
				text: field ? "请补充" + field : "已按补充信息核对。",
				query: "",
				shotNumber: 0,
				previewOnly: false,
			};
			const value = {
				kind: field ? "need_input" : "final",
				intent: "fallback",
				missing: field,
				calls: [],
				plan,
			};
			return route.fulfill({
				contentType: "application/x-ndjson",
				body:
					JSON.stringify({
						type: "decision",
						responseId: crypto.randomUUID(),
						value,
					}) + "\n",
			});
		});
		const pending = await send("请分析这个方案");
		let stored = (await chats()).find(
			(c) => c.bindings[A]?.pending?.runId === pending.runId,
		);
		assert.deepEqual(
			stored.bindings[A].pending.slot.choices.map((s) => s.id),
			["black", "white"],
		);
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByLabel("对话引擎").selectOption("codex");
		const complete = await send(null, "白柄款");
		assert.equal(complete.runId, pending.runId);
		assert.match(rounds[1].message, /请分析这个方案.*白柄款/s);
		const free = await send("请帮我评估创意方向");
		stored = (await chats()).find(
			(c) => c.bindings[A]?.pending?.runId === free.runId,
		);
		assert.equal(stored.bindings[A].pending.slot.field, "detail");
		const done = await send("轻松的居家氛围");
		assert.equal(done.runId, free.runId);
		assert.match(rounds[3].message, /请帮我评估创意方向.*轻松的居家氛围/s);
		assert.equal(rounds.length, 4);
		assert.deepEqual(await drafts(), []);
		console.log("Need-input", JSON.stringify(rounds));
	} else if (scenario === "model") {
		await page.getByLabel("对话引擎").selectOption("codex");
		let calls = 0;
		await page.route("**/api/ad-runtime/turn", (route) => {
			if (route.request().method() === "GET") return route.continue();
			calls++;
			return route.fulfill({
				contentType: "application/x-ndjson",
				body: "invalid-decision\n",
			});
		});
		const before = await drafts();
		const fixed = await send("帮我导出");
		assert.match(fixed.text, /点击编辑器顶部/);
		assert.equal(calls, 0);
		const ambiguous = await send("处理一下");
		assert.match(ambiguous.text, /请说明|请明确/);
		assert.ok(calls > 0);
		assert.deepEqual(await drafts(), before);
		console.log(
			"MODEL",
			JSON.stringify({
				input: "invalid-decision",
				calls,
				fixed: fixed.intent,
				ambiguous: ambiguous.intent,
			}),
		);
	} else if (scenario === "scope") {
		assert.match((await send("第二镜字幕改成新文案")).text, /尚未起草/);
		const inquiry = await send(board);
		assert.match(inquiry.text, /规格/);
		await scopeProject(B);
		const other = await send("用黑柄款");
		assert.notEqual(other.runId, inquiry.runId);
		assert.equal(await getDraft(A), undefined);
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByLabel("对话引擎").selectOption("local");
		await scopeProject(A);
		const completed = await send("用黑柄款");
		assert.equal(completed.runId, inquiry.runId);
		const baseA = await getDraft(A);
		assert.equal(baseA.skuId, "black");
		await scopeProject(B);
		const b = await send(named.replaceAll("相同字幕", "海岸字幕"));
		assert.equal(b.project, B);
		const baseB = await getDraft(B);
		assert.notEqual(baseA.id, baseB.id);
		const anExplicitB = await send("海岸项目的第二镜字幕改成海岸字幕");
		assert.equal(anExplicitB.project, B);
		const selfB = await getDraft(B);
		const a = await send("松柏项目的第二镜字幕改成好清洗");
		assert.equal(a.project, A);
		assert.equal((await getDraft(A)).shots[1].subtitle, "好清洗");
		assert.deepEqual(await getDraft(B), selfB);
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByLabel("对话引擎").selectOption("local");
		const chat = (await chats()).find(
			(c) => c.projectIds.includes(A) && c.projectIds.includes(B),
		);
		assert.equal(chat.bindings[A].draftId, baseA.id);
		assert.equal(chat.bindings[B].draftId, baseB.id);
		assert.ok(
			chat.messages.every((m) => m.projectId && m.projectName && m.runId),
		);
		const second = await send("第二镜重做，画面改成侧拍刀片");
		assert.equal(second.intent, "script_adjust");
		assert.match(second.text, /改稿已保存/);
		const why = await send("为什么第二镜没有素材");
		assert.equal(why.intent, "fallback");
		assert.ok(why.text.includes((await getDraft(A)).shots[1].gap));

		assert.match((await send("第九镜字幕改成测试")).text, /没有第 9 镜/);
		const cross = await send(
			"@当前分镜脚本「" + baseB.id + "」第二镜字幕改成外部",
		);
		assert.match(cross.text, /归属不符/);
		const invalidScene = await send("@场景「" + B + "」第二镜字幕改成外部");
		assert.match(invalidScene.text, /归属不符/);
		const prior = await getDraft(A);
		const redraw = await send("继续这条广告，按刚才卖点重起草");
		const after = await getDraft(A);
		assert.equal(redraw.intent, "script_generate");
		assert.equal(after.id, prior.id);
		assert.equal(after.revision, prior.revision + 1);
		const dup = await send("把字幕为「相同字幕」的镜头字幕改成选择后编辑");
		assert.match(dup.text, /多个镜头/);
		const picked = await send(null, "第 2 镜");
		assert.equal(picked.runId, dup.runId);
		assert.equal((await getDraft(A)).shots[1].subtitle, "选择后编辑");
		const temporary = await send("这次临时用白柄款");
		assert.match(temporary.text, /哪个镜头/);
		const used = await send(null, "第 2 镜");
		assert.equal(used.runId, temporary.runId);
		const adapted = await getDraft(A);
		assert.deepEqual(
			adapted.shots.map((s) => s.skuId),
			["black", "white"],
		);
		assert.equal(adapted.skuId, "black");
		console.log(
			"BINDINGS",
			JSON.stringify({
				conversation: chat.id,
				projectA: A,
				projectB: B,
				draftA: baseA.id,
				draftB: baseB.id,
				run: inquiry.runId,
			}),
		);
	} else if (scenario === "project-tabs") {
		const bar = page.getByRole("banner", { name: "项目栏" });
		const request = await send("帮我新建一个项目，然后制作一条关于剪刀锋利展示的15秒视频");
		assert.match(request.text, /项目名称/);
		const followup = await send("新项目2");
		assert.equal(followup.runId, request.runId);
		assert.notEqual(followup.project, request.project);
		assert.ok(/规格|商品|文案|侧重|卖点|脚本/.test(followup.text), followup.text);
		assert.equal(page.url(), projectUrl);
		const tab = bar.getByRole("button", { name: "打开项目，新项目2", exact: true });
		assert.equal(await tab.count(), 1);
		await page.reload();
		await tab.click();
		await bar.getByRole("button", { name: "修改项目名称，当前为新项目2" }).waitFor();
		assert.ok(page.url().endsWith("/" + followup.project));
		await page.getByText("帮我新建一个项目，然后制作一条关于剪刀锋利展示的15秒视频", { exact: true }).waitFor();
		await bar.getByRole("button", { name: "打开项目，松柏项目", exact: true }).click();
		await bar.getByRole("button", { name: "修改项目名称，当前为松柏项目" }).waitFor();
		assert.equal(await getDraft(A), undefined);
	} else if (scenario === "create") {
		const first = await send(named);
		assert.ok(first.runId);
		const before = await getDraft(A);
		const q = await send(named.replace("请起草", "另做一条广告，请起草"));
		assert.match(q.text, /项目名称/);
		const result = await send("秋季广告");
		assert.notEqual(result.project, A);
		assert.equal(q.runId, result.runId);
		assert.deepEqual(await getDraft(A), before);
		assert.ok(await getDraft(result.project));
		const qty = await page.getByLabel("当前对话项目").locator("option").count();
		const second = await send(named.replace("请起草", "另做一条广告，请起草"));
		assert.match(second.text, /项目名称/);
		await page.evaluate(() => {
			const put = IDBObjectStore.prototype.put;
			IDBObjectStore.prototype.put = function (value, ...args) {
				if (
					this.name === "projects" &&
					value.metadata?.name === "保存失败测试"
				) {
					throw new Error("本轮注入项目存储失败");
				}
				return put.call(this, value, ...args);
			};
		});
		const previous = await drafts(),
			n = trace.length;
		const failed = await send("保存失败测试");
		assert.equal(failed.state, "error");
		assert.equal(failed.project, result.project);
		assert.deepEqual(await drafts(), previous);
		assert.ok(!trace.slice(n).some((x) => x.end === "find_clips"));
		assert.equal(
			await page.getByLabel("当前对话项目").locator("option").count(),
			qty,
		);
		const ledger = await all("opencut-ad-runtime", "operations");
		const created = ledger.filter(
			(row) =>
				row.receipt.name === "project_create" &&
				row.receipt.runId === result.runId,
		);
		assert.equal(created.length, 1);
		assert.equal(created[0].receipt.status, "completed");
		assert.equal(created[0].receipt.value.id, result.project);
		const failedCreate = ledger.find(
			(row) =>
				row.receipt.name === "project_create" &&
				row.receipt.runId === failed.runId,
		);
		assert.equal(failedCreate.receipt.status, "failed");
		assert.equal(failedCreate.receipt.businessResult, "error");
		const bar = page.getByRole("banner", { name: "项目栏" });
		assert.equal(await bar.getByRole("button", { name: "打开项目，保存失败测试" }).count(), 0);
		console.log("CREATED", result.project, "FAILURE", failed.text);
	} else if (scenario === "waiting") {
		const q = await send(board);
		assert.match(q.text, /规格/);
		const newTask = await send(named);
		assert.notEqual(newTask.runId, q.runId);
		assert.ok(await getDraft(A));
		const before = await getDraft(A);
		const unrelated = await send("用白柄款");
		assert.notEqual(unrelated.runId, q.runId);
		assert.deepEqual(await getDraft(A), before);
		await page.getByRole("button", { name: "继续这项任务" }).click();
		const resumed = await send("用白柄款");
		assert.equal(resumed.runId, q.runId);
		assert.equal((await getDraft(A)).skuId, "white");
		const now = await getDraft(A);
		const need = await send(
			"起草验收剪刀黑柄款广告，主推卖点是易清洁，文案：冲洗干净",
		);
		assert.match(need.text, /侧重/);
		const focus = await send("使用演示");
		assert.equal(focus.runId, need.runId);
		assert.ok((await getDraft(A)).revision > now.revision);
	} else if (scenario === "late") {
		await send(named);
		const before = await getDraft(A);
		let release;
		held = new Promise((r) => (release = r));
		const started = new Promise((r) => (entered = r));
		const incoming = send("第二镜画面改成侧拍刀片");
		await started;
		await scopeProject(B);
		release();
		const result = await incoming;
		assert.equal(result.project, A);
		assert.equal(await getDraft(B), undefined);
		assert.equal(await page.getByLabel("当前对话项目").inputValue(), B);
		const after = await getDraft(A);
		assert.equal(after.revision, before.revision + 1);
		assert.ok(after.shots[1].search?.queryId);
		await scopeProject(A);
		held = new Promise((r) => (release = r));
		const again = new Promise((r) => (entered = r));
		const stale = send("第二镜画面改成斜拍");
		await again;
		await page.evaluate(
			(id) =>
				new Promise((done, fail) => {
					const r = indexedDB.open("opencut-ad-storyboards");
					r.onsuccess = () => {
						const db = r.result,
							tx = db.transaction("tasks", "readwrite"),
							store = tx.objectStore("tasks"),
							read = store.get(id);
						read.onsuccess = () => {
							const t = read.result;
							t.revision++;
							t.shots[1].visual = "并发后更新的条件";
							store.put(t);
						};
						tx.oncomplete = () => {
							db.close();
							done();
						};
						tx.onabort = () => fail(tx.error);
					};
				}),
			after.id,
		);
		release();
		const conflict = await stale;
		assert.match(conflict.text, /更新|冲突/);
		const final = await getDraft(A);
		assert.equal(final.shots[1].visual, "并发后更新的条件");
		console.log(
			"LATE",
			JSON.stringify({
				project: A,
				run: result.runId,
				shot: after.shots[1].id,
				query: after.shots[1].search,
			}),
		);
	} else throw new Error("Unknown scenario " + scenario);
	console.log("PASS conversation", scenario);
} catch (e) {
	console.error(
		"PAGE",
		(
			await page
				.locator("body")
				.innerText({ timeout: 1000 })
				.catch(() => "")
		).slice(0, 1800),
	);
	throw e;
} finally {
	await browser.close();
}
