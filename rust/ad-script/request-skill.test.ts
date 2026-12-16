import { expect, test } from "bun:test";
import * as registry from "../../skills/registry.mjs";
import { intentOutputSchema } from "./intent-recognition";
import { queryRewriteOutputSchema } from "./query-rewrite";
import { runRequestSkill } from "./request-skill";

const signal = new AbortController().signal;
const rewrite = { original_query: "你好", rewritten_query: "你好", need_clarification: false, clarification_question: null };

test("a direct query needs one completion and returns the original four-field contract", async () => {
	let calls = 0;
	const result = await runRequestSkill("query-rewrite", registry, signal, async ({ systemPrompt }) => {
		calls++;
		expect(systemPrompt).toContain("【output.md】");
		expect(systemPrompt).not.toContain("【examples.md】");
		return { decision: rewrite };
	});
	expect(result).toEqual(rewrite);
	expect(calls).toBe(1);
});

test("a complex query can batch references once, deduplicated, followed by an unwrapped response", async () => {
	const prompts: string[] = [];
	const result = await runRequestSkill("query-rewrite", registry, signal, async ({ systemPrompt, outputSchema }) => {
		prompts.push(systemPrompt);
		if (prompts.length === 1) return { decision: { rule_read: ["understanding.md", "clarification.md", "understanding.md"] } };
		expect(outputSchema).toBe(queryRewriteOutputSchema);
		return rewrite;
	});
	expect(result).toEqual(rewrite);
	expect(prompts).toHaveLength(2);
	expect(prompts[0]).not.toContain("【clarification.md】");
	expect(prompts[1]).toContain("【clarification.md】");
	expect(prompts[1].split("【understanding.md】")).toHaveLength(2);
	expect(prompts[1].split("【output.md】")).toHaveLength(2);
});

test("intent keeps all boundaries but only the selected actions and relations", async () => {
	const prompts: string[] = [];
	await runRequestSkill("intent-recognition", registry, signal, async ({ systemPrompt, outputSchema }) => {
		prompts.push(systemPrompt);
		if (prompts.length === 1) return { rule_read: ["intent-actions.md#asset_query", "task-relations.md"] };
		expect(outputSchema).toBe(intentOutputSchema);
		return {};
	});
	expect(prompts).toHaveLength(2);
	for (const text of prompts) {
		expect(text).toContain("【intent-catalog.md】");
		expect(text).not.toContain("【examples.md】");
		expect(text).not.toContain("【intent-actions.md#project_create】");
	}
	expect(prompts[1]).toContain("【intent-actions.md#asset_query】");
	expect(prompts[1]).toContain("【task-relations.md】");
});

test("invalid, changed and cancelled reads cannot produce a second completion", async () => {
	expect(() => registry.requestSkill("query-rewrite").read(["understanding.md"], "stale")).toThrow("已变更");
	let calls = 0;
	await expect(runRequestSkill("intent-recognition", registry, signal, async () => {
		calls++;
		return { rule_read: ["../skills"] };
	})).rejects.toThrow("规则 ID");
	const controller = new AbortController();
	await expect(runRequestSkill("query-rewrite", registry, controller.signal, async () => {
		calls++;
		controller.abort(new Error("已取消"));
		return { decision: { rule_read: ["examples.md"] } };
	})).rejects.toThrow("已取消");
	expect(calls).toBe(2);
});

test("only optional examples may be unavailable", async () => {
	const missing = {
		...registry,
		requestSkill(...args: Parameters<typeof registry.requestSkill>) {
			const source = registry.requestSkill(...args);
			return { ...source, read(ids: string[] = [], fingerprint?: string) {
				if (ids.includes("examples.md") || ids.includes("clarification.md")) throw new Error("无法读取规则");
				return source.read(ids, fingerprint);
			} };
		},
	};
	for (const id of ["understanding.md", "clarification.md"]) {
		let calls = 0;
		const promise = runRequestSkill("query-rewrite", missing, signal, async ({ systemPrompt }) => {
			if (!calls++) return { decision: { rule_read: ["examples.md", id] } };
			expect(systemPrompt).toContain("【understanding.md】");
			expect(systemPrompt).not.toContain("【examples.md】");
			return rewrite;
		});
		if (id === "understanding.md") expect(await promise).toEqual(rewrite);
		else await expect(promise).rejects.toThrow("无法读取规则");
	}
});
