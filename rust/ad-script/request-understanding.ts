import { parseIntentPlan, type IntentPlan } from "./intent-recognition";
import { parseQueryRewrite, type QueryRewriteInput, type QueryRewriteResult } from "./query-rewrite";

export type RequestUnderstanding = { rewrite: QueryRewriteResult; intent?: IntentPlan };
export type RequestStage = "query-rewrite" | "intent";

export function requestPath(event: {
	dispatched: boolean; boundAnswer: boolean; confirmedProposal: boolean; projectTurn: boolean;
}) {
	if (event.dispatched) return "dispatched";
	if (event.boundAnswer) return "bound-answer";
	if (event.confirmedProposal) return event.projectTurn ? "project-confirmation" : "legacy-confirmation";
	return "understand";
}

// This is a read-only handoff. Registration and authorization remain with
// the project agent and its tools, even for a fully recognized task graph.
export async function understandRequest(
	input: QueryRewriteInput, signal: AbortSignal,
	request: (stage: RequestStage, body: object) => Promise<unknown>,
	onRewrite: (rewrite: QueryRewriteResult) => Promise<void>,
): Promise<RequestUnderstanding> {
	signal.throwIfAborted();
	const rewrite = parseQueryRewrite(await request("query-rewrite", input), input.query);
	signal.throwIfAborted();
	await onRewrite(rewrite);
	signal.throwIfAborted();
	if (rewrite.need_clarification) return { rewrite };
	const raw = await request("intent", {
		original_query: input.query, rewritten_query: rewrite.rewritten_query,
		business_context: input.business_context,
	});
	signal.throwIfAborted();
	return { rewrite, intent: parseIntentPlan(raw, input.query) };
}

export function validateUnderstanding(value: { rewrite: unknown; intent?: unknown }): RequestUnderstanding {
	const original = (value.rewrite as Partial<QueryRewriteResult> | null)?.original_query;
	if (typeof original !== "string" || !original.length || original.length > 66000)
		throw new Error("请求理解缺少有效的原话。");
	const rewrite = parseQueryRewrite(value.rewrite, original);
	if (!rewrite.need_clarification) return { rewrite, intent: parseIntentPlan(value.intent, original) };
	if (value.intent !== undefined) throw new Error("改写待澄清时不能附带推测的意图。");
	return { rewrite };
}
