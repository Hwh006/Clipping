import { expect, test } from "bun:test";
import { hasReadRef } from "./project-edits";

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
