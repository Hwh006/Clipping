import { intentOutputSchema, intentSystemPrompt } from "./intent-recognition";
import { queryRewriteOutputSchema, queryRewriteSystemPrompt } from "./query-rewrite";

type Registry = typeof import("../../skills/registry.mjs");
type Stage = "query-rewrite" | "intent-recognition";
type Completion = (request: { systemPrompt: string; outputSchema: object }) => Promise<unknown>;

// Both the CLI and the chat adapter support structured JSON. Keep the read
// operation separate from business results and expose no filesystem tools.
export async function runRequestSkill(
	stage: Stage, registry: Registry, signal: AbortSignal, complete: Completion,
) {
	signal.throwIfAborted();
	const query = stage === "query-rewrite";
	const source = registry.requestSkill(stage, intentOutputSchema.properties.tasks.items.properties.intent.enum);
	const base = source.read();
	const identity = query ? queryRewriteSystemPrompt : intentSystemPrompt;
	const readSchema = {
		type: "object", additionalProperties: false, required: ["rule_read"],
		properties: { rule_read: { type: "array", items: { type: "string", enum: source.available } } },
	};
	const request = await complete({
		systemPrompt: [
			identity, registry.modelSkillPrompt(base),
			"【本轮输出协议】宿主只提供一次批量选读。rule_read 是返回给宿主的 JSON 字段，不能调用外部工具。只选登记的 ID，不从输入拼接路径。可选 ID 为 " + source.available.join("、") + "。",
			query
				? '判断是否需要专项规则。简单请求直接返回 {"decision":四字段改写对象}。需要选读时只返回 {"decision":{"rule_read":["资源 ID"]}}，一次列全所需规则，读取后再交付改写。'
				: '本轮仅初判并选读，先不交付任务清单。返回 {"rule_read":["intent-actions.md#初判意图", ...]}，逐项列出各命中类别的承接规则，并按需加入关系、续接或示例。确实无法初判任何类别时可返回空数组。下一轮再交付识别结果。',
		].join("\n\n"),
		outputSchema: query ? {
			type: "object", additionalProperties: false, required: ["decision"],
			properties: { decision: { anyOf: [readSchema, queryRewriteOutputSchema] } },
		} : readSchema,
	});
	signal.throwIfAborted();
	if (!isObject(request) || Object.keys(request).length !== 1)
		throw new Error("请求理解未返回有效的选读结果。");
	const decision = query ? request.decision : request;
	if (!isObject(decision)) throw new Error("请求理解未返回有效的决定。");
	if (query && !("rule_read" in decision)) return decision;
	const ids = decision.rule_read;
	if (Object.keys(decision).length !== 1 || !Array.isArray(ids) || (query && !ids.length) ||
		ids.some(id => typeof id !== "string" || !source.available.includes(id)))
		throw new Error("请求理解返回了无效的规则 ID。");
	let skill;
	try {
		skill = source.read(ids, base.fingerprint);
	} catch (cause) {
		// Only examples may be omitted. Recheck the original fingerprint and
		// all requested rules so missing mandatory content still fails closed.
		if (!ids.includes("examples.md")) throw cause;
		skill = source.read(ids.filter(id => id !== "examples.md"), base.fingerprint);
	}
	signal.throwIfAborted();
	const result = await complete({
		systemPrompt: [
			identity, registry.modelSkillPrompt(skill),
			"【本轮交付】规则选读已结束。依据以上实际加载的规则核对本轮输入。直接返回" +
				(query ? "四字段改写结果" : "完整的意图识别结果") +
				"。严格遵循输出 Schema，不再返回 decision 或 rule_read，不附加解释或工具调用。",
		].join("\n\n"),
		outputSchema: query ? queryRewriteOutputSchema : intentOutputSchema,
	});
	signal.throwIfAborted();
	return result;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
