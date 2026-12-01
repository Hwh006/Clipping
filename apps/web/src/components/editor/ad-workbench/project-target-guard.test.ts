import { expect, test } from "bun:test";
import { unresolvedProjectTarget } from "./project-target-guard";
import type { ProjectObservation } from "./project-agent";

test("a candidate's own text cannot erase an unresolved editing choice", () => {
	const base = { projectId: "p", taskId: "t", version: 1, sceneId: "s", revision: "r" };
	const candidates = ["a", "b"].map(segmentId => ({ ...base, segmentId }));
	const receipt = (status: string, query: string, refs: typeof candidates): ProjectObservation => ({
		name: "project_locate", callId: "call", status: "completed", value: { resolution: { status, query, candidates: refs } },
	});
	const all = receipt("ambiguous", "好用", candidates);
	const one = receipt("unique", "工具方便", candidates.slice(0, 1));
	const args = { targetRef: candidates[0] };
	expect(unresolvedProjectTarget("project_edit", args, "把好用那段换掉", [all, one])).toEqual(candidates);
	expect(unresolvedProjectTarget("project_edit", args, "把好用那段换掉，我指的是工具方便", [all, one])).toBeUndefined();
	expect(unresolvedProjectTarget("project_read", args, "", [all])).toBeUndefined();
	expect(unresolvedProjectTarget("project_edit", {targetRef:{...candidates[0],taskId:"another"}}, "", [all])).toBeUndefined();
});
