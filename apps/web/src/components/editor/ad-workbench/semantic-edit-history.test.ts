import { expect, test } from "bun:test";
import { historyEditKind, selectSemanticEdit, type SemanticEditRecord } from "./semantic-edit-history";
import type { SemanticRevisionRequest } from "./semantic-ledger";

test("旧字幕替换仅按完整请求与已存字段兼容，工程回合沿用显式动作", () => {
	const request = { kind: "copy", original: "字幕", replacement: "说明", preview: false } as const;
	const instruction = "把成片中的字幕「字幕」改成「说明」";
	expect(historyEditKind({ request, instruction })).toBe("subtitle");
	expect(historyEditKind({ request, instruction, projectStep: { messageId: "m", stepId: "s", signature: "sig" } })).toBe("copy");
	expect(historyEditKind({ request: { ...request, original: "其他" }, instruction })).toBe("copy");
	expect(historyEditKind({ request, instruction: "把文案中的「字幕」改成「说明」" })).toBe("copy");
});

test("撤销按实际编辑类型与指定序号同时匹配，仍可说明指定操作已撤销", () => {
	const entry = (kind: SemanticRevisionRequest["kind"], ordinal: number, instruction: string): SemanticEditRecord => {
		const before = { version: ordinal, sceneId: "s" + ordinal, revision: "r" + ordinal };
		const after = { version: ordinal + 1, sceneId: "s" + (ordinal + 1), revision: "r" + (ordinal + 1) };
		return { kind, ordinal, instruction, before, after, operationId: String(ordinal), baselineVersion: ordinal, ...after };
	};
	const captions = entry("subtitle", 1, "把第二段字幕改成「原文」");
	const copy = entry("copy", 2, "把文案中的「字幕」改成「说明」");
	const history = [captions, copy];
	expect(selectSemanticEdit(history, "last", "subtitle")).toBe(captions);
	expect(selectSemanticEdit(history, "last", "copy")).toBe(copy);
	expect(selectSemanticEdit(history, 2, "picture")).toBeUndefined();
	captions.undoneBy = "undo";
	expect(selectSemanticEdit(history, "last", "subtitle")).toBeUndefined();
	expect(selectSemanticEdit(history, 1, "subtitle")?.undoneBy).toBe("undo");
});
