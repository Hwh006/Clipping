import { expect, test } from "bun:test";
import { parseQueryRewrite, recentQueryTurns, resumeQuery } from "./query-rewrite";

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
