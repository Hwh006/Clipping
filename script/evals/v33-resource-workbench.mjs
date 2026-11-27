// Drive a fresh browser project. The chat, resource dispatch, receipts and editor storage are real.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3173";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage();
	await page.routeWebSocket("**/_next/webpack-hmr*", () => {});
	page.setDefaultTimeout(35_000);
	await page.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const assets = ["甲.mp4", "乙.mp4", "待解析.mp4", "清理中.mp4"].map((filename, i) => ({ assetId: "asset-" + i, filename, segments: [], mediaKind: "video",
		status: i === 2 ? "queued" : "completed", boundSkuId: "sku", publishedRunId: i === 2 ? null : "published", bindingRevision: 1, mediaRef: "a" + i }));
	const deleted = [];
	const queries = [];
	await page.route("**/fixture-*.jpg", r => r.fulfill({ contentType: "image/png",
		body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XwXkAAAAASUVORK5CYII=", "base64") }));
	await page.route("**/api/ai-settings", r => r.fulfill({json:r.request().method() === "POST" ? { token: "fixture" } :
		{ provider: "codex", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: null }}));
	await page.route("**/api/ad-runtime/**", r => r.fulfill({ status: 409, json: {available:false,error:"此素材用例仅使用本地固定回包。"} }));
	await page.route("**/api/ad-runtime/query-rewrite", r => {
		const q = r.request().postDataJSON().query;
		return r.fulfill({json:{ original_query:q,rewritten_query:q,need_clarification:false,clarification_question:null }});
	});
	await page.route("**/api/ad-runtime/intent", r => {
		const q = r.request().postDataJSON().original_query;
		return r.fulfill({json:{status:"recognized",tasks:[{query_task_id:"q",intent:q.includes("删除") ? "asset_delete" : "asset_query",
			user_request:q,rewritten_request:q}],execution_order:["q"],relations:[],response_constraints:[],clarification_question:null}});
	});
	await page.route("**/api/ad-library/**", r => {
		const url = new URL(r.request().url()), name = url.pathname.split("/").at(-1);
		const payload = r.request().method() === "POST" ? r.request().postDataJSON() : {};
		if (name === "catalog") return r.fulfill({json:{products:[{id:"p",name:"商品",skus:[{id:"sku",name:"样品"}]}],clips:[]}});
		if (name === "asset_usage_get") return r.fulfill({json:{assetId:payload.assetId,exists:assets.some(a=>a.assetId===payload.assetId),cleanupPending:payload.assetId==="asset-3" && deleted.includes("asset-3")}});
		if (name === "asset_get") return r.fulfill({json:assets.find(a=>a.assetId===payload.assetId)});
		if (name === "clip_search") {
			assert.deepEqual(payload.assetIds,["asset-0"]);
			assert.equal(payload.verifyVisual,true);
			queries.push(payload);
			return r.fulfill({json:{projectId:url.searchParams.get("projectId"),skuId:"sku",status:"selected",assetId:"asset-0",publishedRunId:"published",
				sourceUrl:"/fixture.mov",sourceIn:1.5,sourceOut:3.5,reason:"物体在两帧间分开。",evidence:[{frameAtSec:1.5,frameRef:"/fixture-first.jpg"},
					{frameAtSec:3,frameRef:"/fixture-result.jpg"}]}});
		}
		if (name === "deleteLibraryAssets") {
			for (const id of payload.assetIds) {
				assert.ok(!deleted.includes(id));
				const i = assets.findIndex(a=>a.assetId===id);
				assert.ok(i >= 0);
				deleted.push(id); assets.splice(i,1);
			}
			return r.fulfill({json:{assetIds:payload.assetIds}});
		}
		return r.fulfill({json:name === "listProducts" ? [] : {assets}});
	});
	await page.goto(origin+"/projects", {waitUntil:"domcontentloaded"});
	await page.getByRole("button",{name:"创建第一个项目"}).click();
	await page.waitForURL("**/editor/**");
	const input = page.getByLabel("给剪辑 Agent 发消息");
	const send = async (q, expected) => { await input.fill(q); await input.press("Enter"); try { await page.getByText(expected).last().waitFor(); }
		catch (error) { throw new Error(q + "\n" + (await page.locator("body").innerText()).slice(-1500), {cause:error}); } };
	await send("查询「不存在.mp4」的状态", /未找到指定原片/);
	assert.equal(queries.length,0);
	await send("查看甲.mp4里物体分开的实际画面", /物体在两帧间分开/);
	assert.equal(queries.length,1);
	await page.getByRole("button",{name:"甲.mp4 实帧 3 秒"}).click();
	assert.equal(await page.getByRole("img",{name:"甲.mp4 实帧 3 秒"}).getAttribute("src"), "/fixture-result.jpg");
	await page.waitForFunction(() => document.querySelector(".ad-chat-preview img")?.naturalWidth > 0);
	await page.getByRole("button",{name:"关闭候选预览"}).click();
	assert.equal(deleted.length,0);
	await send("删除素材「甲.mp4」和「不存在.mp4」", /未找到素材「不存在.mp4」/);
	assert.equal(deleted.length,0);
	// Give one shared asset a real saved reference in a second project.
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	const sharedId = await page.evaluate(async templateId => {
		const open = (name, store) => new Promise((resolve, reject) => {
			const r = indexedDB.open(name, 1);
			r.onupgradeneeded = () => r.result.createObjectStore(store, {keyPath:"id"});
			r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
		});
		const projects = await open("video-editor-projects", "projects");
		const shared = crypto.randomUUID();
		await new Promise((resolve, reject) => {
			const tx = projects.transaction("projects", "readwrite"), store = tx.objectStore("projects"), read = store.get(templateId);
			read.onsuccess = () => {
				const doc = read.result;
				doc.id = shared; doc.metadata.id = shared; doc.metadata.name = "共享引用工程";
				doc.scenes[0].tracks.main.elements.push({ id:"clip-first", mediaId:"copy-A", type:"video", startTime:0, duration:1 });
				store.put(doc);
			};
			tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
		});
		const media = await open("video-editor-media-" + shared, "media-metadata");
		await new Promise((resolve,reject) => {
			const tx = media.transaction("media-metadata","readwrite");
			tx.objectStore("media-metadata").put({id:"copy-A",type:"video",name:"甲.mp4",adLibraryAssetId:"asset-0",size:0});
			tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
		});
		projects.close();media.close();
		return shared;
	}, projectId);
	const remove = "删除素材「甲.mp4」、「乙.mp4」和「待解析.mp4」";
	await send(remove, /共享引用工程 1 个时间轴片段/);
	assert.equal(deleted.length,0);
	const sharedProject = async (addRef = false) => page.evaluate(async ([id, add]) => {
		const db = await new Promise(resolve => { const r=indexedDB.open("video-editor-projects"); r.onsuccess=()=>resolve(r.result); });
		try {
			return await new Promise((resolve,reject) => {
				const tx=db.transaction("projects","readwrite"),store=tx.objectStore("projects"),r=store.get(id);
				let length;
				r.onsuccess=()=>{
					const doc = r.result, elements = doc.scenes[0].tracks.main.elements;
					if (add) { elements.push({...elements[0],id:"clip-second"}); store.put(doc); }
					length = elements.length;
				};
				tx.oncomplete=()=>resolve(length);tx.onabort=()=>reject(tx.error);
			});
		} finally {db.close();}
	}, [sharedId,addRef]);
	assert.equal(await sharedProject(true),2);
	await page.getByRole("button",{name:"确认删除",exact:true}).last().click();
	await page.getByText(/共享引用工程 2 个时间轴片段/).last().waitFor();
	assert.equal(deleted.length,0);
	await page.getByRole("button",{name:"确认删除",exact:true}).last().click();
	await page.getByText(/已删除素材「乙.mp4」/).last().waitFor();
	assert.equal(await sharedProject(),0);
	assert.deepEqual(deleted.sort(),["asset-0","asset-1"]);
	await page.getByText(/待解析.mp4 正在解析/).last().waitFor();
	await send("删除素材「清理中.mp4」", /索引已移除，素材库文件仍待清理/);
	const tables = await page.evaluate(async () => {
		if (!(await indexedDB.databases()).some(d=>d.name==="opencut-ad-storyboards")) return [];
		const db = await new Promise(resolve=>{const r=indexedDB.open("opencut-ad-storyboards");r.onsuccess=()=>resolve(r.result);});
		try {
			return await new Promise(resolve=>{const r=db.transaction("storyboardWrites").objectStore("storyboardWrites").getAllKeys();
				r.onsuccess=()=>resolve(r.result.map(k=>k[0]));});
		} finally {db.close();}
	});
	assert.ok(!tables.some(key=>["semantic-version","semantic-run","semantic-publication"].includes(key)));
	console.log(JSON.stringify({project:new URL(page.url()).pathname.split("/").at(-1),visualQueries:queries.length,
		frames:[1.5,3],crossProject:sharedId,reconfirmedReferences:2,deleted,cleanupPending:"asset-3",pending:assets.map(a=>a.filename),productionWrites:0}));
} finally { await browser.close(); }
