import { expect, test } from "bun:test";
import { unresolvedProjectTarget, verifyCandidatePosition } from "./project-target-guard";
import type { TargetObservation } from "./project-target-guard";

test("a candidate's own text cannot erase an unresolved editing choice", () => {
	const base = { projectId: "p", taskId: "t", version: 1, sceneId: "s", revision: "r" };
	const candidates = ["a", "b"].map(segmentId => ({ ...base, segmentId }));
	const receipt = (status: string, query: string, refs: typeof candidates): TargetObservation => ({
		name: "project_locate", callId: "call", status: "completed", value: { resolution: { status, query, candidates: refs } },
	});
	const all = receipt("ambiguous", "好用", candidates);
	const one = receipt("unique", "工具方便", candidates.slice(0, 1));
	const args = { targetRef: candidates[0] };
	expect(unresolvedProjectTarget("project_edit", args, "把好用那段换掉", [all, one])).toEqual(candidates);
	expect(unresolvedProjectTarget("project_edit", args, "把好用那段换掉，我指的是工具方便", [all, one])).toBeUndefined();
	expect(unresolvedProjectTarget("project_read", args, "", [all])).toBeUndefined();
	expect(unresolvedProjectTarget("project_edit", {targetRef:{...candidates[0],taskId:"another"}}, "", [all])).toEqual([]);
});

test("a live element and a candidate search cannot authorize their own guessed segment reference", () => {
	const target = {projectId:"p",taskId:"t",version:1,sceneId:"s",revision:"r",segmentId:"b"};
	const observation = (kind: string, rows: unknown[]): TargetObservation => ({name:"project_locate",status:"completed",callId:"c",value:{kind,rows}});
	const segments = observation("segments",[{ref:target,ordinal:2,timeline:{startSec:2,endSec:4}}]);
	expect(unresolvedProjectTarget("project_search_assets",{ref:target},"换掉使用感受那一段",[observation("working_track",[target])])).toEqual([]);
	expect(unresolvedProjectTarget("project_edit",{targetRef:target},"换第二段",[segments])).toBeUndefined();
	expect(unresolvedProjectTarget("project_edit",{targetRef:target},"3 秒那段",[segments])).toBeUndefined();
	expect(unresolvedProjectTarget("project_edit",{targetRef:target},"换刚找到的那个",[],[target])).toBeUndefined();
});

test("selection uses actual cut order and keeps an even middle unresolved", () => {
	const choices = [{segmentId:"a", ordinal:2},{segmentId:"b",ordinal:3}];
	expect(verifyCandidatePosition("靠近结尾的那段","b",choices)).toBe("matched");
	expect(verifyCandidatePosition("中间那段","a",choices)).toBe("ambiguous");
	expect(verifyCandidatePosition("第二段","b",choices)).toBe("mismatch");
	expect(verifyCandidatePosition("居中的","b",[...choices,{segmentId:"c",ordinal:4}])).toBe("matched");
});
