// Deterministic model and segment replies, normal chat entry, real native timeline and manuscript transactions.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { selectSemanticSegment, semanticSource } from "../../rust/ad-script/semantic-selection.mjs";
import { chromium, file, fingerprint, fixedSelection, origin, product, state } from "./v33-production-workbench.mjs";

const browser = await chromium.launch({ channel:"chrome", headless:true });
const page = await browser.newPage();
page.setDefaultTimeout(25_000);
const switchViews = process.argv.includes("--views");
const firstSearch = Promise.withResolvers(), continueSearch = Promise.withResolvers();
const queryStarted = Promise.withResolvers(), continueQuery = Promise.withResolvers();
const viewQuery = "查看项目乙的情况";
let viewer, holdViewerRequest = false;
const field = page.getByLabel("给剪辑 Agent 发消息");
const lines = ["厨房剪刀开合。","展示绿色手柄。","对准鱼身鱼鳍。","刀口剪断鱼鳍。","处理厨房食材。","水下清洗剪刀。","取出剪刀刀套。","演示处理食材。"];
const instruction = "做一条磁吸厨房剪刀的广告，文案：" + lines.join("");
const clue = "找一些剪鸡、剪鱼的画面";
const resume = "改完继续项目甲";
const edit = (original,replacement) => "先改项目乙的文案，把「" + original + "」改成「" + replacement + "」";
const compound = text => text + "，" + resume;
const catalog = {publishRevision:"fixture-publication",productFacts:{skuId:"sku",skuRevision:1}};
const failed = Promise.withResolvers();
void failed.promise.catch(() => {});
const seen = { queries:[], turns:[], searches:[], receipts:[] };
let a, b, checkpoint;
const route = (path, fn) => page.context().route(path, async r => {
	try {
		if (holdViewerRequest && r.request().method() === "POST" && r.request().frame().page() === viewer) {
			holdViewerRequest = false;
			queryStarted.resolve();
			await continueQuery.promise;
		}
		await fn(r);
	} catch (e) { failed.reject(e); await r.abort().catch(() => {}); }
});
const json = (r,value) => r.fulfill({json:value});
await page.context().addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding","true");
	localStorage.setItem("opencut-storage-persist-dismissed","true");
});
await page.context().routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
await route("**/api/ai-settings", r => json(r,r.request().method() === "POST" ? {token:"fixture"} :
	{provider:"codex",revision:"fixture",chatModel:"fixture",mediaModel:"fixture",deepseekSource:null}));
await route("**/api/ad-runtime/query-rewrite", async r => {
	const data = r.request().postDataJSON(), q = data.query;

	if (q.includes(viewQuery)) {
		return json(r,{original_query:q,rewritten_query:q,need_clarification:true,clarification_question:"想查看项目乙的哪项信息？"});
	}
	if (q === clue || q.endsWith(resume)) {
		checkpoint = data.business_context.pending_tasks.find(t => t.projectId === a);
		assert.equal(checkpoint.segmentId,"segment-8"); assert.equal(checkpoint.written,7);
		seen.queries.push({q,checkpoint});
	}
	return json(r,{original_query:q,rewritten_query:q === clue ? "为项目甲第8段查找剪鸡、剪鱼的画面" : q,need_clarification:false,clarification_question:null});
});
await route("**/api/ad-runtime/intent", r => {
	const {original_query:q,rewritten_query:rewritten,business_context} = r.request().postDataJSON();
	const item = (id,intent,source,rest={}) => ({query_task_id:id,intent,user_request:source,rewritten_request:source,...rest});
	const ref = (action) => ({taskId:checkpoint.taskId,operationId:checkpoint.operationId,action});
	let tasks, relations=[];
	if (q === clue) {
		assert.equal(business_context.pending_tasks.find(t=>t.taskId===checkpoint.taskId).targetId,"g8");
		tasks=[item("clue","script_generate",q,{rewritten_request:rewritten,continuation:{...ref("add_search_clue"),targetId:"g8",terms:["剪鸡","剪鱼"]}})];
	} else if (q.endsWith(resume)) {
		tasks=[item("revise","copy_adjust",q.slice(0,-resume.length-1)),item("continue","script_generate",resume,{continuation:ref("resume")})];
		relations=[{type:"depends_on",from:"revise",to:"continue",condition:"乙项目的修改稿已保存并读回"}];
	} else tasks=[item("first",q.startsWith("给") ? "copy_generate" : q.startsWith("新建") ? "project_create" : "script_generate",q)];
	return json(r,{status:"recognized",tasks,execution_order:tasks.map(t=>t.query_task_id),relations,response_constraints:[],clarification_question:null});
});
await route("**/api/ad-library/**", r => {
	const name=new URL(r.request().url()).pathname.split("/").at(-1);
	if(name==="catalog") return json(r,{products:[product],clips:[]});
	if(name==="media") return r.fulfill({path:file,contentType:"video/mp4"});
	const input=r.request().method()==="POST" ? r.request().postDataJSON() : {};
	if(name==="lookup_product") return json(r,{status:"resolved",targetSkuId:"sku",taskId:input.taskId});
	if(name==="clip_search") return json(r,{...catalog,projectId:a,taskId:input.taskId,targetSkuId:"sku",queryStatus:"succeeded",outcome:"complete",unprocessedAssetIds:[]});
	if(name==="inspect_semantic_picture") {
		const s=input.source;
		return json(r,{clip:{id:s.clipId,skuId:"sku",productId:product.id,sourceAssetId:s.assetId,sourceName:s.sourceName,
			sourceUrl:"/api/ad-library/media?ref="+s.assetId,previewUrl:"",outputKind:"clip_index",label:s.sourceName,tags:[],sourceIn:s.sourceIn,sourceOut:s.sourceOut}});
	}
	return json(r,name==="listProducts" ? [] : {assets:[]});
});
await route("**/api/ad-runtime/semantic",r=>{
	if(r.request().method()==="GET") return json(r,{newTasksEnabled:true});
	const x=r.request().postDataJSON();
	if(x.action==="manuscript") {
		if(x.request.mode==="compose") {
			assert.equal(x.projectId,b);
			return json(r,{copy:{text:"乙稿开场。保持此句。",source:"compose",retain:[],revision:1,skuId:"sku"},skills:[]});
		}
		assert.equal(x.request.copy.text,lines.join(""));
		return json(r,{copy:{...x.request.copy,revision:x.copyRevision,skuId:"sku"},skills:[]});
	}
	if(x.action==="analyze") {
		let offset=0;
		return json(r,{copy:x.copy,skills:[],segments:lines.map((text,index)=>{
			const start=offset,n=index+1;offset+=text.length;
			return {id:"segment-"+n,text,meaning:text,range:{start,end:offset},criteriaRevision:x.criteriaRevision,
				targets:[{id:"g"+n,description:"呈现"+text,level:"must",tags:[]},{id:"extra"+n,description:"辅助细节",level:"flexible",tags:[]}]};
		})});
	}
	assert.equal(x.action,"captions");
	return json(r,{skill:{version:"18"},captions:x.segments.filter(s=>x.captionSegmentIds.includes(s.id)).map(s=>({segmentId:s.id,ranges:[s.range]}))});
});
await route("**/api/ad-runtime/pi/segment",async r=>{
	const {projectId,input}=r.request().postDataJSON();
	assert.equal(projectId,a);
	seen.searches.push(input);
	if (switchViews && seen.searches.length === 1) {
		firstSearch.resolve();
		await continueSearch.promise;
	}
	if (input.segment.id !== "segment-8") return json(r, await fixedSelection(input,a,false,catalog));
	const {segment}=input, goal=segment.targets[0];
	assert.equal(goal.description,"呈现演示处理食材。");
	assert.deepEqual(segment.searchClues.at(-1).terms,["剪鸡","剪鱼"]);
	const asset={assetId:"asset-8",publishedRunId:"n1-8",sourceName:"演示.mp4",durationSec:6.083628,
		summary:"食材处理演示",ranges:[{rangeId:"clip-8",sourceIn:0,sourceOut:6,description:"剪刀处理食材",tags:[]}]};
	const index={...catalog,queryStatus:"succeeded",candidates:[asset],matches:[{assetId:asset.assetId,publishRevision:asset.publishedRunId,
		segmentId:"clip-8",skuId:"sku",sourceFingerprint:"sha-8",fromSec:0,toSec:6}],unprocessedAssetIds:[]};
	const modelSteps=[
		{action:"clip_search",terms:[goal.description]},
		{action:"get_frames",assetId:asset.assetId,times:[0.6,1.2],supplement:false},
		{action:"resolve",outcome:"covered",pictures:[{assetId:asset.assetId,sourceIn:0.5,sourceOut:1.75,
			description:segment.text,reason:"夹具动作的两个时码",evidenceIds:[0,1]}]},
		{action:"clip_search",terms:["辅助细节"]},
		{action:"resolve",outcome:"missing",detail:"已查完，没有独立辅助镜头。",pictures:[]},
	];
	const queries=[];
	const result=await selectSemanticSegment({
		...input,scope:{protocol:"v3.3",mode:"generate",projectId:a,taskId:input.taskId,copyRevision:input.copyRevision,skuId:"sku",storyboardVersion:"19"},
		skill:{name:"clip-selection",version:"18",body:"固定回包"},signal:new AbortController().signal,
		decide:({context})=>{assert.equal(context.toolError,undefined);assert.ok(modelSteps.length);return modelSteps.shift();},
		search:async({terms})=>{queries.push(terms);return {...index,queryId:"q8-"+queries.length};},
		readIndex:async()=>index,
		readFrames:async({times})=>times.map(t=>({frameAtSec:t,requestedAtSec:t,frameRef:"fixture-"+t,bytes:Buffer.from([1,2,3])})),
		inspect:(index,source)=>semanticSource({index,source,current:()=>true,validateContinuousRange:()=>["clip-8"]}),
	});
	assert.deepEqual(queries,[["剪鸡","剪鱼",goal.description],["辅助细节"]]);
	assert.deepEqual(result.selection.coverage.map(c=>c.status),["covered","missing"]);
	return json(r,{...result,pi:{reason:"complete"},skillFingerprint:fingerprint});
});
const commands=new Map();
await route("**/api/ad-runtime/pi",async r=>{
	if(r.request().method()==="GET") return json(r,{enabled:true,productionEnabled:true});
	const x=r.request().postDataJSON();
	if(r.request().method()==="PUT") {
		const cmd=commands.get(x.requestId);
		assert.equal(x.status,"completed",cmd.name+" "+JSON.stringify(x.value));
		seen.receipts.push({tool:cmd.name,task:x.context.taskId,stage:cmd.stage});
		return r.fulfill({status:204});
	}
	assert.equal(x.kind,"production"); assert.equal(x.context.projectId,a);
	const message=JSON.parse(x.message),turn=message.conversationTurn;
	seen.turns.push({context:x.context,turn,stage:x.initialStage});
	let sequence=[];
	if(!turn) {
		assert.equal(x.initialStage,"adopt");
		sequence=[["manuscript_adopt","adopt"],["analyze_manuscript","analyze"]];
		for(let i=0;i<7;i++) sequence.push(["select_semantic_segment","search"],["timeline_write_segment","write"]);
	} else if(turn.action==="add_search_clue") {
		assert.equal(turn.rawText,clue); assert.equal(turn.checkpoint.written,7);
		sequence=[["select_semantic_segment","search"]];
	} else {
		assert.equal(turn.action,"resume"); assert.equal(x.initialStage,"write");
		const {records}=await storage();
		assert.ok(records.some(record=>record.projectId===b && record.copy?.text==="乙稿新版。保持此句。" && record.revision===2),
			"B revision must already exist when A starts");
		sequence=[["timeline_write_segment","write"],["timeline_save","save"],["timeline_get","verify"]];
	}
	const token=randomUUID();
	const frames=sequence.map(([name,stage])=>{
		const command={type:"tool",name,stage,args:{},token,context:x.context,requestId:randomUUID(),callId:randomUUID()};
		commands.set(command.requestId,command); return command;
	});
	return r.fulfill({contentType:"application/x-ndjson",body:[...frames,{type:"done",reason:turn?.action==="resume"?"complete":"no-progress",text:"",calls:frames.length}].map(frame=>JSON.stringify(frame)+"\n").join("")});
});
async function storage() {
	return page.evaluate(async()=>{
		async function read(name,store) {
			const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
			try {return await new Promise((resolve,reject)=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
			finally {db.close();}
		}
		return {chats:await read("opencut-ad-conversations","chats"),records:await read("opencut-ad-storyboards","storyboardWrites")};
	});
}
async function send(text) {await field.fill(text);await field.press("Enter");}
async function create(name) {
	const previous=page.url(); await send("新建「"+name+"」");
	await page.waitForURL(url=>url.href!==previous && url.pathname.startsWith("/editor/"));
	await page.getByText("已创建项目「"+name+"」。").waitFor();
	return new URL(page.url()).pathname.split("/").at(-1);
}
async function reached(marker, label) {
	let timer;
	try {
		await Promise.race([marker.promise, new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error("等待超时：" + label)), 30_000);
		})]);
	} finally { clearTimeout(timer); }
}
async function verify() {
	await page.goto(origin+"/projects/chat",{waitUntil:"domcontentloaded"});
	b=await create("项目乙");
	await send("给磁吸厨房剪刀白柄写一段口播稿");
	await page.locator('[data-role="assistant"]').filter({hasText:"乙稿开场"}).last().waitFor();
	a=await create("项目甲"); await send(instruction);
	if (switchViews) {
		await reached(firstSearch, "第一段开始查片");
		const opens = page.context().waitForEvent("page");
		await page.getByRole("button",{name:"打开项目，项目乙"}).click();
		viewer = await opens;
		await viewer.waitForURL(url => url.pathname === "/editor/" + b);
		await viewer.getByLabel("对话消息").getByText(instruction,{exact:true}).waitFor();
		assert.equal(new URL(page.url()).pathname,"/editor/" + a);
		continueSearch.resolve();
	}
	await page.locator('[data-role="assistant"]').filter({hasText:/制作已暂停，已写入 7 段/}).last().waitFor({timeout:90000});
	if (viewer) await viewer.locator('[data-role="assistant"]').filter({hasText:/制作已暂停，已写入 7 段/}).last().waitFor();
	const prior=await state(page,a);
	assert.equal(prior.run.track.writes.length,7);
	await send(clue);
	await page.locator('[data-role="assistant"]').filter({hasText:/1\. 待处理/}).last().waitFor();
	const after=await state(page,a);
	assert.equal(after.run.taskId,prior.run.taskId);
	assert.equal(after.run.operationId,prior.run.operationId);
	assert.deepEqual(after.run.track.writes,prior.run.track.writes);
	assert.deepEqual(after.scene.tracks,prior.scene.tracks);
	assert.equal(seen.searches.length,8);
	assert.equal(after.run.prepared.segments[7].criteriaRevision,prior.run.prepared.segments[7].criteriaRevision+1);
	assert.deepEqual(after.run.selections.at(-1).searches[0].terms,["剪鸡","剪鱼","呈现演示处理食材。"]);
	// Inject a native write failure for B only. A must still be parked at its own checkpoint.
	await page.evaluate(()=>{
		const add=IDBObjectStore.prototype.add;
		IDBObjectStore.prototype.add=function(value,...keys){
			if(this.name==="storyboardWrites" && value.copy?.text==="乙稿失败。保持此句。") throw new DOMException("注入稿件写入失败","QuotaExceededError");
			return add.call(this,value,...keys);
		};
	});
	const broken=compound(edit("乙稿开场","乙稿失败"));
	await send(broken);
	await page.locator('[data-role="assistant"]').filter({hasText:/1\. 失败[\s\S]+2\. 被阻塞/}).last().waitFor();
	const missing=compound(edit("不存在的句子","待核对"));
	await send(missing);
	await page.locator('[data-role="assistant"]').filter({hasText:/1\. 待处理[\s\S]+2\. 待处理/}).last().waitFor();
	await page.reload({waitUntil:"domcontentloaded"});
	await page.locator('[data-role="assistant"]').filter({hasText:/1\. 待处理[\s\S]+2\. 待处理/}).last().waitFor();
	assert.equal(seen.turns.length,2);
	const gated=await storage(),chat=gated.chats.find(c=>c.id===prior.run.chatId);
	for(const [raw,expected] of [[broken,["failed","blocked"]],[missing,["waiting","waiting"]]]) {
		const parent=chat.messages.find(m=>m.role==="user" && m.text===raw);
		assert.deepEqual(chat.messages.filter(m=>m.queryTask?.parentId===parent.id).map(m=>m.queryTask.receipt.state),expected);
	}
	assert.ok(!gated.records.some(record=>record.projectId===b && record.revision===2 && record.copy));
	const valid=compound(edit("乙稿开场","乙稿新版"));await send(valid);
	await page.locator('[data-role="assistant"]').filter({hasText:/1\. 已完成[\s\S]+2\. 已完成/}).last().waitFor();
	const final=await state(page,a);
	if (viewer) {
		const otherField = viewer.getByLabel("给剪辑 Agent 发消息");
		const card = viewer.locator('[data-project-id="'+a+'"]').getByRole("button",{name:"查看视频 V1"}).last();
		await card.waitFor();
		holdViewerRequest = true;
		await otherField.fill(viewQuery); await otherField.press("Enter");
		await reached(queryStarted, "查看乙项目开始执行");
		const opens = viewer.context().waitForEvent("page");
		await card.click();
		const preview = await opens;
		await preview.getByRole("dialog",{name:/视频 V1/}).waitFor();
		assert.equal(new URL(preview.url()).pathname,"/editor/" + a);
		assert.equal(new URL(preview.url()).searchParams.get("videoTask"),final.run.taskId);
		assert.equal(new URL(viewer.url()).pathname,"/editor/" + b);
		continueQuery.resolve();
		for (const tab of [page,viewer,preview]) {
			await tab.waitForFunction(query => {
				const last = Array.from(document.querySelectorAll('[data-role="user"]')).findLast(row => row.textContent.trim() === query);
				return last?.nextElementSibling?.getAttribute("data-state") === "done";
			},viewQuery);
		}
		await preview.close(); await viewer.close();
	}
	assert.equal(final.versions.length,1);assert.equal(final.run.track.writes.length,8);
	assert.deepEqual(final.run.track.writes.slice(0,7),prior.run.track.writes);
	assert.deepEqual(final.scene.tracks.main.elements.slice(0,7),prior.scene.tracks.main.elements);
	assert.equal(final.run.conversationTurns.at(-1).rawText,valid);
	console.log(JSON.stringify({A:a,B:b,operation:final.run.operationId,task:final.run.taskId,
		separateProjectAndVersionViews:switchViews,writtenBefore:7,writtenAfter:8,clueMessage:after.run.conversationTurns.at(-1).messageId,
		revision:after.run.prepared.segments[7].criteriaRevision,dependencyStates:[["failed","blocked"],["waiting","waiting"],["succeeded","succeeded"]],
		videoRevision:final.versions[0].revision}));
}
try {await Promise.race([verify(),failed.promise]);}
catch(error) {console.error((await page.locator("body").innerText()).slice(-4200));throw error;}
finally {await browser.close();}
