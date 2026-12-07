// Invoked by v33-parallel-workbench.mjs --shared-clue. Model decisions are deterministic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixedSelection, state } from "./v33-production-workbench.mjs";

export async function verifySharedClue({ page, route, json, send, chatFor, startVideos, evidenceDir, catalog }) {
	const raw = "找一些剪鸡、剪鱼的画面";
	const qualified = "只在项目甲" + raw;
	const commands = new Map(), scopedRequests = [], results = [], checkpoints = new Map();
	const arrived = new Set(), bothSearching = Promise.withResolvers();
	let a, b;
	const assistant = page.locator('[data-role="assistant"]');
	await route("**/api/ad-runtime/query-rewrite", r => {
		const { query, business_context } = r.request().postDataJSON();
		if (!query.includes(raw)) return r.fallback();
		const pending = business_context.pending_tasks;
		assert.equal(pending.length, 2);
		for (const row of pending) {
			assert.equal(row.segmentId, "segment-8"); assert.equal(row.written, 7);
			checkpoints.set(row.projectId, row);
		}
		return json(r, { original_query: query, rewritten_query: query, need_clarification: false, clarification_question: null });
	});
	await route("**/api/ad-runtime/intent", r => {
		const { original_query: q } = r.request().postDataJSON();
		if (!q.includes(raw)) return r.fallback();
		// For the explicitly qualified turn inject an extra, out-of-scope B reference.
		// The host must reject that child and still process the authorized one.
		const tasks = [a, b].map((id, i) => {
			const { taskId, operationId, targetId } = checkpoints.get(id);
			return { query_task_id: "c" + i, intent: "script_generate", user_request: raw, rewritten_request: raw,
				continuation:{taskId, operationId, targetId, action:"add_search_clue", terms:["剪鸡","剪鱼"]} };
		});
		return json(r,{status:"recognized",tasks,execution_order:tasks.map(t=>t.query_task_id),relations:[],response_constraints:[],clarification_question:null});
	});
	await route("**/api/ad-runtime/pi/segment", async r => {
		const {projectId,input}=r.request().postDataJSON();
		const last = input.segment.searchClues?.at(-1);
		if (last) {
			const cp = checkpoints.get(projectId);
			assert.equal(cp.taskId,input.taskId);
			assert.equal(cp.segmentId,input.segment.id);
			assert.equal(cp.targetId,last.targetId);
			assert.equal(input.segment.targets.find(t=>t.id===last.targetId).description,cp.targetDescription);
			assert.deepEqual(last.terms,["剪鸡","剪鱼"]);
			const record={projectId,taskId:input.taskId,targetId:last.targetId,terms:last.terms,messageId:last.messageId,
				criteriaRevision:input.segment.criteriaRevision};
			scopedRequests.push(record);
			if (scopedRequests.length > 1) {
				arrived.add(projectId);
				if (arrived.size === 2) bothSearching.resolve();
				await bothSearching.promise;
			}
			if (projectId === b || scopedRequests.length === 1)
				return r.fulfill({status:503,json:{error:"此项目的取帧服务暂时失败，请从原目标续查。"}});
		}
		const picked=await fixedSelection(input,projectId,false,catalog);
		if (last) picked.selection.searches[0].terms.push(...last.terms);
		return json(r,picked);
	});
	await route("**/api/ad-runtime/pi", async r => {
		if (r.request().method()==="GET") return json(r,{enabled:true,productionEnabled:true});
		const x=r.request().postDataJSON();
		if (r.request().method()==="PUT") {
			const cmd=commands.get(x.requestId);
			results.push({projectId:x.context.projectId, taskId:x.context.taskId, tool:cmd.name, turn:cmd.turn, status:x.status});
			return r.fulfill({status:204});
		}
		const turn=JSON.parse(x.message).conversationTurn;
		const sequence=[];
		const search=["select_semantic_segment","search"], write=["timeline_write_segment","write"];
		if (!turn) {
			sequence.push(["manuscript_adopt","adopt"],["analyze_manuscript","analyze"]);
			for(let i=0;i<7;i++) sequence.push(search,write);
		} else {
			assert.equal(x.context.taskId,turn.checkpoint.taskId);
			assert.equal(x.context.projectId,turn.checkpoint.projectId);
			assert.equal(turn.action,"add_search_clue");
			sequence.push(search);
			if(x.context.projectId === a && turn.rawText===raw)
				sequence.push(write,search,write,["timeline_save","save"],["timeline_get","verify"]);
		}
		const token=randomUUID();
		const frames=sequence.map(([name,stage])=>{
			const cmd={type:"tool",requestId:randomUUID(),callId:randomUUID(),token,context:x.context,name,stage,args:{}};
			commands.set(cmd.requestId,{...cmd,turn:turn?.rawText}); return cmd;
		});
		return r.fulfill({contentType:"application/x-ndjson",body:[...frames,{type:"done",reason:"no-progress",text:"",calls:frames.length}].map(f=>JSON.stringify(f)+"\n").join("")});
	});
	[a,b]=await startVideos();
	await assistant.filter({hasText:/制作已暂停，已写入 7 段/}).nth(1).waitFor({timeout:90000});
	const get = () => Promise.all([state(page,a),state(page,b)]);
	const initial=await get();
	assert.equal(initial[0].run.chatId,initial[1].run.chatId);
	const chatId=initial[0].run.chatId;
	async function children(text) {
		const chat=await chatFor(chatId), parent=chat.messages.find(m=>m.role==="user" && m.text===text);
		return chat.messages.filter(m=>m.queryTask?.parentId===parent.id);
	}
	await send(qualified);
	await assistant.filter({hasText:/1\. 待处理[\s\S]+2\. 失败/}).last().waitFor();
	const first=await children(qualified);
	assert.deepEqual(first.map(m=>m.queryTask.receipt.state),["waiting","failed"]);
	assert.match(first[1].text,/所指任务与当前项目/);
	assert.deepEqual(scopedRequests.map(s=>s.projectId),[a]);
	const afterOnly=await get();
	assert.deepEqual(afterOnly[1].run,initial[1].run);
	assert.deepEqual(afterOnly[1].scene.tracks,initial[1].scene.tracks);
	await send(raw);
	await assistant.filter({hasText:/1\. 已完成[\s\S]+2\. 待处理/}).last().waitFor();
	await page.reload({waitUntil:"domcontentloaded"});
	await assistant.filter({hasText:/1\. 已完成[\s\S]+2\. 待处理/}).last().waitFor();
	const shared=await children(raw), final=await get();
	assert.deepEqual(shared.map(m=>m.projectId),[a,b]);
	assert.deepEqual(shared.map(m=>m.queryTask.receipt.state),["succeeded","waiting"]);
	assert.equal(arrived.size,2);
	assert.equal(scopedRequests[1].messageId,scopedRequests[2].messageId);
	assert.equal(scopedRequests.length,3);
	for (const [i,run] of final.entries()) {
		assert.equal(run.run.taskId,initial[i].run.taskId);
		assert.equal(run.run.operationId,initial[i].run.operationId);
		assert.deepEqual(run.run.track.writes.slice(0,7),initial[i].run.track.writes);
		assert.deepEqual(run.scene.tracks.main.elements.slice(0,7),initial[i].scene.tracks.main.elements);
		assert.equal(run.run.conversationTurns.at(-1).rawText,raw);
	}
	assert.equal(final[0].versions.length,1); assert.equal(final[0].run.track.writes.length,9);
	assert.equal(final[1].versions.length,0); assert.equal(final[1].run.track.writes.length,7);
	assert.ok(results.some(r=>r.turn===raw && r.projectId===b && r.tool==="select_semantic_segment" && r.status==="retryable"));
	const summary={model:"固定回包",chatId,scopedRequests,sharedChildStates:shared.map(m=>m.queryTask.receipt.state),
		explicitChildStates:first.map(m=>m.queryTask.receipt.state), concurrentSearches:arrived.size, results:results.filter(r=>r.turn),
		projects:final.map(({run,versions})=>({projectId:run.projectId,taskId:run.taskId,operationId:run.operationId,
			writes:run.track.writes.length,priorWritesPreserved:7,versions:versions.map(v=>v.revision)}))};
	await writeFile(join(evidenceDir,"ac33-17-shared-clue.json"),JSON.stringify(summary,null,2)+"\n");
	console.log(JSON.stringify({evidenceDir,...summary}));
}
