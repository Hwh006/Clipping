// Drive the real workbench with a deterministic Pi transport and a fresh Chrome profile.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const browser = await chromium.launch({channel:"chrome",headless:true});
const context = await browser.newContext({viewport:{width:1400,height:1000}});
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const first = "  它的刀口一压就能合上。\n\n 松手以后，弹簧把剪刀张开。  ";
const second = "用这版文案制作视频。";
const receipts = new Map();
const commands = new Map();
const turns = [];
try {
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const page = await context.newPage();
	page.on("pageerror", error => console.error("PAGE", error.message));
	await page.route("**/api/ad-runtime/pi", async route => {
		const req = route.request();
		if (req.method() === "GET") return route.fulfill({json:{ enabled:true, projectEnabled:true, productionEnabled:true }});
		if (req.method() === "PUT") {
			const reply = req.postDataJSON();
			receipts.set(commands.get(reply.requestId), reply);
			return route.fulfill({json:{ok:true}});
		}
		const input = req.postDataJSON();
		turns.push(input);
		const token = randomUUID();
		const tool = (callId, name, args, stage = "project") => {
			const requestId = randomUUID();
			commands.set(requestId,callId);
			return { type:"tool",token,requestId,context:input.context,name,stage,args,callId };
		};
		const frames = [];
		if (input.kind === "project" && input.message === first)
			frames.push(tool("first-reads","manuscript_get",{selector:"recent"}));
		if (input.kind === "project" && input.message === second) {
			const { messageId, revision } = receipts.get("first-reads").value.candidates[0].ref;
			frames.push(tool("second-text","manuscript_get",{field:"text",messageId,revision}));
			frames.push(tool("second-create","task_handoff",{ action:"create_video",stepId:"make-cut",request:second,manuscriptRef:{messageId,revision} }));
		}
		if (input.kind === "production" && input.initialStage === "adopt")
			frames.push(tool("production-reads","manuscript_get",{},input.initialStage));
		frames.push({type:"done",text:input.message === second ? "制作已受理。" : "已保存原稿。",reason:"complete",calls:frames.length});
		return route.fulfill({status:200,contentType:"application/x-ndjson",body:frames.map(f=>JSON.stringify(f)).join("\n")+"\n"});
	});
	await page.route("**/api/ad-runtime/semantic", route => route.fulfill({json:{newTasksEnabled:true}}));
	await page.goto(origin+"/projects",{waitUntil:"domcontentloaded"});
	for (const title of ["暂不", "关闭"]) {
		const button = page.getByRole("button",{name:title,exact:true}).last();
		if (await button.isVisible()) await button.click();
	}
	await page.getByRole("button",{name:"创建第一个项目"}).click({timeout:60000});
	await page.waitForURL("**/editor/**");
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.waitFor({timeout:60000});
	const dismiss = page.getByRole("button",{name:"暂不"});
	if (await dismiss.isVisible()) await dismiss.click();
	async function send(text, reply) {
		await field.fill(text);
		await page.getByRole("button",{name:"发送消息",exact:true}).click();
		await page.getByText(reply,{exact:true}).last().waitFor({timeout:60000});
	}
	await send(first,"已保存原稿。");
	assert.equal(receipts.get("first-reads")?.status,"completed");
	assert.equal(receipts.get("first-reads").value.candidates.length,1);
	const {messageId,revision} = receipts.get("first-reads").value.candidates[0].ref;
	await send(second,"制作已受理。");
	assert.equal(receipts.get("second-text").value.text,first);
	assert.equal(receipts.get("second-create").status,"completed");
	assert.equal(receipts.get("second-create").value.state,"accepted");
	const rows = () => page.evaluate(async () => {
		const read = (request) => new Promise((resolve,reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const db = await read(indexedDB.open("opencut-ad-conversations"));
		const books = await read(indexedDB.open("opencut-ad-storyboards"));
		try {
			return { chats:await read(db.transaction("chats").objectStore("chats").getAll()),
				writes:await read(books.transaction("storyboardWrites").objectStore("storyboardWrites").getAll()) };
		} finally { db.close(); books.close(); }
	});
	const productionId = receipts.get("second-create").value.productionId;
	let snapshot, production, operation;
	for (let i=0;i<40;i++) {
		snapshot = await rows();
		production = snapshot.chats[0]?.productions?.[productionId];
		operation = snapshot.writes.find(row=>row.productionId === productionId && row.manuscriptSource);
		if (receipts.has("production-reads") || production?.pending?.brief) break;
		await new Promise(resolve=>setTimeout(resolve,250));
	}
	assert.ok(production, JSON.stringify(snapshot.chats[0]?.messages.filter(row => row.queryTask).map(row => row.text)));
	assert.equal(production?.manuscriptSlot?.messageId,messageId);
	assert.equal(production?.manuscriptSlot?.revision,revision);
	if (operation) {
		assert.equal(operation.request.copy.text,first);
		assert.equal(operation.manuscriptSource.messageId,messageId);
		assert.equal(operation.manuscriptSource.revision,revision);
		assert.ok(operation.generationApproval);
		assert.equal(receipts.get("production-reads")?.status,"completed");
		assert.equal(receipts.get("production-reads").value.record.copy.text,first);
	} else {
		assert.ok(production.pending?.brief, "The production must reserve the selected manuscript or wait for a prerequisite.");
		assert.equal(production.pending.brief.copy,first);
		assert.deepEqual(production.pending.brief.adoptManuscript,{messageId,revision});
		assert.equal(production.pending.brief.projectGenerationGrant.request,second);
	}
	assert.equal(turns.filter(input=>input.kind==="project").length,2);
	console.log(`V3.5.1 cross-turn manuscript: exact adoption and ${operation ? "authorized production task" : "scoped prerequisite"} passed`);
} finally { await browser.close(); }
