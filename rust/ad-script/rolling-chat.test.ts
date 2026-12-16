import { strict as assert } from "node:assert";
import { test } from "node:test";
import { bindRollingHandoff, offeredChatTasks, retryableWrite, verifyRetryPermission, type RollingHandoff } from "./rolling-chat";
import { startRolling, stepRolling } from "./rolling-core";

const first: RollingHandoff = { projectId: "a", projectName: "甲", chatId: "chat", taskId: "t", checkpointId: "c",
	messageId: "owner", kind: "missing", stage: "executing", attempt: 1, planId: "plan", revision: 2, reason: "缺片" };
const second: RollingHandoff = { ...first, projectId: "b", projectName: "乙", kind: "user", checkpointId: "b2" };
const input = "甲用新增的素材，乙继续";
const answer = { checkpointId: "c", projectId: "a", resumeMode: "answer", quote: "甲用新增的素材" };

test("unqualified continuation leaves missing footage waiting while other tasks can proceed", () => {
	const tasks = [first, second];
	assert.deepEqual(offeredChatTasks(tasks, { explicit: ["a"], ambiguous: [] }), [first]);
	assert.deepEqual(offeredChatTasks(tasks, { explicit: [], ambiguous: [] }), tasks);
	assert.deepEqual(offeredChatTasks(tasks, { explicit: [], ambiguous: ["a", "b"] }), []);
	assert.throws(() => bindRollingHandoff(first, first, { ...answer, resumeMode: "continue", quote: "继续" }, "继续"), /甲/);
	assert.deepEqual(bindRollingHandoff(second, second, { projectId: "b", checkpointId: "b2", resumeMode: "continue", quote: "乙继续" }, input),
		{ restart: false, answer: undefined });
	assert.deepEqual(bindRollingHandoff(first, first, answer, input), { answer: answer.quote, restart: false });
});

test("answers must belong to the live checkpoint, chat and verbatim user turn", () => {
	for (const change of [{ projectId: "b" }, { chatId: "other" }, { messageId: "other" }, { attempt: 2 }, { planId: "other" },
		{ taskId: "other" }, { revision: 3 }, { checkpointId: "b2" }, { reason: "other" }])
		assert.throws(() => bindRollingHandoff(first, { ...first, ...change }, answer, input), /变化/);
	assert.throws(() => bindRollingHandoff(first, first, answer, "讨论一下"), /原话/);
	assert.throws(() => bindRollingHandoff(undefined, first, answer, input));
});

test("only an explicit restart decision after timeout can reset budgets", () => {
	const timeout = { ...first, kind: "timeout" } as const;
	const restart = { ...answer, resumeMode: "restart", quote: "重新开始" };
	assert.throws(() => bindRollingHandoff(timeout, timeout, answer, input));
	assert.throws(() => bindRollingHandoff(second, second, { ...restart, projectId: "b", checkpointId: "b2" }, restart.quote));
	assert.deepEqual(bindRollingHandoff(timeout, timeout, restart, restart.quote), { answer: restart.quote, restart: true });
});

test("only a main-agent retry decision bound to an already reconciled absent write is actionable", () => {
	const basic = { ...answer, resumeMode: "continue", quote: "继续" };
	const retry = { ...basic, retryWrite: true };
	const initial = startRolling({ projectId: "a", taskId: "t", runId: "c", sceneId: "s", attempt: 1, mode: "adjust", targets: ["a"] });
	const planned = stepRolling(initial, { type: "plan", segmentId: "a", detail: { action: "subtitle" } });
	const patch = { subtitle: "甲" };
	const ready = stepRolling(planned, { type: "submit", baseline: "v1", patch, beforePictures: [], afterPictures: [] });
	const fingerprint = ready.proposal!.fingerprint;
	const write = { type: "write", actor: "main", operationId: "op", baseline: "v1", fingerprint, patch } as const;
	const writing = stepRolling(ready, write);
	const unknown = stepRolling(writing, { type: "receipt", operationId: "op", result: "unknown", fingerprint });
	assert.equal(retryableWrite(unknown), undefined);
	const pending: RollingHandoff = { ...first, kind: "blocked", stage: "reconciling", retry: retryableWrite(unknown) };
	assert.throws(() => bindRollingHandoff(pending, pending, retry, input), /未写入/);
	const absent = stepRolling(unknown, { type: "receipt", operationId: "op", result: "absent", fingerprint });
	const waiting = stepRolling(absent, { type: "pause", kind: "blocked", reason: "请判断是否重试" });
	const offered: RollingHandoff = { ...pending, stage: "ready", retry: retryableWrite(waiting) };
	assert.throws(() => bindRollingHandoff(pending, offered, retry, input), /变化/);
	assert.equal(bindRollingHandoff(offered, offered, basic, input).retryWrite, undefined);
	assert.throws(() => bindRollingHandoff(offered, offered, { ...answer, retryWrite: true }, input), /未写入/);
	const permission = bindRollingHandoff(offered, offered, retry, input);
	assert.equal(permission.retryWrite, true);
	assert.doesNotThrow(() => verifyRetryPermission(permission, waiting));
	assert.throws(() => verifyRetryPermission(permission, unknown), /变化/);
	assert.throws(() => verifyRetryPermission(permission, { ...waiting, attempt: 2 }), /变化/);
	assert.throws(() => verifyRetryPermission(permission, { ...waiting, retry: { ...waiting.retry!, operationId: "another" } }), /变化/);
	assert.throws(() => verifyRetryPermission(permission, { ...waiting, proposal: { ...waiting.proposal!, baseline: "v2" } }), /变化/);
	assert.throws(() => verifyRetryPermission({ retryWrite: true }, waiting), /变化/);
});
