// Fixed model responses exercise the normal chat and real project/manuscript IndexedDB stores.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3173";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const browser = await chromium.launch({channel:"chrome", headless:true});
const page = await browser.newPage();
page.setDefaultTimeout(25_000);
page.on("pageerror", (error) => console.error(error.message));
const field = page.getByLabel("给剪辑 Agent 发消息");
const compoundDraft = "给厨房剪刀黑柄款写一段口播稿";
const compoundCut = "再用这份文案剪成视频";
const compound = compoundDraft + "，" + compoundCut;
const make = (name) => "新建项目，名称为" + name;
const useNew = "用新项目剪一条广告";
const listOther = "查询试剪版项目的素材清单";
const projectPlan = (name) => [make(name), useNew, listOther].join("，");
const copied = "先看开合。\n剪肉轻松。";
const product = {id:"shears",name:"厨房剪刀",skus:[{id:"black",name:"黑柄款",description:"黑色手柄"}],sellingPoints:"弹簧开合"};
const asset = {assetId:"test-film",filename:"开合.mp4",status:"completed",boundSkuId:"black",publishedRunId:"published",mediaRef:"a",bindingRevision:1};
let assets = [asset];
let manuscriptCalls = 0;
const rows = [];
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding","true");
	localStorage.setItem("opencut-storage-persist-dismissed","true");
});
await page.route("**/api/**", r => r.fulfill({status: 422, json: {error:"此验收未配置该服务。"}}));
await page.routeWebSocket("**/_next/webpack-hmr*", () => {});
await page.route("**/api/ai-settings", (r) => r.fulfill({json:r.request().method() === "POST" ?
	{token:"fixture"} : {provider:"codex",revision:"fixture",chatModel:"fixture",mediaModel:"fixture",deepseekSource:null}}));
await page.route("**/api/ad-runtime/query-rewrite", (r) => {
	const q = r.request().postDataJSON().query;
	return r.fulfill({json:{original_query:q,rewritten_query:q,need_clarification:false,clarification_question:null}});
});
await page.route("**/api/ad-runtime/intent", (r) => {
	const q = r.request().postDataJSON().original_query;
	if (q === projectPlan("春季广告") || q === projectPlan("故障项目")) {
		const first = make(q.includes("故障项目") ? "故障项目" : "春季广告");
		const tasks = [[first,"project_create"],[useNew,"script_generate"],[listOther,"asset_query"]]
			.map(([text,intent],i) => ({query_task_id:"q"+i,intent,user_request:text,rewritten_request:text}));
		return r.fulfill({json:{status:"recognized",tasks,execution_order:["q0","q1","q2"],
			relations:[{type:"depends_on",from:"q0",to:"q1",condition:"项目已保存",use_result:"projectId"}],
			response_constraints:[],clarification_question:null}});
	}
	if (q === compound) return r.fulfill({json:{status:"recognized",
		tasks:[{query_task_id:"draft",intent:"copy_generate",user_request:compoundDraft,rewritten_request:compoundDraft},
			{query_task_id:"cut",intent:"script_generate",user_request:compoundCut,rewritten_request:compoundCut}],
		execution_order:["draft","cut"],relations:[{type:"depends_on",from:"draft",to:"cut",condition:"稿件已保存",use_result:"manuscriptRef"}],
		response_constraints:[],clarification_question:null}});
	const intent = q === "新建一个项目" ? "project_create" : q.includes("剪成视频") ? "script_generate" : q.includes("改成") ? "copy_adjust" :
		q.includes("写一段口播稿") ? "copy_generate" : q.includes("查一下") ? "asset_query" :
		q.includes("改名") ? "project_rename" : q.includes("删除当前项目") ? "project_delete" : q.includes("删除素材") ? "asset_delete" : "fallback";
	return r.fulfill({json:{status:"recognized",tasks:[{query_task_id:"q1",intent,user_request:q,rewritten_request:q}],
		execution_order:["q1"],relations:[],response_constraints:[],clarification_question:null}});
});
await page.route("**/api/ad-runtime/pi", (r) => r.fulfill({json:{enabled:false}}));
await page.route("**/api/ad-runtime/semantic", (r) => {
	if (r.request().method() === "GET") return r.fulfill({json:{newTasksEnabled:true}});
	const input = r.request().postDataJSON();
	if (input.action === "manuscript" && input.request.mode === "compose") {
		manuscriptCalls++;
		assert.equal(input.skuId,"black");
		return r.fulfill({json:{copy:{text:copied,source:"compose",skuId:"black",revision:1,retain:[]},skills:[{name:"ad-copy",version:"6"}]}});
	}
	return r.fulfill({status:422,json:{error:"验收仅截取采用绑定，停止后续制作。"}});
});
await page.route("**/api/ad-library/**", r => {
	const name = new URL(r.request().url()).pathname.split("/").at(-1);
	if (name === "catalog") return r.fulfill({json:{products:[product], clips:[]}});
	if (name === "asset_usage_get") {
		const {assetId} = r.request().postDataJSON();
		return r.fulfill({json:{assetId,exists:assets.some(a=>a.assetId===assetId),cleanupPending:false}});
	}
	if (name === "deleteLibraryAssets") assets = [];
	return r.fulfill({json:name === "asset_get" ? asset : name === "listProducts" ? [] : {assets}});
});
async function send(input,check) {
	await field.fill(input); await field.press("Enter"); await page.locator('[data-role="assistant"]').filter({hasText:check}).last().waitFor();
	rows.push(input);
}
async function projectTasks(input) {
	return page.evaluate(async text => {
		const db = await new Promise(resolve => { const r = indexedDB.open("opencut-ad-conversations"); r.onsuccess=()=>resolve(r.result); });
		try { const chats = await new Promise(resolve => { const r = db.transaction("chats").objectStore("chats").getAll();r.onsuccess=()=>resolve(r.result); });
			for (const chat of chats) {
				const parent = chat.messages.find(m => m.role === "user" && m.text === text);
				if (parent) return chat.messages.filter(m => m.queryTask?.parentId === parent.id).map(m => ({
					projectId:m.projectId, state:m.queryTask.receipt?.state, result:m.queryTask.receipt?.result, text:m.text,
				}));
			}
			return [];
		} finally { db.close(); }
	},input);
}
async function dbRecords() {
	return await page.evaluate(async () => {
		const names = (await indexedDB.databases()).flatMap((d)=>d.name ? [d.name] : []);
		for (const name of names) {
			const db = await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
			if (!db.objectStoreNames.contains("storyboardWrites")) { db.close(); continue; }
			const result = await new Promise((resolve,reject)=>{const r=db.transaction("storyboardWrites").objectStore("storyboardWrites").getAll();
				r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
			db.close();return result;
		}
		return [];
	});
}
async function projectless() {
	await page.goto(origin + "/projects");
	await page.getByRole("link", {name:"AI 对话",exact:true}).click();
	await field.waitFor();
	await send(compoundDraft, /文案 V1/);
	await send("把文案里的「剪肉轻松」改成「方便收纳」", /文案 V2/);
	const draft = (await dbRecords()).find(r => r.chatId && r.revision === 2 && r.parentRevision === 1);
	assert.ok(draft?.taskId);
	assert.equal(draft.projectId, "");
	assert.equal(draft.copy.text, "先看开合。\n方便收纳。");
	assert.equal((await dbRecords()).find(r => r.chatId === draft.chatId && r.revision === 1).taskId, draft.taskId);
	await page.reload({waitUntil:"domcontentloaded"});
	await page.getByText(/文案 V2/).last().waitFor();
	await send("新建一个项目", /已创建项目「新建项目1」/);
	await page.waitForURL("**/editor/**");
	const a = new URL(page.url()).pathname.split("/").at(-1);
	const use = "用刚才那版文案剪成视频";
	await field.fill(use); await field.press("Enter");
	async function adopted(id) {
		await page.locator('[data-role="assistant"]').filter({hasText:/制作 Agent 暂不可用/}).nth(id === a ? 0 : 1).waitFor();
		const run = (await dbRecords()).find(row => row.projectId === id && row.operationId && row.manuscriptSource?.messageId === draft.messageId);
		assert.ok(run, "production must persist its adopted source draft");
		return run;
	}
	const first = await adopted(a);
	await send("新建一个项目", /已创建项目「新建项目2」/);
	await page.waitForURL(url => url.pathname.startsWith("/editor/") && !url.pathname.endsWith(a));
	const b = new URL(page.url()).pathname.split("/").at(-1);
	await field.fill(use); await field.press("Enter");
	const second = await adopted(b);
	assert.notEqual(first.taskId, second.taskId);
	assert.deepEqual(first.manuscriptSource, second.manuscriptSource);
	assert.equal(first.manuscriptSource.taskId, draft.taskId);
	assert.equal(first.manuscriptSource.revision, 2);
	console.log(JSON.stringify({chatId:draft.chatId, copyTask:draft.taskId, revision:2, A:a, B:b,
		productionTasks:[first.taskId,second.taskId]}));
}

async function projectIntents() {
	await page.goto(origin + "/projects",{waitUntil:"domcontentloaded"});
	await page.getByRole("button",{name:"创建第一个项目"}).click();
	await page.waitForURL("**/editor/**");
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	await send("给厨房剪刀黑柄款写一段口播稿",/文案 V1/);
	assert.equal(manuscriptCalls,1);
	const standalone=await dbRecords();
	assert.equal(standalone.some(r=>r.taskId && r.operationId),false);
	assert.ok(standalone.some(r=>r.skuId==="black" && r.copy?.text === copied));
	await send("把文案里的「剪肉轻松」改成「方便收纳」",/文案 V2/);
	await page.reload({waitUntil:"domcontentloaded"});
	await page.getByText(/文案 V2/).last().waitFor();
	const adjusted=await dbRecords();
	const revision=adjusted.find(r=>r.revision===2 && r.copy?.text === "先看开合。\n方便收纳。");
	assert.ok(revision);
	await send("采用文案 V2",/已采用文案 V2/);
	assert.ok((await dbRecords()).some(r=>r.adoptedBy && r.messageId===revision.messageId));
	const pasted = "请把文案第一句改成「欢迎到店」。文案：上午营业。下午关门。";
	await send(pasted,/文案 V3/);
	assert.ok((await dbRecords()).some(r => r.revision === 3 && !r.parentRevision && r.copy?.text === "欢迎到店下午关门。"));
	await send("查一下当前项目有哪些素材",/开合.mp4 ·/);
	await send("把当前项目改名为「试剪版」",/改名为「试剪版」/);
	await send("删除当前项目",/确认删除？/);
	await page.getByRole("button",{name:"取消删除",exact:true}).click();
	await page.getByText("已取消这次操作。").last().waitFor();
	await send("删除素材「开合.mp4」",/已删除素材「开合.mp4」/);
	assert.equal(assets.length,0);
	await page.getByRole("button", { name:"新建对话" }).click();
	await send(pasted,/文案 V1/);
	assert.ok((await dbRecords()).some(r => r.revision === 1 && r.copy?.text === "欢迎到店下午关门。"));
	await send(compound,/是否采用这版文案制作/);
	const draft = (await dbRecords()).find(r => r.revision === 2 && r.copy?.text === copied && !r.adoptedBy);
	assert.ok(draft);
	assert.ok(!(await dbRecords()).some(r => r.manuscriptRef === draft.messageId && r.taskId));
	await page.reload({waitUntil:"domcontentloaded"});
	await page.getByRole("button", {name:"采用文案 V2 并制作"}).last().click();
	await page.waitForFunction(async (ref) => {
		const db = await new Promise(resolve => { const r=indexedDB.open("opencut-ad-storyboards"); r.onsuccess=()=>resolve(r.result); });
		try { return await new Promise(resolve => { const r=db.transaction("storyboardWrites").objectStore("storyboardWrites").getAll();
			r.onsuccess=()=>resolve(r.result.some(row => row.manuscriptRef===ref && row.taskId && row.operationId)); }); }
		finally { db.close(); }
	},draft.messageId);
	await page.getByRole("button", {name:"新建对话"}).click();
	// Fail only the synthetic target's project write. Other stores and the independent read remain real.
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (value, ...args) {
			if (this.name === "projects" && value.metadata?.name === "故障项目") throw new DOMException("模拟保存失败", "QuotaExceededError");
			return put.call(this, value, ...args);
		};
	});
	await send(projectPlan("故障项目"), /3\. 已完成/);
	const failed = await projectTasks(projectPlan("故障项目"));
	assert.deepEqual(failed.map(t => t.state), ["failed","blocked","succeeded"]);
	assert.equal(failed[2].projectId, projectId);
	const refresh = process.argv.find(arg => arg === "--dispatch-refresh" || arg === "--create-refresh");
	if (refresh) {
		await page.evaluate(name => {
			const acquire = navigator.locks.request.bind(navigator.locks);
			navigator.locks.request = (key,...args) => {
				if (!key.startsWith(name)) return acquire(key,...args);
				window.interruptedDispatch = key;
				return new Promise(() => {});
			};
		}, refresh === "--create-refresh" ? "opencut-project-allocation" : "ad-query-dispatch:");
		await field.fill(projectPlan("春季广告")); await field.press("Enter");
		await page.waitForFunction(() => Boolean(window.interruptedDispatch));
		await page.reload({waitUntil:"domcontentloaded"});
		await page.locator('[data-role="assistant"]').filter({hasText:/2\. 待处理[\s\S]+3\. 已完成/}).last().waitFor();
	} else await send(projectPlan("春季广告"), /2\. 待处理[\s\S]+3\. 已完成/);
	const succeeded = await projectTasks(projectPlan("春季广告"));
	assert.equal(succeeded[0].state,"succeeded");
	assert.ok(succeeded[0].result.projectId);
	assert.equal(succeeded[1].projectId,succeeded[0].result.projectId);
	assert.equal(succeeded[2].projectId,projectId);
	rows.push({createdProject:succeeded[0].result.projectId,independentQuery:succeeded[2].projectId,failed:failed.map(t=>t.state)});
	console.log(JSON.stringify({projectId,revision:revision.revision,manuscriptRef:revision.messageId,completed:rows}));
}
try {
	if (process.argv.includes("--projectless")) await projectless();
	else await projectIntents();
} catch(error) { console.error((await page.locator("body").innerText()).slice(-4600));throw error; }
finally { await browser.close(); }
