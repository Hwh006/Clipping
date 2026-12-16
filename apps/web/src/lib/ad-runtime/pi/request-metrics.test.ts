import { expect, test } from "bun:test";
import { Type } from "@earendil-works/pi-ai";
import { projectTurnMessage } from "../../../../../../rust/ad-script/turn-context";
import { createCodexPiModel } from "./codex-provider";
import { runOpenCutPi } from "./session";
import type { PiResources } from "./resources";

test("source identity drops only duplicate messages and previews, including worker report turns", () => {
	const history = ["previous", "current"].map(sourceMessageId => ({ sourceMessageId, text: "继续", role: "user" }));
	const scope = JSON.stringify({ recentUserMessages: [
		...history.map(({ sourceMessageId }) => ({ sourceMessageId, preview: "继续" })),
		{ sourceMessageId: "earlier", preview: "再查用法" },
	] });
	const result = projectTurnMessage("继续", "review", { currentMessageId: "current", history, scope });
	expect(result.match(/继续/g)).toHaveLength(2);
	expect(result).toContain("再查用法");
	expect(JSON.parse(result).turnContext.history).toEqual(history.slice(0, 1));
	expect(history).toHaveLength(2);
});

test("Codex dispatch contains the loaded Skill once and counts repeated declarations separately", async () => {
	const calls: string[] = [];
	const route = { provider: "codex", chatModel: "fixture", revision: "fixture", mediaModel: "fixture", legacyMedia: false } as const;
	const model = await createCodexPiModel({
		route, invoke: async ({ prompt, systemPrompt }) => {
			calls.push(systemPrompt + prompt);
			return calls.length === 1
				? { tool: "skill_get", arguments_json: '{"name":"fixture"}', text: null }
				: { tool: null, arguments_json: null, text: "完成" };
		},
	});
	const skill = { name: "fixture", version: "1", path: "skills/fixture", body: "独一份正文", fingerprint: "fp", description: "fixture" };
	const resources = { skills: [skill], agentsFiles: [], indexFingerprint: "index" } as PiResources;
	const result = await runOpenCutPi({
		...model, message: "查询", systemPrompt: skill.body, initialStage: "scope", resources,
		tools: [{ name: "probe", label: "probe", description: "probe", stages: ["scope"], parameters: Type.Object({}),
			async execute() { return { status: "completed", value: null }; } }],
	});
	expect(result.reason).toBe("complete");
	expect(calls[1].match(/独一份正文/g)).toHaveLength(1);
	expect(result.receipts[0].receipt.value).toMatchObject({ loaded: true, fingerprint: "fp", version: "1" });
	const [first, second] = result.used.requests;
	expect(first.redeclaredToolChars).toBe(0);
	expect(second.redeclaredToolChars).toBe(second.toolChars);
	expect(second.serializedChars).toBeGreaterThan(second.toolChars);
	expect(second.inputTokens).toBeUndefined();
});
