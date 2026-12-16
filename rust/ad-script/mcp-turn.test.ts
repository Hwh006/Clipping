import { expect, test } from "bun:test";
import { mcpTurnStatus } from "./mcp-turn";

const main = { role: "assistant", id: "reply", projectId: "p", sourceMessageId: "u",
	state: "done", text: "已受理" } as const;
const step = { ...main, id: "child", sourceMessageId: "operation",
	queryTask: { parentId: "u", task: { query_task_id: "make" } } };

test("MCP distinguishes a main reply, pending worker, failed step and delivered video", () => {
	expect(mcpTurnStatus([main], "u").state).toBe("replied");
	expect(mcpTurnStatus([main, step], "u").state).toBe("running");
	const delivery = { projectId: "p", taskId: "t", number: 2, sceneId: "scene", operationId: "operation" };
	const done = { ...step, queryTask: { ...step.queryTask, receipt: { state: "succeeded" as const, result: { delivery } } } };
	const other = { ...step, queryTask: { ...step.queryTask, parentId: "unrelated" } };
	const result = mcpTurnStatus([main, done, other], "u");
	expect(result.state).toBe("completed");
	expect(result.steps[1].delivery).toEqual(delivery);
	expect(mcpTurnStatus([main, done, { ...step, state: "error" }], "u").state).toBe("failed");
	expect(mcpTurnStatus([main, done, { ...step, queryTask: { ...step.queryTask, receipt: { state: "waiting" } } }], "u").state).toBe("waiting");
});
