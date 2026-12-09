import { expect, test } from "bun:test";
import { bindPiSemanticEdit, piEditMode, samePiEditVersion, type PiEditVersion } from "./pi-edit";
import { SEMANTIC_CUT_FORMAT } from "./semantic-cut";
import { acceptsConfirmation } from "./tool-registry";

const baseline = { projectId: "project", taskId: "production-task", sceneId: "version-2", version: 2, revision: "readback-v2" };
const history = new Map<number, PiEditVersion>([[1, { ...baseline, sceneId: "version-1", version: 1, revision: "readback-v1" }]]);
const { projectId: _projectId, ...receipt } = baseline;
const replacement = { kind: "replace", target: { query: "剪蟹" }, visual: "一条新的操作特写" };
const message = "把剪蟹那段换成一条新的操作特写";
const bind = (edit: Record<string, unknown>, userMessage = message) => bindPiSemanticEdit({
	message: userMessage, candidate: { ...receipt, edit }, baseline, history,
});

test("Pi binds a natural-language replacement to the actual latest receipt and permits its explicitly scoped write", () => {
	const proposed = bind(replacement);
	expect(proposed).toMatchObject({
		originalMessage: message, scope: baseline, visual: "一条新的操作特写", reviewOnly: false,
		request: { kind: "replace", target: { query: "剪蟹" }, preview: false },
	});
	expect(acceptsConfirmation("timeline_replace_shot", "chat", { kind: "user-message", id: "direct", text: message },
		{ format: SEMANTIC_CUT_FORMAT, authorizedEdit: proposed!.request })).toBe(true);
	expect(bind({ ...replacement, target: { query: "用剪刀处理螃蟹" }, visual: "动作近景" })?.request.preview).toBe(false);
	expect(bind(replacement, "能不能帮我把剪蟹那段换成一条新特写？")?.request.preview).toBe(false);
	expect(bind({ ...replacement, target: {} })).toBeUndefined();
	const request = { name: "timeline_replace_shot" as const, entry: "chat" as const };
	const input = { format: SEMANTIC_CUT_FORMAT, proposalId: "retained-preview" };
	expect(acceptsConfirmation(request.name, request.entry, { kind: "user-message", id: "initial", text: message }, input)).toBe(false);
	expect(acceptsConfirmation(request.name, request.entry, { kind: "model", id: "ai", text: "确认执行方案" }, input)).toBe(false);
	expect(acceptsConfirmation(request.name, request.entry, { kind: "user-message", id: "approved", text: "确认执行方案" }, input)).toBe(true);
});

test("review-only, negation, hypotheticals and quoted edit text remain separate", () => {
	for (const original of ["别把剪蟹那段换成一条新的操作特写", "如果把剪蟹那段换成一条新的操作特写会怎样？", "读一下这句：『把剪蟹那段换成一条新的操作特写』", "如何换片？"]) {
		expect(piEditMode(original)).toBeUndefined();
		expect(bind(replacement, original)).toBeUndefined();
	}
	expect(bind(replacement, message + "，只看方案")).toMatchObject({ reviewOnly: true, request: { preview: true } });
	expect(bind(replacement, message + "，不要写入")).toMatchObject({ reviewOnly: true });
});

test("revision, scene, task or version drift rejects the candidate and invalidates the binding", () => {
	for (const changed of [{ revision: "external-change" }, { sceneId: "retired" }, { taskId: "other-task" }, { version: 1 }]) {
		expect(bindPiSemanticEdit({ message, candidate: { ...receipt, ...changed, edit: replacement }, baseline, history })).toBeUndefined();
		expect(samePiEditVersion(baseline, { ...baseline, ...changed })).toBe(false);
	}
	expect(bindPiSemanticEdit({ message, candidate: { edit: replacement }, baseline, history })?.scope).toEqual(baseline);
	expect(bindPiSemanticEdit({ message: message + "，只看方案", candidate: { ...receipt, approval: true, edit: replacement }, baseline, history })?.request.preview).toBe(true);
});

test("history, local copy, fill and duration preserve their actual user constraints", () => {
	expect(bind({ kind: "restore", sourceVersion: 1 }, "整版退回到 V1 保存的样子")?.request).toEqual({ kind: "restore", sourceVersion: 1, preview: false });
	expect(bind({ kind: "restore", sourceVersion: 1 }, "整版退回到 V3 保存的样子")).toBeUndefined();
	expect(bind({ kind: "reference", sourceVersion: 1, source: { atSec: 8 }, target: { query: "剪蟹" } }, "剪蟹那段换回 V1 第 8 秒用的画面")?.request).toMatchObject({ kind: "reference", sourceVersion: 1, source: { atSec: 8 } });
	const crossTask = new Map([[1, { ...history.get(1)!, taskId: "different-task" }]]);
	expect(bindPiSemanticEdit({ message: "恢复 V1 的整版", candidate: { ...receipt, edit: { kind: "restore", sourceVersion: 1 } }, baseline, history: crossTask })).toBeUndefined();
	expect(bind({ kind: "copy", original: "原句", replacement: "新品上线" }, "最后一句文案改为新品上线")?.request).toMatchObject({ kind: "copy", original: "原句", replacement: "新品上线", preview: false });
	expect(bind({ kind: "copy", original: "原句", replacement: "编造的新句" }, "把文案「原句」改成「新品上线」")?.request.preview).toBe(true);
	expect(bind({ kind: "fill", target: { segmentNumber: 2 } }, "把第 2 段缺的画面补回来")?.request).toMatchObject({ kind: "fill", target: { segmentNumber: 2 } });
	expect(bind({ ...replacement, visual: undefined, requestedSeconds: 2.5 }, "剪蟹画面时长为 2.5 秒，换一个近景")?.request).toMatchObject({ requestedSeconds: 2.5 });
	expect(bind({ ...replacement, target: { segmentNumber: 1 } }, "把第 2 段的画面换成操作特写")?.request.preview).toBe(true);
});
