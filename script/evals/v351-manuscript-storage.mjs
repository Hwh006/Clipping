import assert from "node:assert/strict";
import { withRuntimeBrowser } from "../ad-runtime/browser.mjs";

await withRuntimeBrowser(async (page, context) => {
	const chatId = "open-cut-manuscripts";
	const oldOriginal = "  第一行。\r\n\r\n第二行。\n 第三行。  ";
	const recentOriginal = "  新版本。\r\n也有原始换行。  ";
	const draft = { chatId, sourceMessageId: "recent", rawText: recentOriginal, text: recentOriginal };
	const register = (tab, input) => tab.evaluate(async (input) => {
		const { saveConversationManuscript } = await import("/__runtime_test.mjs");
		return saveConversationManuscript(input);
	}, input);
	const otherTab = await context.newPage();
	await otherTab.goto(page.url());
	const [first, replay, replacement] = await Promise.all([
		register(page, draft),
		register(otherTab, draft),
		register(otherTab, { ...draft, text: "新版本。" }),
	]);
	assert.deepEqual(first, replay);
	assert.notEqual(first.messageId, replacement.messageId);
	assert.notEqual(first.revision, replacement.revision);
	await assert.rejects(register(page, { ...draft, text: "不在原文里" }), /指定来源消息/);
	await page.evaluate(async ({ chatId, oldOriginal, draft, first, replacement }) => {
		const { chatDb, saveManuscript } = await import("/__runtime_test.mjs");
		const row = (id, text, data = {}) => ({ id, text, role: "user", state: "done", intent: "fallback", projectId: "a", runId: id, ...data });
		await saveManuscript({
			chatId, projectId: "secret-project", messageId: "project-draft", revision: 1, request: "private draft",
			copy: { text: "只用于另一项目。", source: "compose", retain: [], revision: 1 }, sources: { clips: [] },
		}, 0);
		const db = await chatDb();
		await new Promise((resolve, reject) => {
			const tx = db.transaction("chats", "readwrite");
			tx.oncomplete = resolve;
			tx.onabort = () => reject(tx.error);
			tx.objectStore("chats").put({
				id: chatId, projectId: "a", projectIds: ["a", "secret-project"], selectedProjectId: "a", bindings: {},
				productions: {
					one: { id: "one", projectId: "a", taskId: "one-task", manuscriptSlot: replacement },
					two: { id: "two", projectId: "a", taskId: "two-task", manuscriptSlot: first },
					three: { id: "three", projectId: "a", manuscriptSlot: first },
				},
				messages: [row("old", oldOriginal + "\r\n请制作视频。"),
					...Array.from({ length: 10 }, (_, index) => row("other-" + index, "普通聊天")),
					row(draft.sourceMessageId, draft.rawText),
					row("draft-reply", "private draft", { role: "assistant", projectId: "secret-project", manuscriptRef: "project-draft" })],
			});
		});
	}, { chatId, oldOriginal, draft, first: { messageId: first.messageId, revision: first.revision },
		replacement: { messageId: replacement.messageId, revision: replacement.revision } });
	await page.reload();
	const read = (args) => page.evaluate(async ({ chatId, args }) => {
		const { readProjectManuscript } = await import("/__runtime_test.mjs");
		return readProjectManuscript({ chatId, projectId: "a", args });
	}, { chatId, args });
	const recent = (await read({ selector: "recent" })).value.candidates;
	assert.equal(recent.length, 2);
	assert.deepEqual(recent.find(({ ref }) => ref.messageId === first.messageId).adoptedBy, [
		{ productionId: "two", taskId: "two-task", projectId: "a" },
		{ productionId: "three", taskId: undefined, projectId: "a" },
	]);
	assert.deepEqual(recent.find(({ ref }) => ref.messageId === replacement.messageId).adoptedBy, [
		{ productionId: "one", taskId: "one-task", projectId: "a" },
	]);
	const history = (await read({ selector: "history" })).value.candidates;
	assert.equal(history.length, 3);
	const oldRef = history.find(({ sourceMessageId }) => sourceMessageId === "old")?.ref;
	assert.ok(oldRef);
	const { messageId, revision } = oldRef;
	const start = (await read({ messageId, revision, field: "text", limit: 8 })).value;
	const end = (await read({ ...start.next, field: "text" })).value;
	assert.equal(start.text + end.text, oldOriginal);
	assert.equal((await read({ messageId, revision: revision + 1, field: "text" })).status, "expired");
	assert.equal((await read({ messageId: "project-draft", revision: 1, field: "text" })).status, "no-match");
	console.log("V3.5.1 manuscript storage: concurrent originals, exact historical readback and independent production slots passed");
});
