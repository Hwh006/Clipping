import { expect, test } from "bun:test";
import { mcpTurnStatus } from "./mcp-turn";
import { acceptsConfirmation, inputError } from "./tool-registry";

test("MCP export requires an explicit export request and a frozen snapshot; grants no timeline write access", () => {
	const input = { projectId: "p", snapshotId: "scene/revision" };
	const source = { kind: "mcp-export", id: "request", text: "导出当前成片" };
	expect(inputError("export_start", "mcp", "p", input)).toBeFalsy();
	expect(acceptsConfirmation("export_start", "mcp", source, input)).toBe(true);
	expect(acceptsConfirmation("export_start", "mcp", { ...source, text: "先不要导出" }, input)).toBe(false);
	expect(acceptsConfirmation("export_start", "mcp", source, {})).toBe(false);
	expect(acceptsConfirmation("timeline_generate", "mcp", source, input)).toBe(false);
	expect(inputError("timeline_replace_shot", "mcp", "p", input)).toBeTruthy();
});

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
