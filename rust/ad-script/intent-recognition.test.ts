import { expect, test } from "bun:test";
import { requestSkill } from "../../skills/registry.mjs";
import {
	intentOutputSchema,
	parseIntentPlan,
	parseIntentRecognition,
	productionIntent,
	recognizedIntent,
	recognizeIntentByRules,
} from "./intent-recognition";

test("改写后按规则识别同一制作意图，并保留原话中的原稿", () => {
	const rewritten = "制作一条瑞士力康磁吸厨房剪刀的广告";
	for (const colon of [":", "："]) {
		const original = "做一条瑞士力康磁吸厨房剪刀的广告，文案" + colon + "我觉得所有厨房剪刀都应该好好学一学\n这样剪食材就轻松多了";
		expect(recognizeIntentByRules(rewritten, [], original)).toEqual(
			recognizedIntent("script_generate", original, rewritten),
		);
	}
	for (const original of [
		"只看方案：做一条剪刀广告，文案：剪食材更省力",
		"新建一个项目，再做一条剪刀广告，文案：剪食材更省力",
		"文案：做一条厨房剪刀广告。",
		"继续上次那个",
	]) expect(recognizeIntentByRules(rewritten, [], original)).toBeUndefined();
});

test("明确的制作、项目、修改和只读请求走现有规则", () => {
	const copy = "用这段文案生成视频\n文案：我觉得这把剪刀很好用。";
	expect(recognizeIntentByRules(copy, [])).toEqual(recognizedIntent("script_generate", copy));
	expect(recognizeIntentByRules("文案：帮我生成视频。", [])?.intents[0]?.intent).toBe("fallback");
	expect(recognizeIntentByRules("切换到厨房演示项目", [{ id: "p", name: "厨房演示项目" }])?.intents[0]?.intent).toBe("fallback");
	expect(recognizeIntentByRules("新建一个叫试剪的项目", [])?.intents[0]?.intent).toBe("project_create");
	expect(recognizeIntentByRules("在当前项目再做一条广告", [])?.intents[0]?.intent).toBe("script_generate");
	expect(recognizeIntentByRules("回到 V2", [])?.intents[0]?.intent).toBe("script_adjust");
	expect(recognizeIntentByRules("这段用了哪条原片", [])?.intents[0]?.intent).toBe("fallback");
});

test("同义制作请求和复合请求交给模型，模型确认后沿用用户原话", () => {
	for (const message of [
		"我想做条剪刀广告",
		"帮我做一条 15 秒广告",
		"给瑞士力康磁吸厨房剪刀做一条广告，文案：剪食材更省力。",
	]) {
		expect(recognizeIntentByRules(message, [])).toBeUndefined();
		const result = parseIntentRecognition(recognizedIntent("script_generate", message), message);
		expect(productionIntent(message, result)).toBe(true);
	}

	const combined = "帮我做条剪刀广告，顺便找一下黑柄款素材";
	expect(recognizeIntentByRules(combined, [])).toBeUndefined();
	expect(recognizeIntentByRules("新建一个厨房剪刀项目，再用这段文案剪一条", [])).toBeUndefined();
	expect(parseIntentRecognition({
		status: "recognized",
		intents: [
			{ intent: "script_generate", user_request: "帮我做条剪刀广告" },
			{ intent: "fallback", user_request: "找一下黑柄款素材" },
		],
		clarification_question: null,
	}, combined).intents).toHaveLength(2);
	const explanationAndCut = "请解释粗剪是什么，顺便帮我做条剪刀广告";
	expect(recognizeIntentByRules(explanationAndCut, [])).toBeUndefined();
	expect(parseIntentRecognition({
		status: "recognized",
		intents: [
			{ intent: "script_generate", user_request: "帮我做条剪刀广告" },
			{ intent: "fallback", user_request: "请解释粗剪是什么" },
		],
		clarification_question: null,
	}, explanationAndCut).intents.map(({ intent }) => intent)).toEqual(["fallback", "script_generate"]);
});

test("澄清与无法识别分开，非法意图、虚构原话及禁止执行的输入不会开启制作", () => {
	const message = "拍剪刀广告怎么弄？";
	const clarification = {
		status: "needs_clarification",
		intents: [],
		clarification_question: "你想了解怎么制作，还是现在开始做这条视频？",
	};
	expect(parseIntentRecognition(clarification, message)).toEqual(clarification);
	expect(() => parseIntentRecognition({ ...clarification, clarification_question: null }, message)).toThrow();
	expect(() => parseIntentRecognition(recognizedIntent("script_generate", "虚构脚本"), message)).toThrow();
	expect(() => parseIntentRecognition({
		...recognizedIntent("script_generate", message),
		intents: [{ intent: "refund_apply", user_request: message }],
	}, message)).toThrow();
	for (const text of ["不要制作这条广告", "如何做一条剪刀广告", "只看方案，试试做条广告"]) {
		expect(productionIntent(text, recognizedIntent("script_generate", text))).toBe(false);
	}
});

test("规则把不确定和有关系或约束的任务交给模型", () => {
	const projects = [{ id: "a", name: "A项目" }, { id: "b", name: "B项目" }];
	for (const message of [
		"把这个处理一下",
		"A改一下XX，B改一下XX",
		"A项目把剪蟹镜头换成特写，B项目删掉最后一镜",
		"A项目第二镜字幕改成「用后冲洗」；B项目第三镜字幕改成「收纳方便」",
		"@A项目调整123@B项目调整456",
		"项目A调整123，项目B调整456。两个都将视频加速。",
		"新建项目 B 成功后在里面剪一条",
		"新建项目 B 并在里面剪一条",
		"查项目A的原片\n做一条视频",
		"找到清楚的剪鸡特写，就换掉第二镜",
		"第二镜换特写还是删掉，先给我比较一下",
		"查 V2 的原片，回复简短一点",
		"先看 V2 换片方案，暂不应用",
	]) {
		expect(recognizeIntentByRules(message, projects)).toBeUndefined();
	}
	expect(recognizeIntentByRules("新建项目2", projects)?.intents[0]?.intent).toBe("project_create");
	expect(recognizeIntentByRules("用项目 A 再剪一条广告", projects)?.intents[0]?.intent).not.toBe("project_create");
	expect(recognizeIntentByRules("回到 V2", projects, "回到上一版")).toBeUndefined();
	const navigation = "切换到A项目";
	const obsolete = { status: "recognized", intents: [{ intent: "project_switch", user_request: navigation }], clarification_question: null };
	expect(() => parseIntentRecognition(obsolete, navigation)).toThrow();
});

test("保留同类任务、共享要求和回复约束，默认按原话顺序", () => {
	const original = "A 调整 123，B 调整 456，两个都加速。回复简短一点";
	const raw = {
		status: "recognized",
		tasks: [
			{ query_task_id: "b", intent: "script_adjust", user_request: "B 调整 456", rewritten_request: "B 调整 456 并加速视频" },
			{ query_task_id: "a", intent: "script_adjust", user_request: "A 调整 123", rewritten_request: "A 调整 123 并加速视频" },
		],
		execution_order: ["b", "a"], relations: [], response_constraints: ["回复简短一点"], clarification_question: null,
	};
	const recognized = parseIntentRecognition(raw, original);
	expect(recognized.execution_order).toEqual(["a", "b"]);
	expect(recognized.intents.map(({ user_request }) => user_request)).toEqual(["A 调整 123", "B 调整 456"]);
	expect(recognized.tasks?.map(({ rewritten_request }) => rewritten_request)).toEqual([
		"A 调整 123 并加速视频", "B 调整 456 并加速视频",
	]);
	expect(recognized.response_constraints).toEqual(["回复简短一点"]);
	expect(parseIntentRecognition(recognized, original)).toEqual(recognized);
	expect(() => parseIntentPlan({ ...raw, execution_order: ["a", "a"] }, original)).toThrow();
	expect(() => parseIntentPlan({ ...raw, relations: [{ type: "ordered", from: "a", to: "missing" }] }, original)).toThrow();
	expect(() => parseIntentPlan({ ...raw, tasks: [{ ...raw.tasks[0], projectId: "invented" }, raw.tasks[1]] }, original)).toThrow();
	expect(() => parseIntentPlan({ ...raw, tasks: [{ ...raw.tasks[0], query_task_id: "constructor" }, raw.tasks[1]], execution_order: ["a", "constructor"] }, original)).toThrow();
});

test("创建依赖保留回执要求，冲突关系保留任务并进入澄清", () => {
	const original = "新建项目 B 成功后，在里面剪一条";
	const dependency = { type: "depends_on", from: "q1", to: "q2", condition: "q1 创建成功", use_result: "projectId" };
	const raw = {
		status: "recognized",
		tasks: [
			{ query_task_id: "q1", intent: "project_create", user_request: "新建项目 B 成功后", rewritten_request: "新建项目 B", execution_constraints: [] },
			{ query_task_id: "q2", intent: "script_generate", user_request: "在里面剪一条", rewritten_request: "在新建的项目 B 里剪一条", execution_constraints: [] },
		],
		execution_order: ["q2", "q1"], relations: [dependency], response_constraints: [], clarification_question: null,
	};
	expect(parseIntentPlan(raw, original)).toMatchObject({ execution_order: ["q1", "q2"], relations: [dependency] });
	const reverse = { type: "ordered", from: "q2", to: "q1" };
	const conflict = parseIntentPlan({ ...raw, relations: [dependency, reverse] }, original);
	expect(conflict).toMatchObject({ status: "needs_clarification", relations: [dependency, reverse] });
	expect(conflict.tasks).toHaveLength(2);
	expect(conflict.clarification_question).toContain("哪一项应该先执行");
});

test("条件、备选、待选操作和仅预览分别保留", () => {
	const message = "找到剪鸡特写就换，找不到保留原镜头；先给我比较第二镜换特写还是删掉，暂不应用";
	const task = (id: string, request: string) => ({
		query_task_id: id, intent: "script_adjust", user_request: request, rewritten_request: request,
	});
	const raw = {
		status: "recognized",
		tasks: [
			task("q1", "找到剪鸡特写就换"),
			task("q2", "找不到保留原镜头"),
			{ ...task("q3", "先给我比较第二镜换特写还是删掉，暂不应用"), intent: "fallback", execution_constraints: ["暂不应用"] },
			task("q4", "第二镜换特写"),
			task("q5", "删掉"),
		],
		execution_order: ["q1", "q2", "q3", "q4", "q5"],
		relations: [
			{ type: "conditional", from: null, to: "q1", condition: "找到剪鸡特写" },
			{ type: "fallback_branch", from: "q1", to: "q2", condition: "找不到剪鸡特写", decision_required: false },
			{ type: "exclusive", tasks: ["q4", "q5"], selected: null, mode: "compare" },
		],
		response_constraints: [], clarification_question: null,
	};
	const result = parseIntentPlan(raw, message);
	expect(result.relations).toEqual([
		{ type: "conditional", to: "q1", condition: "找到剪鸡特写" },
		raw.relations[1],
		{ type: "exclusive", tasks: ["q4", "q5"], mode: "compare" },
	]);
	expect(result.tasks[2].execution_constraints).toEqual(["暂不应用"]);
	expect(() => parseIntentPlan({
		...raw,
		relations: [...raw.relations.slice(0, 2), { ...raw.relations[2], selected: "q4" }],
	}, message)).toThrow();
});

test("识别入口包含全部意图边界，按名称只读对应承接动作", () => {
	const intents = intentOutputSchema.properties.tasks.items.properties.intent.enum;
	const skill = requestSkill("intent-recognition", intents);
	const base = skill.read();
	expect(base.resources).toEqual(["intent-catalog.md", "output.md"]);
	expect(base.body).not.toContain("```json");
	for (const name of intents) {
		const section = base.body.split(`## ${name} · `)[1].split(/\r?\n##? /)[0];
		for (const topic of ["意图描述", "相似问法", "意图边界"]) expect(section).toContain(topic);
		const id = "intent-actions.md#" + name;
		const selected = skill.read([id]);
		expect(selected.resources).toEqual([...base.resources, id]);
		const actions = selected.body.slice(base.body.length);
		expect(actions.match(/^## [a-z_]+\r?$/gm)?.map(line => line.trim())).toEqual(["## " + name]);
	}
	for (const boundary of ["参考 V2 重剪一版", "回到 V2", "先给我看 V2 第二镜怎么换，暂不应用", "查既有镜头来自哪条原片"])
		expect(base.body).toContain(boundary);
});

test("按需加载的意图示例保留原话，所有关系类型均能按完整工作台契约解析", () => {
	const schema = intentOutputSchema.properties;
	const skill = requestSkill("intent-recognition", schema.tasks.items.properties.intent.enum);
	const { body } = skill.read(["examples.md"]);
	const examples = [...body.matchAll(/^原话“([^”]+)”[^\n]*\r?\n\r?\n```json\r?\n([\s\S]+?)\r?\n```/gm)];
	expect(examples.length).toBe(body.match(/^```json/gm)?.length);
	const relations = new Set<string>();
	const statuses = new Set<string>();
	for (const [, original, json] of examples) {
		const raw = JSON.parse(json);
		const parsed = parseIntentPlan(raw, original);
		expect(parsed.status).toBe(raw.status);
		expect(parsed.execution_order).toEqual(raw.execution_order);
		for (const item of raw.tasks)
			expect(Object.keys(item).sort()).toEqual([...schema.tasks.items.required].sort());
		for (const relation of parsed.relations) relations.add(relation.type);
		statuses.add(parsed.status);
	}
	expect(statuses).toEqual(new Set(schema.status.enum));
	expect(relations).toEqual(new Set(schema.relations.items.anyOf.map(item => item.properties.type.enum[0])));
});

test("区分项目、原片、独立稿件及只读指引", () => {
	for (const [source, intent] of [
		["删除当前项目", "project_delete"], ["把当前项目改名为「厨房演示」", "project_rename"],
		["查一下厨房素材", "asset_query"], ["删除素材「kitchen.mp4」", "asset_delete"],
		["给这把剪刀写一段口播稿", "copy_generate"], ["优化这篇文案", "copy_adjust"],
	]) expect(recognizeIntentByRules(source, [])?.intents[0].intent).toBe(intent);
	for (const source of ["不要删除当前项目", "怎么删除素材", "文案：删除当前项目"])
		expect(recognizeIntentByRules(source, [])?.intents[0].intent ?? "").not.toMatch(/delete/);
});
