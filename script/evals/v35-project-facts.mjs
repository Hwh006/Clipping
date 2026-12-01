// Run against a disposable workbench profile containing the specified saved test cut.
// All conversations are sent through the visible composer; no model or tool traffic is intercepted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { openFixtureWorkbench } from "./v35-fixture-browser.mjs";
import { goldenLines, seedProjectCase } from "./v35-project-fixture.mjs";
import { appendFile } from "node:fs/promises";

const { OPENCUT_AD_ORIGIN: server, OPENCUT_FIXTURE_ORIGIN: origin, OPENCUT_TEST_PROFILE: profile, OPENCUT_FIXTURE_PROJECT: projectId,
	OPENCUT_TEST_CASE: testCase, OPENCUT_TEST_EVIDENCE: evidence } = process.env;
assert.equal(new URL(origin).hostname, "127.0.0.1");
assert.ok(profile && projectId && evidence);
const questions = {
	"OC-02": ["现在时间线上 3 秒放的是什么？V1 同一秒又是什么？"],
	"OC-03": ["找到讲弹簧助力的地方", "它用了哪条原片？为什么选这个镜头？"],
	"OC-04": ["把讲剪食材更好用的那段换成产品特写。", "靠近结尾的那段"],
};
const script = questions[testCase];
assert.ok(script);
const { page, context, close } = await openFixtureWorkbench({ server, original:origin, sourceProfile:profile });
const log = value => appendFile(evidence, JSON.stringify({ at: Date.now(), ...value }) + "\n");
page.setDefaultTimeout(60000);
await page.routeWebSocket(/\/_next\/[^?]*hmr/u, () => {});
let taskId = process.env.OPENCUT_EXPECTED_TASK;
async function snapshot(chatId) {
	return page.evaluate(async ({id,taskId,chatId}) => {
		async function get(dbName, storeName, key) {
			const db = await new Promise((ok, no) => {
				const req = indexedDB.open(dbName);
				req.onsuccess = () => ok(req.result);
				req.onerror = () => no(req.error);
			});
			try {
				return await new Promise((ok, no) => {
					const store = db.transaction(storeName).objectStore(storeName);
					const req = key ? store.get(key) : store.getAll();
					req.onsuccess = () => ok(req.result);
					req.onerror = () => no(req.error);
				});
			} finally { db.close(); }
		}
		const chats = chatId ? [await get("opencut-ad-conversations","chats",chatId)] : await get("opencut-ad-conversations","chats");
		const active = chats.filter(Boolean).flatMap(c => c.messages.filter(m => m.projectTurn?.projectId === id).map(m =>
			({ chatId:c.id,messageId:m.id,role:m.role,state:m.state,summary:m.text,
				turn:m.projectTurn }))).slice(-5);
		if (chatId) return { chats: active };
		const records = await get("opencut-ad-storyboards", "storyboardWrites");
		const saves = records.filter(v => v.format === "semantic-cut-v1" && v.arrangement.projectId === id && (!taskId || v.arrangement.taskId===taskId)).sort((a,b) => a.number-b.number);
		const p = await get("video-editor-projects", "projects", id);
		const live = p.scenes.find(s => s.id === p.currentSceneId);
		return { projectId:id,live:{sceneId:live?.id,pictures:live?.tracks.main.elements.map(el => ({
			id:el.id,name:el.name,mediaId:el.mediaId,start:el.startTime,trimStart:el.trimStart,duration:el.duration }))},
			chats:active, saves:saves.map(v => ({ number:v.number, revision:v.revision,operationId:v.operationId,
				taskId:v.arrangement.taskId,copy:v.arrangement.copy.text,segments:v.arrangement.segments.map(s =>
					({id:s.id,text:s.text,timeline:s.timeline,targets:s.targets,pictures:v.segmentElements.find(r=>r.segmentId===s.id)?.pictures,
						sources:s.selection.pictures.map(p => ({ name:p.source.sourceName, reason:p.reason }))}))})) };
	}, {id:projectId,taskId,chatId});
}
try {
	await page.goto(origin + "/editor/" + projectId, {waitUntil:"domcontentloaded"});
	await page.getByLabel("给剪辑 Agent 发消息").waitFor({timeout:120000});
	const settings=await page.evaluate(()=>fetch("/api/ai-settings").then(r=>r.json()));
	const stamp=await page.evaluate(()=>navigator.userAgent);
	await log({case:testCase,phase:"environment",commit:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
		provider:settings.settings?.provider??settings.provider,chatModel:settings.settings?.chatModel??settings.chatModel,
		mediaModel:settings.settings?.mediaModel??settings.mediaModel,browser:context.browser()?.version()??stamp});
	if (process.env.OPENCUT_SEED_LIBRARY) {
		const seeded = await seedProjectCase(page,{ projectId,dbPath:process.env.OPENCUT_SEED_LIBRARY,
			lines:testCase==="OC-04"?goldenLines:goldenLines.slice(0,2) });
		taskId=seeded.taskId;
		await log({case:testCase,phase:"seeded",seeded});
	}
	if (testCase === "OC-02") {
		const before = await snapshot();
		const targetTrack = page.getByRole("button", {name: "选择轨道「Main Track」"}).locator("..");
		const target = targetTrack.locator(".absolute.top-0.select-none").filter({hasText:"IMG_5073..MP4"}).first();
		const thumb = page.getByRole("button",{name:"将IMG_5647.MP4添加到时间线",exact:true}).last()
			.locator("xpath=ancestor::*[@draggable='true'][1]");
		await thumb.dragTo(target, {timeout:30000});
		for(let i=0;i<25;i++) {
			const check=await snapshot();
			if(check.live.pictures.some(p=>p.start<=360000 && p.start+p.duration>360000 && p.name.includes("IMG_5647"))) break;
			await page.waitForTimeout(400);
		}
		const edited = await snapshot();
		assert.deepEqual(edited.saves, before.saves);
		await log({case:testCase,phase:"manual-ui-drag",before:before.live,after:edited.live});
	}
	const base = await snapshot();
	await log({case:testCase,phase:"baseline",baseline:base});
	const original = base.saves.at(-1);
	const copy = ["它在开合结构上做了弹簧助力的","这样剪食材的时候就轻松多了不用反复使劲捏",
		"处理鸡肉、鱼蟹这些食材也更顺手","最聪明的是它还做了自磨刃设计"].slice(0,testCase==="OC-04"?4:2);
	assert.ok(original);
	assert.equal(original.copy.trim(), copy.join("\n"));
	assert.deepEqual(original.segments.map(s=>s.text.trim()),copy);
	if(testCase==="OC-02") {
		const segment = original.segments.find(s=>s.timeline.startSec<=3 && s.timeline.endSec>3);
		assert.ok(segment.sources.some(s=>s.name==="IMG_5073..MP4"));
		assert.ok(base.live.pictures.some(p=>p.start<=360000 && p.start+p.duration>360000 && p.name.includes("IMG_5647")));
	}
	const field=page.getByLabel("给剪辑 Agent 发消息");
	for(const [index,message] of script.entries()) {
		const receipts = [];
		const listener = req => {
			if (new URL(req.url()).pathname!=="/api/ad-runtime/pi" || req.method()!=="PUT") return;
			const data=req.postDataJSON();
			receipts.push({ requestId:data.requestId, status:data.status, context:data.context, value:data.value,
				bytes:new TextEncoder().encode(JSON.stringify(data.value)).length });
		};
		page.on("request",listener);
		await field.fill(message);
		const start=Date.now();
		const request=page.waitForRequest(r=>new URL(r.url()).pathname==="/api/ad-runtime/pi" &&
			r.method()==="POST" && r.postDataJSON().kind==="project" && r.postDataJSON().message===message,{timeout:90000});
		await page.getByRole("button",{name:"发送消息",exact:true}).click();
		const identity=(await request).postDataJSON().context;
		await log({case:testCase,phase:"sent",message,identity});
		let after, saved;
		const deadline=start+240000;
		do {
			await page.waitForTimeout(650);
			const batch=await snapshot(identity.conversationId);
			saved=batch.chats.find(c=>c.messageId===identity.runId || c.turn?.receipts?.some(r=>receipts.some(x=>x.value?.callId===r.callId)));
			if(saved?.state==="done" && saved.summary && !/^(正在|在读取|已接收)/u.test(saved.summary)) break;
			if(saved?.state==="error" || saved?.state==="stopped") break;
		}while(Date.now()<deadline);
		after=await snapshot();
		const answer = await page.locator('[data-role="assistant"]').last().innerText();
		const tools=(saved?.turn?.receipts??[]).map(r=>({ ...r, inputScope:receipts.find(x=>x.value?.callId===r.callId)?.context,
			args:receipts.find(x=>x.value?.callId===r.callId)?.value??{} }));
		await log({case:testCase,phase:"turn",message,identity,tools,receipts,answer,elapsedMs:Date.now()-start,after});
		page.off("request",listener);
		console.log(testCase,index+1,tools.map(t=>t.name).join(", "),answer);
		assert.ok(tools.length);
		if(testCase!=="OC-04" || index===0) {
			assert.deepEqual(after.saves,base.saves);
			assert.deepEqual(after.live,base.live);
		}
		if(testCase==="OC-03" && index===0) assert.ok(answer.includes(copy[0]));
		if(testCase==="OC-03" && index===1) {
			assert.ok(original.segments[0].sources.some(s=>answer.includes(s.name)));
			assert.ok(tools.some(t=>t.name==="project_read" && ["decisions","frames"].includes(t.args.field)));
		}
		if(testCase==="OC-02") {
			assert.ok(["IMG_5647.MP4","IMG_5073..MP4"].every(s=>answer.includes(s)));
			assert.ok(tools.some(t=>t.args.kind==="working_track"));
		}
		if(testCase==="OC-04" && index===0) assert.ok(copy.slice(1,3).every(s=>answer.includes(s)));
		if(testCase==="OC-04" && index===1) {
			assert.equal(after.saves.length,base.saves.length+1);
			const last=after.saves.at(-1);
			assert.deepEqual(last.segments.filter((_,i)=>i!==2).map(s=>s.pictures),original.segments.filter((_,i)=>i!==2).map(s=>s.pictures));
			assert.notDeepEqual(last.segments[2].pictures,original.segments[2].pictures);
		}
	}
} finally { await close(); }
