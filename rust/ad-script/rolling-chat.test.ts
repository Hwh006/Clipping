import { strict as assert } from "node:assert";
import { test } from "node:test";
import { bindRollingHandoff, offeredChatTasks, type RollingHandoff } from "./rolling-chat";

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
