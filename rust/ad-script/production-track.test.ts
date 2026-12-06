import { expect, test } from "bun:test";
import { eligibleProductionTools, validateGapDecision, type ProductionTrack } from "./production-track";

test("ready searches allow independent reads in either order", () => {
	expect(eligibleProductionTools("search")).toEqual(["context_get", "project_memory_list", "product_list", "product_lookup", "asset_list", "asset_get", "manuscript_get", "timeline_get", "task_report_memory_conflict", "select_semantic_segment", "task_search_clue"]);
	expect(eligibleProductionTools("search")).not.toContain("timeline_save");
	expect(eligibleProductionTools("verify")).toEqual(["context_get", "project_memory_list", "product_list", "product_lookup", "asset_list", "asset_get", "manuscript_get", "timeline_get", "task_report_memory_conflict"]);
});

test("skip and replacement require the current scoped reply and respect timeline constraints", () => {
	const gap = { segmentId: "second", targetId: "action", queryId: "second-search", criteriaRevision: 7, canSkip: true, reason: "换词后仍无匹配" };
	const track: ProductionTrack = { writes: [], skips: [], gap };
	const decision = { ...gap, userMessageId: "answer", type: "skip" as const };
	expect(() => validateGapDecision(track, decision)).not.toThrow();
	expect(() => validateGapDecision(track, { ...decision, queryId: "old-search" })).toThrow();
	expect(() => validateGapDecision(track, { ...decision, queryId: undefined })).toThrow();
	expect(() => validateGapDecision(track, { ...decision, criteriaRevision: 6 })).toThrow();
	expect(() => validateGapDecision(track, { ...decision, targetId: "previous" })).toThrow();
	expect(() => validateGapDecision({ ...track, gap: { ...gap, canSkip: false } }, decision)).toThrow();
	expect(() => validateGapDecision(track, { ...decision, type: "revise" })).toThrow();
});
