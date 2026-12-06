import { expect, test } from "bun:test";
import { groupWorkerHistory, needsWorkerRecovery, recordWorkerMessage, recordWorkerProgress, type WorkerExecution, type WorkerMessage } from "./worker-execution";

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

test("a chat sees the linked task's prior attempts, never another task or project", () => {
	const a1 = { ...run, productionId: "production-a", state: "finished" as const };
	const a2 = { ...a1, id: "execution-a-next", chatIds: ["chat-2"], operationId: "later-edit", state: "running" as const };
	const aOther = { ...a1, id: "execution-a-other-task", taskId: "task-other", productionId: "another-production" };
	const b1 = { ...a1, id: "execution-b", projectId: "B", workerSessionRef: "session-b" };
	const old = { ...a1, id: "legacy", taskId: undefined, operationId: "earlier-attempt" };
	const all = [a2, a1, aOther, b1, old];
	expect(groupWorkerHistory(all, "chat-1").map(group => group.attempts.map(row => row.id)))
		.toEqual([[a2.id, a1.id, old.id], [aOther.id], [b1.id]]);
	expect(groupWorkerHistory(all, "chat-2").map(group => group.attempts.map(row => row.id)))
		.toEqual([[a2.id, a1.id, old.id]]);
});

test("a scoped receipt preserves session, origin, question and delivery independently", () => {
	const persisted = recordWorkerMessage({ ...run, workerSessionRef: "editing-session" }, { ...message, state: "delivered" });
	const scope = { chatId: "chat-2", runId: run.operationId, projectId: "A", taskId: run.taskId, sourceMessageId: "original-message" };
	const entry = { id: "receipt", agent: "main", label: "核对问题", state: "waiting", sessionRef: "main-session", questionRef: "question-1" } as const;
	const waiting = recordWorkerProgress(persisted, scope, entry, 10);
	const reviewed = recordWorkerProgress(waiting, scope, { ...entry, state: "completed", resultRef: "saved-version" }, 20);
	expect(reviewed).toMatchObject({ sourceMessageId: "original-message", workerSessionRef: "editing-session",
		messages: [{ state: "delivered" }], progress: [{ chatId: "chat-2", at: 20, sessionRef: "main-session",
			questionRef: "question-1", resultRef: "saved-version", state: "completed" }] });
	expect(waiting.progress).toHaveLength(1);
});
