// Exercise the configured Query and intent models on isolated task facts; no timeline calls are issued.
import assert from "node:assert/strict";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3173";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const checkpoint = (projectId, number) => ({
	projectId, projectName:"项目" + projectId, taskId:"task-" + projectId, operationId:"make-" + projectId,
	messageId:"card-" + projectId, stage:"index-or-frames", reason:"该段查证暂停", copyRevision:2, written:number-1,
	segmentId:"s" + number, segmentText:"演示厨房剪刀处理食材", targetId:"cut-" + projectId,
	targetDescription:"剪开食材的实际画面", criteriaRevision:2,
});
async function post(path, payload) {
	const result = await fetch(origin + "/api/ad-runtime/" + path, {method:"POST", headers:{"Content-Type":"application/json"},
		body:JSON.stringify(payload), signal:AbortSignal.timeout(150_000)});
	const body = await result.json();
	assert.equal(result.status,200,body.error);
	return body;
}
const cases = [
	{query:"找一些剪鸡、剪鱼的画面", tasks:[checkpoint("A",8)], check(r) {
		const c = r.tasks[0].continuation;
		assert.equal(c.taskId,"task-A"); assert.equal(c.action,"add_search_clue");
		assert.deepEqual(new Set(c.terms),new Set(["剪鸡","剪鱼"]));
	}},
	...["找一些剪鸡、剪鱼的画面", "只在项目A找一些剪鸡、剪鱼的画面"].map((query, i) => ({
		query, sharedClue:true, tasks:[checkpoint("A",8),checkpoint("B",3)], check(r) {
			assert.deepEqual(r.tasks.map(t => t.continuation?.taskId).sort(), i ? ["task-A"] : ["task-A","task-B"]);
			for (const task of r.tasks) {
				const ref = task.continuation;
				assert.equal(ref.action,"add_search_clue");
				assert.equal(ref.operationId, "make-" + ref.taskId.slice(-1));
				assert.equal(ref.targetId, "cut-" + ref.taskId.slice(-1));
				assert.deepEqual(new Set(ref.terms),new Set(["剪鸡","剪鱼"]));
			}
		},
	})),
	{query:"继续", tasks:[checkpoint("A",8),checkpoint("B",3)], clarify:true},
	{query:"只查询素材库里剪鸡的画面，不要继续制作", tasks:[checkpoint("A",8)], check(r) {
		assert.equal(r.tasks[0].intent,"asset_query"); assert.ok(!r.tasks[0].continuation);
	}},
	{query:"用刚才那版稿，做两条独立视频", tasks:[], check(r) {
		assert.equal(r.tasks.filter(t=>t.intent==="script_generate" && !t.continuation).length,2);
	}},
];
const results = [];
for (const item of cases.filter(c => !process.argv.includes("--shared-clue") || c.sharedClue)) {
	const business_context = {pending_tasks:item.tasks, manuscripts:[{taskId:"copy-1",messageId:"draft-1",revision:1}]};
	const rewrite = await post("query-rewrite",{query:item.query,conversation_history:[],business_context});
	const intent = rewrite.need_clarification ? null : await post("intent",{original_query:item.query,rewritten_query:rewrite.rewritten_query,business_context});
	console.log(JSON.stringify({query:item.query,rewrite,intent}));
	if (item.clarify) assert.ok(rewrite.need_clarification || intent?.status==="needs_clarification");
	else {assert.equal(intent?.status,"recognized"); item.check(intent);}
	results.push(item.query);
}
console.log("通过 " + results.length + " 个真实模型路由用例。");
