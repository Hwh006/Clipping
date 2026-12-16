import { expect, test } from "bun:test";
import { requestPath, understandRequest } from "../../../../../rust/ad-script/request-understanding";
import { projectTurnMessage } from "../../../../../rust/ad-script/turn-context";
import { piRequestSchema } from "./pi-workbench-contract";

const query = "把第二镜换成近景，先给我看方案";
const input = { query, conversation_history: [], business_context: { source_message_id: "m1" } };
const rewrite = { original_query: query, rewritten_query: query, need_clarification: false, clarification_question: null };
const intent = { status: "recognized", clarification_question: null,
	tasks: [{ query_task_id: "q1", intent: "script_adjust", user_request: query, rewritten_request: query,
		execution_constraints: ["先给我看方案"], continuation: null }],
	execution_order: ["q1"], relations: [], response_constraints: [] };
const context = { conversationId: "chat", runId: "m1", projectId: "project" };
const signal = new AbortController().signal;

test("only free requests enter N0, including free text after a project turn", () => {
	const ordinary = { dispatched: false, boundAnswer: false, confirmedProposal: false, projectTurn: true };
	expect(requestPath(ordinary)).toBe("understand");
	expect(requestPath({ ...ordinary, dispatched: true })).toBe("dispatched");
	expect(requestPath({ ...ordinary, boundAnswer: true })).toBe("bound-answer");
	expect(requestPath({ ...ordinary, confirmedProposal: true })).toBe("project-confirmation");
	expect(requestPath({ ...ordinary, confirmedProposal: true, projectTurn: false })).toBe("legacy-confirmation");
});

test("a project request gets one understanding handoff with unchanged constraints and one copy of the manuscript", async () => {
	const calls: string[] = [];
	const requestUnderstanding = await understandRequest(input, signal, async (stage, body) => {
		calls.push(stage);
		if (stage === "query-rewrite") return rewrite;
		expect(body).toEqual({ original_query: query, rewritten_query: query, business_context: input.business_context });
		return intent;
	}, async () => { calls.push("saved"); });
	expect(calls).toEqual(["query-rewrite", "saved", "intent"]);
	const request = { kind: "project", context, message: query, turn: { requestUnderstanding, constraints: ["preview"] } };
	const { turn } = piRequestSchema.parse(request);
	const text = projectTurnMessage(query, context.runId, turn!);
	const data = JSON.parse(text).turnContext;
	expect(data.requestUnderstanding.intent.tasks[0].execution_constraints).toEqual(["先给我看方案"]);
	expect(data.requestUnderstanding.intent.execution_order).toEqual(["q1"]);
	expect(data.constraints).toEqual(["preview"]);
	expect(text.split(query)).toHaveLength(2);
	expect(requestUnderstanding.rewrite.original_query).toBe(query);
	expect(piRequestSchema.safeParse({ ...request, actor: "editor" }).success).toBe(false);
	expect(piRequestSchema.safeParse({ ...request, message: "另一个请求" }).success).toBe(false);
});

test("rewrite ambiguity skips classification and intent ambiguity preserves the parts already understood", async () => {
	const uncertain = { ...rewrite, need_clarification: true, clarification_question: "哪个版本？" };
	const question = await understandRequest(input, signal, async stage => {
		expect(stage).toBe("query-rewrite");
		return uncertain;
	}, async () => {});
	expect(question.intent).toBeUndefined();
	const request = { kind: "project", message: query, context, turn: { requestUnderstanding: question } };
	expect(piRequestSchema.safeParse(request).success).toBe(true);
	expect(piRequestSchema.safeParse({ ...request, turn: { requestUnderstanding: { ...question, intent } } }).success).toBe(false);
	const supplemented = query + "\n本轮补充：V2";
	const clarification = await understandRequest({ ...input, query: supplemented }, signal, async stage =>
		stage === "query-rewrite" ? { ...rewrite, original_query: supplemented, rewritten_query: "V2 " + query } :
			{ ...intent, status: "needs_clarification", clarification_question: "还要调整字幕吗？" }, async () => {});
	expect(clarification.intent?.tasks[0].intent).toBe("script_adjust");
	expect(piRequestSchema.safeParse({ ...request, message: "V2", turn: { requestUnderstanding: clarification } }).success).toBe(true);
});

test("cancellation or broken N0 output cannot become a fallback task", async () => {
	const abort = new AbortController();
	await expect(understandRequest(input, abort.signal, async stage => {
		expect(stage).toBe("query-rewrite");
		return rewrite;
	}, async () => abort.abort(new Error("暂停")))).rejects.toThrow("暂停");
	await expect(understandRequest(input, signal, async stage =>
		stage === "query-rewrite" ? rewrite : {}, async () => {})).rejects.toThrow();
});
