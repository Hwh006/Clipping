import { expect, test } from "bun:test";
import { requestSkill } from "../../skills/registry.mjs";
import { parseQueryRewrite, recentQueryTurns, resumeQuery } from "./query-rewrite";

test("改写入口只带输出规范，按需示例符合工作台澄清、补充和原稿保留契约", () => {
	const skill = requestSkill("query-rewrite");
	const base = skill.read();
	expect(base.resources).toEqual(["output.md"]);
	expect(base.body).not.toContain("```json");
	const { body } = skill.read(["examples.md"]);
	const examples = [...body.matchAll(/^```json\r?\n([\s\S]+?)\r?\n```/gm)].map(([, json]) => {
		const raw = JSON.parse(json);
		const parsed = parseQueryRewrite(raw, raw.original_query);
		expect(parsed).toEqual(raw);
		return parsed;
	});
	expect(examples.some(row => row.need_clarification)).toBe(true);
	expect(examples.some(row => row.original_query === resumeQuery("换掉第二镜，先看方案。", "夏季项目") &&
		!row.need_clarification && row.rewritten_query.includes("暂不应用"))).toBe(true);
	expect(examples.some(row => row.rewritten_query.includes("文案：删除旧项目。\n  今日 39.90 元！"))).toBe(true);
});

test("reads the most recent five turns in order, including cross-project and delayed replies", () => {
	expect(recentQueryTurns([])).toEqual([]);
	const messages = Array.from({ length: 7 }, (_, i) => [
		{ id: "u" + i, role: "user" as const, state: "done", text: "请求" + i },
		{ id: "a" + i, role: "assistant" as const, state: "done", text: "答复" + i, sourceMessageId: "u" + i },
	]).flat();
	messages.push(
		{ id: "late", role: "assistant", state: "done", text: "跨项目结果", sourceMessageId: "u3" },
		{ id: "failure", role: "assistant", state: "error", text: "失败", sourceMessageId: "u6" },
	);
	const history = recentQueryTurns(messages);
	expect(history.map(({ user }) => user)).toEqual(["请求2", "请求3", "请求4", "请求5", "请求6"]);
	expect(history[1].assistant).toEqual(["答复3", "跨项目结果"]);
	expect(history.at(-1)?.assistant).toEqual(["答复6"]);
});

test("keeps the original request in clarification and rejects invalid model output", () => {
	const original = "把这个视频的 V2 调整成剪鸡";
	const question = "要修改上文的项目 A，还是当前打开的项目 B？";
	const result = { original_query: original, rewritten_query: original,
		need_clarification: true, clarification_question: question };
	expect(parseQueryRewrite(result, original)).toEqual(result);
	const resumed = resumeQuery(original, "项目 B");
	expect(resumed).toBe(original + "\n本轮补充：项目 B");
	const ready = { original_query: resumed, rewritten_query: "把项目 B 的 V2 调整成剪鸡",
		need_clarification: false, clarification_question: null };
	expect(parseQueryRewrite(ready, resumed)).toEqual(ready);
	for (const invalid of [
		{ ...result, original_query: "改了原话" },
		{ ...result, rewritten_query: " " },
		{ ...result, need_clarification: "true" },
		{ ...result, clarification_question: null },
		{ ...result, need_clarification: false },
	]) expect(() => parseQueryRewrite(invalid, original)).toThrow();
});

test("rejects rewrite output that alters the adopted copy", () => {
	const original_query = "按这个稿剪条广告。文案：「不锈钢剪刀，切割省力。」";
	const result = { original_query, rewritten_query: "剪广告。文案：「剪刀切割很省力。」",
		need_clarification: false, clarification_question: null };
	expect(() => parseQueryRewrite(result, original_query)).toThrow();
	expect(parseQueryRewrite({ ...result, rewritten_query: original_query }, original_query).original_query).toBe(original_query);
});

test("a continuation keeps the verified target and uses its current criteria revision", async () => {
	const { bindTaskContinuation, supplementTarget } = await import("./task-continuation");
	const cp = { projectId: "a", projectName: "A", taskId: "t", operationId: "o", messageId: "card", stage: "paused",
		reason: "查证暂停", copyRevision: 2, written: 7, segmentId: "s8", targetId: "g8", criteriaRevision: 3 };
	const task = { query_task_id: "1", intent: "script_generate" as const, user_request: "找剪鸡和剪鱼", rewritten_request: "补充查片方向",
		continuation: { taskId: "t", operationId: "o", action: "add_search_clue" as const, targetId: "g8", terms: ["剪鸡","剪鱼"] } };
	expect(bindTaskContinuation(task, [cp], ["a"])).toEqual(cp);
	expect(() => bindTaskContinuation(task, [cp], ["b"])).toThrow();
	expect(() => bindTaskContinuation(task, [{ ...cp, targetId: "g9" }], [])).toThrow();
	const segment = {id:"s8", criteriaRevision:3, text:"处理食材", range:{start:0,end:4},meaning:"剪切演示",
		targets:[{id:"g8",description:"剪切全程",level:"must" as const,tags:["使用演示"]}]};
	const turn = {messageId:"answer", rawText:task.user_request, intent:task.intent, checkpoint:cp, action:task.continuation.action, terms:task.continuation.terms};
	const next = supplementTarget(segment, turn);
	expect(next.targets).toEqual(segment.targets);
	expect(next.criteriaRevision).toBe(4);
	expect(supplementTarget(next, turn)).toEqual(next);
	expect(supplementTarget(next, {...turn,messageId:"late"})).toMatchObject({
		criteriaRevision:5, searchClues:[{messageId:"answer",previousRevision:3},{messageId:"late",previousRevision:4}],
	});
	expect(() => supplementTarget({ ...next, id:"s9" }, {...turn,messageId:"late"})).toThrow();
});
