import { expect, test } from "bun:test";
import type { EditorCore } from "@/core";
import { bindProjectUndo, executeProjectEdit, hasReadRef } from "./project-edits";
import type { SemanticEditRecord } from "./semantic-edit-history";

test("恢复整版直接复用上下文已签发的当前版和定位工具已签发的来源版", () => {
	const current = { projectId:"p", taskId:"t", version:2, sceneId:"s2", revision:"r2" };
	const source = { ...current, version:1, sceneId:"s1", revision:"r1" };
	const context = { name:"context_get", status:"completed", callId:"context", value:{ currentVersion:{ref:current}, references:[source] } };
	const locate = { name:"project_locate", status:"completed", callId:"source", value:{ kind:"versions", rows:[{ref:source}] } };
	expect(hasReadRef([context, locate], current)).toBe(true);
	expect(hasReadRef([context, locate], source)).toBe(true);
	expect(hasReadRef([context], source)).toBe(false);
	expect(hasReadRef([{ ...context, status:"expired" }], current)).toBe(false);
	expect(hasReadRef([context], { ...current, revision:"changed" })).toBe(false);
	expect(hasReadRef([context], { ...current, segmentId:"unread" })).toBe(false);
});

test("撤销从本轮已读的当前历史绑定稳定序号或唯一目标，错传 ID 返回可用的实际记录", () => {
	const ref = { projectId:"p", taskId:"t", version:5, sceneId:"s5", revision:"r5" };
	const records: SemanticEditRecord[] = (["subtitle","copy","subtitle"] as const).map((kind, i) => {
		const ordinal = i + 1, before = { version:ordinal, sceneId:"s" + ordinal, revision:"r" + ordinal };
		const after = { version:ordinal + 1, sceneId:"s" + (ordinal + 1), revision:"r" + (ordinal + 1) };
		return {kind, ordinal, operationId:"original-" + ordinal, baselineVersion:ordinal, before, after, ...after, instruction:"已执行变更"};
	});
	records[0].undoneBy = "undo-first";
	const receipt = {name:"project_read",status:"completed",callId:"hist",value:{ref,field:"history",rows:records}};
	const resolve = (args:Record<string, unknown>, msg = "撤销上一次改稿") =>
		bindProjectUndo(records, ref, [receipt], msg, {stepId:"undo-copy", mode:"apply", ...args});
	expect(resolve({})).toBe(records[1]);
	expect(resolve({ordinal:2}, "撤销这次文案调整")).toBe(records[1]);
	expect(resolve({operationId:"original-2"})).toBe(records[1]);
	for (const invalid of [{operationId:"typed-wrong-id"}, {operationId:"original-3"}, {operationId:"original-2",ordinal:3}]) {
		let rejected;
		try { resolve(invalid); } catch (err) { rejected = err; }
		expect(rejected).toMatchObject({ receipt:{status:"unresolved",value:{code:"undo_reference_unresolved",
			submitted:invalid, candidates:[{ordinal:2,kind:"copy",operationId:"original-2"}],
			retry:{action:"undo",ordinal:2,mode:"apply",stepId:"undo-copy"}}} });
	}
	for (const stale of [{...ref,sceneId:"wrong"}, {...ref,projectId:"elsewhere"}, {...ref,version:4}, {...ref,revision:"old"}])
		expect(() => bindProjectUndo(records, stale, [receipt], "撤销上一次改稿", {ordinal:2})).toThrow();
	expect(() => bindProjectUndo(records, ref, [], "撤销上一次改稿", {})).toThrow();
	const undoRestore = "撤销上一次整版恢复";
	expect(() => resolve({ordinal:3}, undoRestore)).toThrow();
	records[1] = {...records[1], kind:"restore"};
	expect(resolve({}, undoRestore)).toBe(records[1]);
	expect(resolve({ordinal:2}, "请撤回刚才那次版本还原操作")).toBe(records[1]);
	expect(() => resolve({operationId:"original-3"}, undoRestore)).toThrow();
});

test("模型请求 apply 并提供真实回执时，整版恢复仍在进入编辑器前核对原话", async () => {
	const targetRef = { projectId:"p", taskId:"t", version:2, sceneId:"s2", revision:"r2" };
	const sourceRef = { ...targetRef, version:1, sceneId:"s1", revision:"r1" };
	for (const message of ["比较 V1 有哪些变化？", "不要恢复到 V1", "恢复画面到 V1，保留现在的字幕"]) {
		const reply = await executeProjectEdit({ projectId:"p", taskId:"t", chatId:"c", runId:"m", message, access:"apply",
			args:{action:"restore", mode:"apply", stepId:"s", targetRef, sourceRef}, signal: new AbortController().signal,
			editor:{} as EditorCore, status: () => {},
			receipts:[{name:"context_get", status:"completed", callId:"ctx", value:{currentVersion:{ref:targetRef}}},
				{name:"project_locate", status:"completed", callId:"read", value:{rows:[{ref:sourceRef}]}}] });
		expect(reply).toMatchObject({ status:"unresolved", value:{code:"restore_scope_unconfirmed", action:"restore", detail:expect.stringMatching(/没有明确委托|没有授权|保留的内容/)} });
	}
});
