import { expect, test } from "bun:test";
import { needsWorkerRecovery, recordWorkerMessage, type WorkerExecution, type WorkerMessage } from "./worker-execution";

const run: WorkerExecution = { id: "execution-a", operationId: "operation-a", projectId: "A", taskId: "task-a",
	kind: "production", state: "running", chatIds: ["chat-1"], updatedAt: 1, messages: [] };
const message: WorkerMessage = { id: "supplement-1", chatId: "chat-2", messageId: "m1",
	text: "后面的画面别用近景", scope: "尚未处理的段", state: "recorded" };

test("supplements keep the original task and execution and replay without adding duplicates", () => {
	const updated = recordWorkerMessage(run, message);
	expect(updated).toMatchObject({ id: run.id, taskId: run.taskId, chatIds: ["chat-1", "chat-2"], messages: [message] });
	expect(recordWorkerMessage(updated, message)).toBe(updated);
	expect(run.messages).toEqual([]);
});

test("only unverified inactive executions prompt for recovery", () => {
	expect(needsWorkerRecovery(run, true)).toBe(false);
	expect(needsWorkerRecovery(run, false)).toBe(true);
	expect(needsWorkerRecovery({ ...run, closed: true }, false)).toBe(false);
	expect(needsWorkerRecovery({ ...run, resumedAt: 2 }, false)).toBe(false);
	expect(needsWorkerRecovery({ ...run, state: "finished" }, false)).toBe(false);
});
