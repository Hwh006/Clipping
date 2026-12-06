import { expect, test } from "bun:test";
import { intentDispatchGate } from "./multi-intent-dispatch";
import { bindEditCondition, hasEditCondition, matchesConditionalEdit, matchesConditionWorkingTrack } from "./project-edit-condition";
import type { TargetObservation } from "./project-target-guard";

const target = { projectId: "project-a", taskId: "task-a", version: 3, sceneId: "scene-a", revision: "saved-r3", segmentId: "second" };
const quote = "如果不符合文案";
const message = `项目 A 第二段现在用了什么画面？${quote}，就换一个合适的。`;
const locate: TargetObservation = { name: "project_locate", status: "completed", callId: "track", value: {
	kind: "working_track", basis: "live-editor", projectId: target.projectId, taskId: target.taskId, sceneId: target.sceneId,
	revision: "manual-r4", rows: [{ ref: target, ordinal: 2, segmentId: target.segmentId, type: "picture", elementId: "shot-a",
		sourceName: "prep.mov", start: 2, duration: 3, sourceIn: 1, sourceOut: 4 }],
} };
const manuscript: TargetObservation = { name: "project_read", status: "completed", callId: "text", value: {
	basis: "saved-version", field: "text", ref: target, rows: [{ text: "展示刀刃近景" }],
} };
const decision = { outcome: "met", quote, reason: "当前镜头为原料准备，第二段采用稿要求刀刃近景。", targetRef: target };
const inputs = { decision, evidenceIds: ["track", "text"], receipts: [locate, manuscript], projectId: target.projectId,
	taskId: target.taskId, step: `${quote}，就换一个合适的。`, message };

test("a natural prerequisite requires a decision even without a leading if", () => {
	expect(hasEditCondition("查到合适的素材就换第二段")).toBe(true);
	expect(hasEditCondition("当前画面是什么？若不合适就换第二段")).toBe(true);
	expect(hasEditCondition("第二段字幕请改成「查到就回我」。")).toBe(false);
});

test("condition evidence records actual working track and matching adopted manuscript with their revisions", () => {
	const condition = bindEditCondition(inputs);
	expect(condition).toMatchObject({ outcome: "met", target, workingRevision: "manual-r4", ordinal: 2,
		evidence: [{ callId: "track" }, { callId: "text" }] });
});

test("completed locator metadata, missing data and off-scope facts cannot authorize a conditional edit", () => {
	const plainLocate = { ...locate, value: { kind: "segments", rows: [{ ref: target, ordinal: 2, text: "展示刀刃近景" }] } };
	const emptyRead = { ...manuscript, value: { basis: "saved-version", field: "frames", ref: target, rows: [], missing: "未保存记录" } };
	const outside = [{ projectId: "project-b" }, { taskId: "task-b" }, { version: 2 }, { revision: "old" }, { segmentId: "third" }];
	for (const receipt of [plainLocate, emptyRead, { ...locate, status: "retryable" },
		...outside.map(fields => ({ ...manuscript, value: { ...manuscript.value as object, ref: { ...target, ...fields } } }))]) {
		expect(bindEditCondition({ ...inputs, evidenceIds: [receipt.callId], receipts: [receipt] })).toBeUndefined();
	}
	for (const evidenceIds of [[], ["invented-call"], ["track", "track"]]) {
		expect(bindEditCondition({ ...inputs, evidenceIds })).toBeUndefined();
	}
});

test("a manual timeline revision cannot be justified with saved-version picture facts", () => {
	const savedPicture = { ...manuscript, value: { basis: "saved-version", field: "pictures", ref: target, rows: [{ elementId: "old-shot" }] } };
	expect(bindEditCondition({ ...inputs, receipts: [locate, savedPicture] })).toBeUndefined();
	const otherSegment = { ...target, segmentId: "third" };
	const third = { ...locate, value: { ...locate.value as object,
		rows: [{ ref: otherSegment, ordinal: 3, segmentId: otherSegment.segmentId, type: "picture", elementId: "shot-c", sourceName: "c.mov", sourceIn: 1, sourceOut: 4 }] } };
	expect(bindEditCondition({ ...inputs, decision: { ...decision, targetRef: otherSegment }, evidenceIds: ["track"], receipts: [third] })).toBeUndefined();
});

test("a successful check still gates dispatch on the explicit semantic outcome", () => {
	const relations = [{ type: "conditional" as const, from: "read", to: "edit", condition: quote }];
	for (const [outcome, state] of [["met", "ready"], ["not_met", "skipped"], ["unknown", "waiting"]] as const) {
		const condition = bindEditCondition({ ...inputs, decision: { ...decision, outcome },
			...(outcome === "unknown" && { evidenceIds: undefined, receipts: [] }) });
		expect(condition?.outcome).toBe(outcome);
		const receipt = outcome === "unknown" ? { state: "waiting" as const } :
			{ state: "succeeded" as const, outcomes: { [quote]: condition?.outcome === "met" } };
		expect(intentDispatchGate({ taskId: "edit", relations, receipts: { read: receipt } }).state).toBe(state);
	}
	expect(bindEditCondition({ ...inputs, decision: { ...decision, quote: "模型补写的另一项条件" } })).toBeUndefined();
});

test("the worker cannot edit a different segment, element, scene or version under a bound condition", () => {
	const condition = bindEditCondition({ ...inputs, decision: { ...decision, elementId: "shot-a" } });
	if (!condition || condition.outcome !== "met") throw new Error("Expected a verified condition");
	expect(matchesConditionalEdit(condition, target, "shot-a")).toBe(true);
	expect(matchesConditionalEdit(condition, target, undefined)).toBe(false);
	expect(matchesConditionalEdit(condition, target, "shot-b")).toBe(false);
	for (const change of [{ segmentId: "other" }, { sceneId: "other" }, { version: 4 }, { revision: "r4" }])
		expect(matchesConditionalEdit(condition, { ...target, ...change }, "shot-a")).toBe(false);
});

test("working track evidence expires on a manual change even when the saved version is unchanged", () => {
	const condition = bindEditCondition(inputs);
	if (!condition || condition.outcome !== "met") throw new Error("Expected a verified condition");
	const live = { projectId: target.projectId, sceneId: target.sceneId, revision: "manual-r4" };
	expect(matchesConditionWorkingTrack(condition, live)).toBe(true);
	expect(matchesConditionWorkingTrack(condition, { ...live, revision: "manual-r5" })).toBe(false);
	expect(matchesConditionWorkingTrack(condition, { ...live, sceneId: "another-scene" })).toBe(false);
	expect(matchesConditionWorkingTrack(condition, { ...live, projectId: "another-project" })).toBe(false);
});

test("comparison evidence binds both saved versions and cannot override a verified opposite result", () => {
	const { segmentId: _segment, ...right } = target;
	const left = { ...right, version: 2, sceneId: "scene-v2", revision: "saved-r2" };
	const comparison = { name: "project_compare", callId: "diff", status: "completed", value: { left, right, complete: true,
		coverage: { comparedSegmentIds: [target.segmentId] }, changeCondition: { quote, matched: false } } };
	const compared = { ...inputs, evidenceIds: ["diff"], receipts: [comparison] };
	expect(bindEditCondition(compared)).toBeUndefined();
	const skipped = { ...compared, decision: { ...decision, outcome: "not_met" } };
	expect(bindEditCondition(skipped)).toMatchObject({ outcome: "not_met", versions: [target, left] });
	expect(bindEditCondition({ ...skipped, receipts: [{ ...comparison, value: { ...comparison.value, complete: false } }] })).toBeUndefined();
});
