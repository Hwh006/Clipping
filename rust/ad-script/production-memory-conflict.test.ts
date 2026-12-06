import { expect, test } from "bun:test";
import { sameProductionMemoryAnswer, validProductionMemoryAnswer, type ProductionMemoryAnswerInput,
	type ProductionMemoryConflict, type ProductionMemoryRequirement } from "./production-memory-conflict";

const scope = { projectId: "A", taskId: "task-a", productionId: "production-a", operationId: "production-run" };
const current: ProductionMemoryRequirement = { projectId: "A", id: "requirement-1", revision: 3, status: "effective",
	content: "以后不使用近景", scope: "项目 A", source: { chatId: "chat-0", messageId: "requirement-source", originalText: "项目 A 以后不使用近景" },
	recordedAt: 1 };
const memory = { id: current.id, revision: current.revision };
const conflict: ProductionMemoryConflict = { ...scope, questionId: "question-1", memory, requirement: current,
	requestQuote: "开头用近景", source: { chatId: "chat-1", messageId: "original-request" }, prompt: "是否仅本次例外？",
	reason: "开头镜头与长期要求冲突", completedWork: "已写入 0 段", reportedAt: 2, sequence: 1, ownerId: "previous-worker" };
const answer: ProductionMemoryAnswerInput = { questionId: conflict.questionId, decision: "task_exception", chatId: "another-chat",
	messageId: "actual-user-answer", text: "只是这条视频开头例外", memoryRef: memory };
const input = { scope, conflict, answer, current };

test("cross-chat replies require the exact original question, task and project memory", () => {
	expect(validProductionMemoryAnswer(input)).toBe(true);
	expect(validProductionMemoryAnswer({ ...input, scope: { ...scope, taskId: "other-task" } })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, scope: { ...scope, operationId: "replacement" } })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, current: { ...current, projectId: "B" } })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, answer: { ...answer, questionId: "other-question" } })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, answer: { ...answer, messageId: "" } })).toBe(false);
});

test("a later revision invalidates scoped exceptions and can be explicitly confirmed, including deactivation", () => {
	const changed = { ...current, revision: 4, content: "仅开头可使用近景" };
	const updated = { ...answer, decision: "use_updated_requirement" as const, memoryRef: { ...memory, revision: 4 } };
	expect(validProductionMemoryAnswer({ ...input, answer: updated })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, current: changed })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, current: changed, answer: updated })).toBe(true);
	expect(validProductionMemoryAnswer({ ...input, current: { ...changed, status: "inactive" }, answer: updated })).toBe(true);
	expect(validProductionMemoryAnswer({ ...input, current: { ...current, status: "inactive" } })).toBe(false);
	expect(validProductionMemoryAnswer({ ...input, answer: { ...answer, decision: "keep_requirement" } })).toBe(true);
});

test("a repeated receipt is identical only for the same source, decision and revision", () => {
	expect(sameProductionMemoryAnswer(answer, { ...answer, memoryRef: { ...memory } })).toBe(true);
	expect(sameProductionMemoryAnswer(answer, { ...answer, chatId: "other-chat" })).toBe(false);
	expect(sameProductionMemoryAnswer(answer, { ...answer, decision: "keep_requirement" })).toBe(false);
	expect(sameProductionMemoryAnswer(answer, { ...answer, memoryRef: { ...memory, revision: 4 } })).toBe(false);
});
