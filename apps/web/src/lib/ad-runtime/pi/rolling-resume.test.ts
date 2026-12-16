import { expect, test } from "bun:test";
import {
	bindRollingHandoff, misplacedResumeSearch, reviewRollingResume, rollingResumeTarget, type RollingHandoff,
} from "../../../../../../rust/ad-script/rolling-chat";
import { validateUnderstanding } from "../../../../../../rust/ad-script/request-understanding";
import { projectTurnMessage } from "../../../../../../rust/ad-script/turn-context";
import { piRequestSchema } from "../pi-workbench-contract";
import { createCodexPiModel } from "./codex-provider";
import { projectPrompt, projectTools } from "./project-tools";
import { runOpenCutPi } from "./session";

const message = "继续任务";
const task: RollingHandoff = {
	chatId: "chat", messageId: "owner", projectId: "p", projectName: "项目", taskId: "task", checkpointId: "run",
	attempt: 2, stage: "executing", planId: "plan", revision: 1, kind: "blocked", reason: "上次取帧失败",
};
const understanding = validateUnderstanding({
	rewrite: { original_query: message, rewritten_query: message, need_clarification: false, clarification_question: null },
	intent: { status: "recognized", clarification_question: null, execution_order: ["q1"], relations: [], response_constraints: [],
		tasks: [{ query_task_id: "q1", intent: "script_generate", user_request: message, rewritten_request: message,
			continuation: { taskId: "task", operationId: "run", action: "resume", targetId: "opening", terms: [], manuscriptRef: null } }] },
});
const target = rollingResumeTarget(understanding, [task], "chat");

test("only one matching blocked Execute continuation gets a hint, leaving independent queries intact", () => {
	expect(target).toEqual({ projectId: "p", checkpointId: "run" });
	for (const change of [{ taskId: "other" }, { checkpointId: "other" }, { chatId: "other" }, { kind: "missing" },
		{ kind: "budget" }, { kind: "timeout" }, { stage: "reconciling" }] as const)
		expect(rollingResumeTarget(understanding, [{ ...task, ...change }], "chat")).toBeUndefined();
	expect(rollingResumeTarget(understanding, [task, task], "chat")).toBeUndefined();
	const intent = understanding.intent!;
	expect(rollingResumeTarget({ ...understanding, intent: { ...intent, tasks: [...intent.tasks, ...intent.tasks] } },
		[task], "chat")).toBeUndefined();
	for (const args of [{}, { operationId: "other" }, { projectId: "other", operationId: "run" }, { operationId: "run", ref: {} }])
		expect(misplacedResumeSearch(target, args)).toBeUndefined();
	for (const name of ["worker_control", "task_handoff", "project_clarify", "project_edit"])
		expect(reviewRollingResume([{ name }])).toBeUndefined();
});

test("an empty worker list and a misdirected lookup lead back to the original checkpoint in the same Pi session", async () => {
	const context = { conversationId: task.chatId, runId: "user-turn", projectId: task.projectId };
	const { turn } = piRequestSchema.parse({ kind: "project", message, context, turn: {
		requestUnderstanding: understanding, rollingResume: target, constraints: ["apply"], scope: JSON.stringify({ rollingTasks: [task] }),
	} });
	const prompts: string[] = [];
	const steps = [
		["worker_executions", {}],
		["project_search_assets", { projectId: "p", operationId: "run", targetId: "opening" }],
		[null, "旧错误仍在等待"],
		["worker_control", { action: "resume", ...target, resumeMode: "continue", quote: message }],
		[null, "已请求恢复"],
	] as const;
	const model = await createCodexPiModel({
		route: { provider: "codex", revision: "mock", chatModel: "mock", mediaModel: "mock", legacyMedia: false },
		invoke: async ({ prompt }) => {
			const [tool, value] = steps[prompts.length];
			prompts.push(prompt);
			return tool === null ? { tool, arguments_json: null, text: value } :
				{ tool, arguments_json: JSON.stringify(value), text: null };
		},
	});
	const result = await runOpenCutPi({
		...model, initialStage: "project", message: projectTurnMessage(message, context.runId, turn!),
		systemPrompt: projectPrompt, reviewCompletion: reviewRollingResume,
		tools: projectTools(async ({ name, args }) => {
			if (name === "worker_executions") return { status: "completed", value: [] };
			const params = args as Record<string, unknown>;
			if (name === "project_search_assets") return { status: "unresolved", value: misplacedResumeSearch(target, params) };
			return { status: "completed", value: bindRollingHandoff(task, task, params, message) };
		}),
	});
	expect(prompts[0]).toContain("rollingResume");
	expect(prompts[2]).toContain("rolling_checkpoint");
	expect(prompts[3]).toContain("本轮尚未向");
	expect(result.receipts.map(row => row.name)).toEqual(["worker_executions", "project_search_assets", "worker_control"]);
	expect(result.receipts[2].receipt.value).toEqual({ restart: false, answer: undefined });
	expect(result.text).toBe("已请求恢复");
	expect(result.reason).toBe("complete");
});

test("a second decision to wait ends the review without an automatic tool call", async () => {
	const model = await createCodexPiModel({
		route: { provider: "codex", revision: "mock", chatModel: "mock", mediaModel: "mock", legacyMedia: false },
		invoke: async () => ({ tool: null, arguments_json: null, text: "当前尚未授权继续。" }),
	});
	const result = await runOpenCutPi({ ...model, initialStage: "project", message, systemPrompt: projectPrompt,
		reviewCompletion: reviewRollingResume, tools: projectTools(async () => { throw new Error("unexpected call"); }) });
	expect(result.used.modelRounds).toBe(2);
	expect(result.receipts).toHaveLength(0);
	expect(result.text).toBe("当前尚未授权继续。");
});
