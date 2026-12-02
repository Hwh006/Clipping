import { expect, test } from "bun:test";
import type { EditorCore } from "@/core";
import { executeProjectEdit, hasReadRef } from "./project-edits";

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
