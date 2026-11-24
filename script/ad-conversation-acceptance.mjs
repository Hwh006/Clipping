// Creates isolated browser projects and drives the normal chat composer. Optional
// media source for positive lookups must come from a previously published clip.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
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
		(id) => document.querySelector('[aria-label="当前对话项目"]')?.value === id,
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
const v31 = scenario.startsWith("v31-");
let gateShots = false, firstShot;
const heldShots = [];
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
		if (scenario === "v31-boundaries") known.catalog.products.push({
			id:"tongs", name:"验收夹子", status:"active", skus:[{id:"silver",name:"银色款"}]
		});
		if (scenario === "v31-dialog") known.catalog.clips = [{ id:"tag-source", productId:product.id, skuId:"black", label:"手柄",
			tags:["规格/黑色手柄","规格/白色手柄"], sourceName:"测试手柄.mp4", sourceIn:0, sourceOut:2 }];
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
		if (gateShots && end === "browseClips" && body.shotId) {
			firstShot ??= body.shotId;
			if (body.shotId !== firstShot) {
				heldShots.push(route);
				return;
			}
		}
		if (v31 && end === "browseClips")
			return route.fulfill({ json: { queryStatus: "succeeded", matches: [], unprocessedAssetIds: [], coverage: { searchedAssetIds: [] } } });
		if (v31 && scenario !== "v31-capacity") known.catalog.legacyIndexMatching = true;
		if (scenario === "v31-capacity" && end === "select_shot") {
			firstShot ??= body.shotId;
			const completed = firstShot === body.shotId;
			return route.fulfill({ json: {
				protocol:"v3.1", projectId:project, shotId:body.shotId, taskId:body.taskId, queryId:body.queryId,
				criteriaRevision:body.criteriaRevision, status:completed ? "missing" : "blocked",
				reason:completed ? "已检索原片，缺少明确的画面证据。" : "视觉模型本次容量已耗尽，所需结果帧尚待核实。",
				searchedAssetIds:[], pendingAssetIds:[], frames:[], selected:[], evidenceIds:[], trace:[],
				publishRevision:"fixture", ruleHash:"fixture", modelId:"fixture-model" } });
		}
		if (Object.hasOwn(known, end)) return route.fulfill({ json: known[end] });
		return route.continue();
	});
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.getByText("请开始对话", { exact: true }).waitFor();
	const A = await rename("松柏项目");
	const projectUrl = page.url();
	await page.getByLabel("AI 服务").selectOption("local");
	const bootstrap = await send("新建项目，项目名为海岸项目");
	const B = bootstrap.project;
	await page.waitForURL("**/editor/" + B);
	await page.getByLabel("AI 服务").waitFor();
	assert.notEqual(A, B);
	await scopeProject(A);
	console.log("Projects", A, B);
	const getDraft = async (id) =>
		(await drafts()).find((d) => d.projectId === id);
	if (scenario === "v31-capacity") {
		await scopeProject(B);
		await page.getByLabel("AI 服务").selectOption("local");
		const before = (await all("video-editor-projects","projects")).find((p) => p.metadata.id === B);
		const raw = "请起草验收剪刀黑柄款的广告分镜，主推易清洁。\n文案是：\n剪开整鸡\n冲洗干净\n挂回原位";
		const waiting = await send(raw);
		assert.match(waiting.text,/侧重|外观展示/);
		const writes = async () => (await all("opencut-ad-runtime","operations")).filter((op) => op.receipt.name.startsWith("timeline_")).length;
		const count = await writes();
		await page.reload({waitUntil:"domcontentloaded"});
		await page.getByLabel("AI 服务").selectOption("local");
		assert.equal(await writes(),count);
		assert.equal(await getDraft(B),undefined);
		const result = await send("使用演示");
		assert.match(result.text,/查片已返回 1 镜/);
		assert.match(result.text,/容量已耗尽/);
		const saved = await getDraft(B);
		assert.equal(Object.keys(saved.failures).length,2);
		const checkpoints = await all("opencut-ad-runtime","draftCheckpoints");
		const ck = checkpoints.find((c) => c.draftId === saved.id);
		assert.deepEqual(Object.keys(ck.completed),[firstShot]);
		const since = trace.length;
		await page.reload({ waitUntil:"domcontentloaded" });
		await page.getByRole("button",{ name:"查看分镜脚本",exact:true }).last().click();
		const board = page.getByRole("dialog",{name:/分镜脚本/});
		assert.equal(await board.getByRole("button",{name:"重试查询"}).count(),2);
		assert.equal(await board.getByText(/容量已耗尽/).count(),2);
		assert.equal(trace.slice(since).filter((r) => r.end === "select_shot").length,0);
		const project = (await all("video-editor-projects","projects")).find((p) => p.metadata.id === B);
		assert.deepEqual(project.scenes,before.scenes);
		console.log("V3.1 capacity", JSON.stringify({ first:firstShot, pending:Object.keys(saved.failures), resumedWrites:0, task:saved.id }));
	} else if (scenario === "v31-boundaries") {
		await page.getByLabel("AI 服务").selectOption("local");
		const raw = "请起草一条广告分镜，主推省力，使用演示。\n文案是：\n验收夹子也能帮忙\n省力就在手边";
		const wait = await send(raw);
		assert.match(wait.text, /核对名称|选择商品/);
		const first = (await chats()).flatMap((chat) => chat.messages).find((m) => m.runId === wait.runId && m.waitingSlot);
		assert.equal(first.waitingSlot.field,"product");
		assert.deepEqual(first.waitingSlot.choices.map((p) => p.id), ["shears","tongs"]);
		assert.ok(trace.some((r) => r.end === "catalog"));
		await send(null,"验收剪刀");
		await send(null,"黑柄款");
		const scoped = await getDraft(A);
		assert.equal(scoped.productId,"shears");
		assert.equal(scoped.focus,"使用演示");
		assert.equal(scoped.adoptedCopy.text,"验收夹子也能帮忙\n省力就在手边");
		await scopeProject(B);
		const bound = await send("请起草验收剪刀白柄款的广告分镜，主推易清洁，使用演示。\n要拍清手柄");
		assert.match(bound.text,/哪些行.*口播/);
		const pending = (await chats()).flatMap((c) => Object.values(c.productions ?? {})).find((p) => p.projectId === B && p.pending?.slot?.field === "copy");
		assert.equal(pending.pending.brief.skuId,"white");
		assert.equal(pending.pending.brief.focus,"使用演示");
		await send("全部采用");
		const result = await getDraft(B);
		assert.equal(result.skuId,"white");
		assert.equal(result.adoptedCopy.text,"要拍清手柄");
		console.log("V3.1 disambiguation", JSON.stringify({ candidateIds:first.waitingSlot.choices.map((p) => p.id), project:A,
			advertised:scoped.productId, comparisonCopy:scoped.adoptedCopy.text, retained:result.skuId, accepted:result.adoptedCopy.text }));
	} else if (scenario === "v31-dialog") {
		await scopeProject(B);
		await page.getByLabel("AI 服务").selectOption("local");
		await send("请起草验收剪刀黑柄款的广告分镜，主推易清洁，使用演示。\n文案是：\n黑色手柄剪开整鸡\n冲洗即可");
		await send("第一镜标签改为规格/黑色手柄");
		const original = await getDraft(B);
		assert.deepEqual(original.shots[0].tags,["规格/黑色手柄"]);
		const script = page.getByRole("dialog",{name:/分镜脚本/});
		await page.getByRole("button",{name:"查看分镜脚本",exact:true}).last().click();
		await script.getByRole("button",{name:"编辑",exact:true}).click();
		const since = trace.length;
		await page.getByLabel("第 1 镜字幕").fill("白色手柄剪开整鸡");
		await script.getByRole("button",{name:"保存",exact:true}).click();
		await script.getByText(/未生成新版本/).waitFor();
		await script.getByText(/异常标签 · 黑色手柄/).waitFor();
		await script.screenshot({ path:fileURLToPath(new URL("../docs/v3.1/evidence/T15-tag-conflict.png",import.meta.url)) });
		const blocked = await getDraft(B);
		assert.equal(blocked.shots[0].tagConflicts[0].tag,"规格/黑色手柄");
		assert.deepEqual(blocked.shots[1],original.shots[1]);
		assert.equal(trace.slice(since).filter((r) => r.body?.shotId).length,0);
		await page.getByLabel("第 1 镜字幕").fill("黑色手柄剪开整鸡");
		await script.getByRole("button",{name:"保存",exact:true}).click();
		await script.getByRole("button",{name:"编辑",exact:true}).waitFor();
		const fixed = await getDraft(B);
		assert.equal(fixed.shots[0].tagConflicts?.length ?? 0,0);
		assert.deepEqual(fixed.shots[1],original.shots[1]);
		assert.deepEqual(trace.slice(since).filter((r) => r.body?.shotId).map((r) => r.body.shotId), [original.shots[0].id]);
		console.log("V3.1 dialog tag", JSON.stringify({ blockedId: original.shots[0].id, saved:blocked.revision, corrected:fixed.revision, searchCount:1 }));
	} else if (scenario === "v31-draft-resume" || scenario === "v31-draft-stop") {
		const stop = scenario === "v31-draft-stop";
		await page.getByLabel("AI 服务").selectOption("local");
		gateShots = true;
		const raw = "请起草验收剪刀黑柄款的广告分镜，主推易清洁，使用演示。\n文案是：\n剪开整鸡\n冲洗干净\n挂回原位";
		await page.getByLabel("给剪辑 Agent 发消息").fill(raw);
		await page.getByRole("button", { name: "发送消息" }).click();
		const readCheckpoint = () => all("opencut-ad-runtime", "draftCheckpoints");
		let ck;
		const deadline = Date.now() + 15000;
		while (Date.now() < deadline) {
			ck = (await readCheckpoint()).find((t) => Object.keys(t.completed).length);
			if (ck && heldShots.length === 2) break;
			await new Promise((done) => setTimeout(done, 60));
		}
		assert.ok(ck && heldShots.length === 2, "one shot should finish while two requests are held");
		assert.deepEqual(Object.keys(ck.completed), [firstShot]);
		if (stop) {
			await page.getByRole("button", { name:"停止回复" }).click();
			await page.locator('[data-role="assistant"][data-state="stopped"]').waitFor();
		}
		gateShots = false;
		const before = trace.length;
		await page.reload({ waitUntil: "domcontentloaded" });
		if (stop) {
			const resume = page.getByRole("button", {name:"恢复项目任务"});
			await resume.waitFor();
			assert.equal(trace.slice(before).filter((r) => r.body?.shotId).length, 0);
			assert.equal((await readCheckpoint()).find((t) => t.messageId === ck.messageId).reply, undefined);
			await resume.click();
		}
		await page.getByRole("button",{ name:"查看分镜脚本",exact:true }).last().waitFor();
		const final = (await readCheckpoint()).find((t) => t.messageId === ck.messageId);
		const rows = (await getDraft(A)).shots.map((s) => s.id);
		const after = trace.slice(before).filter((r) => r.end === "browseClips" && r.body?.shotId).map((r) => r.body.shotId);
		assert.equal(rows.length,3);
		assert.deepEqual(new Set(after), new Set(rows.filter((id) => id !== firstShot)));
		assert.equal(after.length,2);
		assert.equal(final.reply.taskId, (await getDraft(A)).id);
		console.log("V3.1 draft checkpoint", JSON.stringify({ stop, firstShot, after, projectId:A, taskId:final.reply.taskId }));
	} else if (scenario === "v31-brief") {
		await scopeProject(B);
		await page.getByLabel("AI 服务").selectOption("local");
		const question = await send("请起草验收剪刀黑柄款的广告分镜，使用演示。\n这一句可以当口播吗");
		assert.match(question.text, /哪些行是要采用的口播/);
		const state = (await chats()).find((c) => c.bindings[B]?.pending?.brief);
		const stored = state.bindings[B].pending.brief;
		assert.equal(stored.skuId, "black");
		assert.equal(stored.focus, "使用演示");
		const quoted = "听我说删除这个镜头\n好清洗\n冲完再挂好";
		const confirmed = await send(quoted);
		assert.match(confirmed.text, /分镜/);
		const initial = await getDraft(B);
		assert.equal(initial.adoptedCopy.text, quoted);
		assert.equal(initial.shots.length, 3);
		const waiting = await send("删除这个镜头");
		assert.match(waiting.text, /请选择/);
		assert.equal((await getDraft(B)).revision, initial.revision);
		await send(null, "第 3 镜");
		const chosen = await getDraft(B);
		assert.deepEqual(chosen.shots.map((r) => r.id), initial.shots.slice(0, 2).map((r) => r.id));
		const query = await send("为什么第二镜没有素材");
		assert.match(query.text, /第 2 镜/);
		const prev = await getDraft(B);
		assert.equal(prev.revision, chosen.revision);
		const removed = await send("删除这个镜头");
		assert.match(removed.text, /删除第 2 镜/);
		const after = await getDraft(B);
		assert.deepEqual(after.shots, chosen.shots.slice(0, 1));
		await writeFile(new URL("../docs/v3.1/evidence/T03-chat.json", import.meta.url), JSON.stringify({ unclearBody: stored.ambiguousBody,
			retained: [stored.skuId, stored.focus], adoptedVerbatim: initial.adoptedCopy.text,
			unresolvedTargetKeptRevision: initial.revision, targetedIds: [initial.shots[2].id, chosen.shots[1].id],
			remainingShot: after.shots[0].id }, null, 2) + "\n");
	} else if (scenario === "v31-tasks") {
		const rawA = "请起草验收剪刀黑柄款的广告分镜，主推易清洁。\n文案是：\n黑色手柄剪开整鸡\n冲洗即可\n挂回原位";
		const rawB = "新建一个叫独立广告的项目，并制作验收剪刀视频，主推易清洁，使用演示。\n仔细看手柄\n洗完挂起来";
		assert.match((await send(rawA)).text, /使用演示.*外观展示/);
		const projectsBefore = (await all("video-editor-projects","projects")).length;
		const second = await send(rawB);
		assert.equal((await all("video-editor-projects","projects")).length, projectsBefore + 1);
		assert.match(second.text, /规格/);
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByLabel("AI 服务").selectOption("local");
		const chat = (await chats()).find((row) => Object.keys(row.productions ?? {}).length === 2);
		assert.ok(chat);
		const [first, other] = Object.values(chat.productions);
		assert.equal(first.projectId, A);
		assert.notEqual(other.projectId, A);
		assert.equal(other.projectId, second.project);
		assert.equal(first.copy, "黑色手柄剪开整鸡\n冲洗即可\n挂回原位");
		assert.equal(other.copy, "仔细看手柄\n洗完挂起来");
		assert.equal(first.pending.slot.field, "focus");
		assert.equal(other.pending.slot.field, "sku");
		assert.equal(chat.currentProductionId, other.id);
		assert.equal(chat.messages.filter((m) => m.role === "user" && m.rawText === rawA).length, 1);
		await page.getByLabel("当前制作任务").selectOption(first.id);
		const result = await send("使用演示");
		assert.equal(result.project, A);
		assert.equal(result.state, "done");
		const draft = await getDraft(A);
		assert.equal(draft.adoptedCopy.text, first.copy);
		const resumed = (await chats()).find((row) => row.id === chat.id);
		assert.equal(resumed.productions[other.id].pending.slot.field, "sku");
		assert.equal(resumed.productions[first.id].draftId, draft.id);
		const ids = draft.shots.map((s) => s.id);
		const fields = await send("将第1、3镜的画面要求改为看清刀刃");
		assert.equal(fields.state, "done");
		const scoped = await getDraft(A);
		assert.deepEqual(scoped.shots.map((shot) => shot.id), ids);
		assert.equal(scoped.shots[0].visual, "看清刀刃");
		assert.equal(scoped.shots[2].visual, "看清刀刃");
		assert.deepEqual(scoped.shots[1], draft.shots[1]);
		await send("全片默认画面要求改为近景");
		const general = await getDraft(A);
		assert.deepEqual(general.shots.map((shot) => shot.visual), ["看清刀刃","近景","看清刀刃"]);
		await send("比较全片规格黑柄款和白柄款");
		const options = await getDraft(A);
		assert.deepEqual(options.shots, general.shots);
		assert.deepEqual(options.conditions.comparison.values, ["black","white"]);
		await send("采用方案 B");
		assert.ok((await getDraft(A)).shots.every((shot) => shot.skuId === "white"));
		const issue = await send("第一镜标签追加规格/白色手柄");
		assert.match(issue.text, /第 1 镜字幕与标签.*冲突/);
		const blocked = await getDraft(A);
		assert.equal(blocked.shots[0].tagConflicts[0].tag, "规格/白色手柄");
		assert.equal(blocked.shots[0].chosenRange, undefined);
		const sinceCorrection = trace.length;
		await send("第一镜标签改为规格/黑色手柄");
		const corrected = await getDraft(A);
		assert.deepEqual(corrected.shots.slice(1), blocked.shots.slice(1));
		assert.deepEqual(corrected.shots[0].tagConflicts, []);
		const searches = trace.slice(sinceCorrection).filter((req) => req.end === "find_clips" || req.end === "browseClips");
		assert.ok(searches.length);
		assert.ok(searches.every((req) => req.body?.shotId === ids[0]));
		await page.getByLabel("当前制作任务").selectOption(other.id);
		const third = await send("新建一个叫第三条广告的项目，并为验收剪刀黑柄款制作视频，主推省力。\n文案是：\n轻松剪开\n收起工具");
		assert.match(third.text, /侧重|使用演示/);
		assert.notEqual(third.project, other.projectId);
		await page.waitForURL("**/editor/" + third.project);
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByLabel("AI 服务").selectOption("local");
		await page.getByLabel("当前制作任务").selectOption(other.id);
		await page.waitForFunction((id) => document.querySelector('[aria-label="当前对话项目"]')?.value === id, other.projectId);
		const skuReply = await send("白柄款");
		assert.equal(skuReply.project, other.projectId);
		const secondDraft = await getDraft(other.projectId);
		assert.equal(secondDraft.skuId, "white");
		assert.equal(secondDraft.adoptedCopy.text, other.copy);
		console.log("V3.1 independent SKU wait", JSON.stringify({ original: other.projectId, next: third.project, split: other.copy, resumed: skuReply.project, correctedOnly: searches.map((q) => q.body?.shotId) }));
		console.log("V3.1 conditions", JSON.stringify({ ids, affected: [1,3],
			defaultAppliedTo:[2], kept: options.shots[0].skuId, adopted: "white", conflict: issue.text }));
		console.log("V3.1 tasks", JSON.stringify({ originalLines: 3, independentTasks: 2,
			savedAfterReload: draft.adoptedCopy.text, waitingOther: resumed.productions[other.id].pending.slot.field }));
	} else if (scenario === "turn-log") {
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
		await page.getByLabel("AI 服务").selectOption("codex");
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
		await page.getByLabel("AI 服务").selectOption("codex");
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
		await page.getByLabel("AI 服务").selectOption("codex");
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
		await page.getByLabel("AI 服务").selectOption("local");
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
		await page.getByLabel("AI 服务").selectOption("local");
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
