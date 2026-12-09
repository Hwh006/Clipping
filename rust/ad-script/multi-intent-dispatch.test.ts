import { expect, test } from "bun:test";
import { dispatchIndependentTasks, intentDispatchGate, planIntentDispatch } from "./multi-intent-dispatch";
import type { IntentPlan, IntentRelation, QueryIntentTask } from "./intent-recognition";

const projects = [
	{ id: "prod-a", name: "项目A" },
	{ id: "prod-b", name: "项目B" },
];

function plan(tasks: QueryIntentTask[], relations: IntentRelation[] = [], order = tasks.map(({ query_task_id }) => query_task_id)): IntentPlan {
	return { status: "recognized", tasks, execution_order: order, relations, response_constraints: [], clarification_question: null };
}

function edit(id: string, original: string, rewritten = original): QueryIntentTask {
	return { query_task_id: id, intent: "script_adjust", user_request: original, rewritten_request: rewritten };
}

test("adjacent references bind by original offsets even when model labels are ambiguous", () => {
	const originalQuery = "@项目A调整123@项目B调整456";
	const planned = planIntentDispatch({
		plan: plan([
			edit("q1", "调整123", "调整 123，并将视频加速"),
			edit("q2", "@项目B调整456", "调整 V2 的 456，并将视频加速"),
		], [{ type: "ordered", from: "q2", to: "q1" }], ["q2", "q1"]),
		originalQuery,
		projectReferences: projects.map(({ id, name }) => ({
			projectId: id, projectName: name, start: originalQuery.indexOf("@" + name), end: originalQuery.indexOf("@" + name) + name.length + 1,
		})),
		projects: [...projects, { id: "other-a", name: "项目A" }],
		currentProjectId: "other-a",
	});
	expect(planned.map(({ project }) => project?.id)).toEqual(["prod-b", "prod-a"]);
	expect(planned[0]?.requestedVersion).toBe(2);
	expect(planned.map(({ rewritten_request }) => rewritten_request)).toEqual(["调整 V2 的 456，并将视频加速", "调整 123，并将视频加速"]);
});

test("project names with or without a gap keep their own scopes", () => {
	const first = "项目 A 调整 123";
	const second = "项目B调整456";
	const planned = planIntentDispatch({
		plan: plan([edit("q1", first), edit("q2", second)]),
		originalQuery: first + "，" + second, projectReferences: [], projects,
		currentProjectId: "prod-a",
	});
	expect(planned.map(({ project }) => project?.id)).toEqual(["prod-a", "prod-b"]);
});

test("a missing trusted project never silently resolves to a same-name or selected project", () => {
	const originalQuery = "@项目A调整123";
	const [task] = planIntentDispatch({
		plan: plan([edit("q1", originalQuery)]), originalQuery, projects, currentProjectId: "prod-b",
		projectReferences: [{ projectId: "deleted", projectName: "项目A", start: 0, end: "@项目A".length }],
	});
	expect(task.project).toBeUndefined();
	expect(task.unavailableProjectId).toBe("deleted");
	const missing = "项目 C 调整123";
	const [unnamed] = planIntentDispatch({
		plan: plan([edit("q1", missing, "项目B调整123")]), originalQuery: missing,
		projectReferences: [], projects, currentProjectId: "prod-b",
	});
	expect(unnamed.project).toBeUndefined();
	expect(unnamed.projectChoices).toEqual([]);
});

test("only the actual creation receipt binds the dependent task", () => {
	const relations: IntentRelation[] = [{ type: "depends_on", from: "q1", to: "q2", condition: "确认新建成功", use_result: "回执的 projectId" }];
	const [create, generate] = planIntentDispatch({
		plan: plan([
			{ ...edit("q1", "新建项目 B"), intent: "project_create" },
			{ ...edit("q2", "在里面剪一条", "在新建的项目 B 里剪一条"), intent: "script_generate" },
		], relations),
		originalQuery: "新建项目 B 成功后，在里面剪一条", projectReferences: [], projects, currentProjectId: "prod-a",
	});
	expect(create.project).toBeUndefined();
	expect(generate.project).toBeUndefined();
	const taskId = "q2";
	expect(intentDispatchGate({ taskId, relations, receipts: {} }).state).toBe("waiting");
	expect(intentDispatchGate({ taskId, relations, receipts: { q1: { state: "failed" } } }).state).toBe("blocked");
	expect(intentDispatchGate({ taskId, relations, receipts: { q1: { state: "succeeded" } } }).state).toBe("blocked");
	expect(intentDispatchGate({ taskId, relations, receipts: { q1: { state: "succeeded", result: { projectId: "created" } } } }))
		.toEqual({ state: "ready", projectId: "created" });
});

test("order alone never waits for an earlier user answer or successful result", () => {
	const taskId = "q2";
	const relations: IntentRelation[] = [{ type: "ordered", from: "q1", to: "q2" }];
	expect(intentDispatchGate({ taskId, relations, receipts: {} }).state).toBe("ready");
	expect(intentDispatchGate({ taskId, relations, receipts: { q1: { state: "running" } } }).state).toBe("waiting");
	expect(intentDispatchGate({ taskId, relations, receipts: { q1: { state: "waiting" } } }).state).toBe("ready");
	expect(intentDispatchGate({ taskId, relations, receipts: { q1: { state: "failed" } } }).state).toBe("ready");
});

test("fallback requires a verified condition and comparisons park all unselected operations", () => {
	const relations: IntentRelation[] = [
		{ type: "conditional", from: "q1", to: "q2", condition: "找到剪鸡特写" },
		{ type: "fallback_branch", from: "q1", to: "q3", condition: "确实没有可用剪鸡特写" },
	];
	expect(intentDispatchGate({ taskId: "q3", relations, receipts: {} }).state).toBe("waiting");
	expect(intentDispatchGate({ taskId: "q3", relations, receipts: { q1: { state: "failed" } } }).state).toBe("blocked");
	const receipts = { q1: { state: "succeeded" as const, outcomes: { "找到剪鸡特写": false, "确实没有可用剪鸡特写": true } } };
	expect(intentDispatchGate({ taskId: "q2", relations, receipts }).state).toBe("skipped");
	expect(intentDispatchGate({ taskId: "q3", relations, receipts }).state).toBe("ready");
	const exclusive: IntentRelation = { type: "exclusive", tasks: ["replace", "remove"], mode: "compare" };
	expect(intentDispatchGate({ taskId: "compare", relations: [exclusive], receipts: {} }).state).toBe("ready");
	expect(intentDispatchGate({ taskId: "replace", relations: [exclusive], receipts: {} }).state).toBe("waiting");
	expect(intentDispatchGate({ taskId: "remove", relations: [{ ...exclusive, selected: "replace" }], receipts: {} }).state).toBe("skipped");
});

test("a dependent production takes the saved manuscript reference from a successful draft", () => {
	const relation: IntentRelation = { type: "depends_on", from: "draft", to: "cut", condition: "收到文案", use_result: "前项的 manuscriptRef" };
	const gate = (state: "succeeded" | "waiting", manuscriptRef?: string) => intentDispatchGate({
		taskId: "cut", relations: [relation], receipts: { draft: { state, result: { manuscriptRef } } },
	});
	expect(gate("waiting", "stale").state).toBe("waiting");
	expect(gate("succeeded").state).toBe("blocked");
	expect(gate("succeeded", "saved")).toEqual({ state: "ready", manuscriptRef: "saved" });
});

test("independent production starts while the other project is waiting, and a dependent waits for completion", async () => {
	let release!: () => void;
	let started!: () => void;
	const gate = new Promise<void>(resolve => {release = resolve});
	const second = new Promise<void>(resolve => {started = resolve});
	const log: string[] = [];
	const tasks = ["a","b","c"].map(id => ({query_task_id:id, intent:"script_generate" as const,
		user_request:id, rewritten_request:id, project:{id,name:id}}));
	const run = dispatchIndependentTasks(tasks, [{type:"depends_on",from:"a",to:"c",condition:"保存成功"}], async id => {
		log.push(id);
		if (id === "a") await gate;
		if (id === "b") started();
	});
	await second;
	expect(log).toEqual(["a","b"]);
	release();
	await run;
	expect(log).toEqual(["a","b","c"]);
});

test("editing and copy handoffs in different projects can finish independently", async () => {
	const first = Promise.withResolvers<void>();
	const tasks = [
		{ ...edit("edit-a", "调整甲"), project: projects[0] },
		{ ...edit("copy-b", "改写乙"), intent: "copy_adjust" as const, project: projects[1] },
		{ ...edit("edit-a-again", "再次调整甲"), project: projects[0] },
	];
	const started: string[] = [];
	const run = dispatchIndependentTasks(tasks, [], async id => {
		started.push(id);
		if (id === "edit-a") await first.promise;
	});
	try {
		await Promise.resolve();
		await Promise.resolve();
		expect(started).toEqual(["edit-a", "copy-b"]);
	} finally {
		first.resolve();
		await run;
	}
	expect(started).toEqual(["edit-a", "copy-b", "edit-a-again"]);
});

test("a project after an action verb takes precedence over the editor scope", () => {
	const clauses = ["先改项目乙的文案，把「乙稿开场」改成「乙稿失败」","改完继续项目甲"];
	const tasks = clauses.map((text,i) => ({query_task_id:String(i),intent:i?"script_generate" as const:"copy_adjust" as const,
		user_request:text,rewritten_request:text}));
	const planned = planIntentDispatch({plan:{tasks,execution_order:["0","1"],relations:[{type:"depends_on",from:"0",to:"1",condition:"改完"}],
		response_constraints:[],status:"recognized",clarification_question:null},originalQuery:clauses.join("，"),
		projects:[{id:"a",name:"项目甲"},{id:"b",name:"项目乙"}],currentProjectId:"a",projectReferences:[]});
	expect(planned.map(p => [p.project?.id,Boolean(p.implicitProject)])).toEqual([["b",false],["a",false]]);
});
