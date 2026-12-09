import { expect, test } from "bun:test";
import { currentWorkerExecutions, finishWorkerExecution, groupWorkerHistory, interruptedWorkerWithoutOwner, needsWorkerRecovery, recordEditSupplementReceipt, recordWorkerMessage, recordWorkerProgress, type WorkerExecution, type WorkerMessage } from "./worker-execution";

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

test("a saved edit applies only its referenced supplement and preserves the first verified receipt", () => {
	const edit = { ...run, kind: "edit" as const, messages: [{ ...message, state: "delivered" as const },
		{ ...message, id: "supplement-2" }] };
	const ref = { executionId: edit.id, runId: edit.operationId, messageId: message.id };
	const saved = { projectId: "A", taskId: "task-a", operationId: "operation-a/edit/step/confirmed", sceneId: "scene-a", version: 3 };
	const applied = recordEditSupplementReceipt(edit, ref, saved, 10);
	expect(applied?.messages).toEqual([{ ...message, state: "applied", editReceipt: { operationId: saved.operationId, sceneId: "scene-a", version: 3 } },
		edit.messages[1]]);
	expect(recordEditSupplementReceipt(applied!, ref, saved, 11)).toBe(applied);
	expect(recordEditSupplementReceipt(applied!, ref, { ...saved, version: 4 }, 11)).toBeUndefined();
	for (const mismatch of [{ projectId: "B" }, { taskId: "task-b" }, { operationId: "old-run/edit/step" }, { version: 0 }])
		expect(recordEditSupplementReceipt(edit, ref, { ...saved, ...mismatch }, 10)).toBeUndefined();
	expect(recordEditSupplementReceipt(edit, { ...ref, messageId: "unknown-message" }, saved, 10)).toBeUndefined();
	expect(edit.messages.map(({ state }) => state)).toEqual(["delivered", "recorded"]);
});

test("only unverified inactive executions prompt for recovery", () => {
	expect(needsWorkerRecovery(run, true)).toBe(false);
	expect(needsWorkerRecovery(run, false)).toBe(true);
	expect(needsWorkerRecovery({ ...run, closed: true }, false)).toBe(false);
	expect(needsWorkerRecovery({ ...run, resumedAt: 2 }, false)).toBe(false);
	expect(needsWorkerRecovery({ ...run, state: "finished" }, false)).toBe(false);
});

test("a late supplement cannot make a previously resumed execution current again", () => {
	const stale = { ...run, kind: "edit" as const, live: false, startedAt: 1, updatedAt: 100, resumedAt: 3 };
	const latest = { ...stale, id: "latest", state: "finished" as const, startedAt: 2, updatedAt: 3, resumedAt: undefined };
	expect(currentWorkerExecutions([stale, latest])).toEqual([latest]);
	expect(currentWorkerExecutions([stale])).toEqual([]);
	expect(currentWorkerExecutions([{ ...latest, live: true }, stale])).toEqual([{ ...latest, live: true }]);
});

test("session failures and lost execution owners persist terminal state without clearing receipts", () => {
	const started = { ...run, currentTool: { id: "check", name: "project_search_assets" }, messages: [message] };
	const failure = finishWorkerExecution(started, { state: "failed", reason: "model-error", detail: "调用失败" }, 30);
	expect(failure).toMatchObject({ state: "failed", endedAt: 30, endReason: "model-error", stateDetail: "调用失败", messages: [message] });
	expect(failure.currentTool).toBeUndefined();
	expect(finishWorkerExecution(failure, { state: "finished", reason: "complete" }, 32)).toBe(failure);
	expect(needsWorkerRecovery(failure, false)).toBe(true);
	const interrupted = interruptedWorkerWithoutOwner(started, 31)!;
	expect(interrupted).toMatchObject({ state: "interrupted", endedAt: 31, endReason: "owner-lost", messages: [message] });
	expect(needsWorkerRecovery(interrupted, false)).toBe(true);
	expect(interruptedWorkerWithoutOwner(failure, 32)).toBeUndefined();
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
