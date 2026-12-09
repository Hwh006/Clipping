import { expect, test } from "bun:test";
import { applySegmentVisualDecision, eligibleProductionTools, validateGapDecision, type ProductionTrack } from "./production-track";
import { acceptQuestion, bindAgentQuestionAction, captureQuestion, syncQuestions } from "./pending-questions";
import type { SemanticSegment } from "./semantic-cut";

test("production exposes reads, narration, search and writes under the same tool contract", () => {
	const tools = eligibleProductionTools();
	expect(tools).toContainAllValues(["context_get", "project_memory_list", "product_list", "product_lookup", "asset_list", "asset_get",
		"manuscript_get", "timeline_get", "manuscript_adopt", "analyze_manuscript", "narration_voices", "narration_generate", "narration_align",
		"task_report_memory_conflict", "select_semantic_segment", "task_search_clue", "timeline_write_segment", "task_segment_update", "timeline_save"]);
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

test("a natural-language answer updates the refreshed sixth segment and leaves the adopted copy intact", () => {
	const text = "而且它还配了一个磁吸刀套，剪完直接收进去吸在冰箱侧面就行。";
	const segment: SemanticSegment = { id: "seg-6", text, range: { start: 130, end: 130 + text.length }, meaning: "磁吸收纳",
		criteriaRevision: 2, targets: [
			{ id: "sheath", description: "必须有把裸剪刀正向装入刀套的连续画面", level: "must", tags: [], searchTerms: ["装入刀套"] },
			{ id: "fridge", description: "展示冰箱吸附效果", level: "must", tags: [] },
		] };
	const gap = { segmentId: segment.id, targetId: "sheath", criteriaRevision: 2, queryId: "q-new", canSkip: false,
		impact: { narration: { startSec: 25.06, endSec: 35.26 } }, reason: "缺少正向装套实帧" };
	const question = { id: "latest", messageId: "waiting", projectId: "p", taskId: "t", sourceId: "run", kind: "gap" as const, prompt: gap.reason, gap };
	const old = { ...question, id: "previous", gap: { ...gap, queryId: "q-old" } };
	const raw = "写入到时间轴里面";
	const visual = { description: "采用 IMG_5753 拆下刀套的近景并衔接冰箱吸附，无需正向装套画面。", searchTerms: ["IMG_5753", "拆下刀套"] };
	const input = { type: "update-segment", visual };
	const first = captureQuestion(syncQuestions(undefined, [old]), { id: "answer", text: raw });
	const ledger = syncQuestions(first, [question]);
	expect(bindAgentQuestionAction(ledger.questions[0], input)).toBeUndefined();
	const action = bindAgentQuestionAction(ledger.questions[1], input)!;
	const accepted = acceptQuestion(ledger, "answer", action, true);
	expect(accepted.decision).toMatchObject({ type: "update-segment", questionId: "latest", taskId: "t", visual });
	const request = { ...gap, type: "update-segment" as const, userMessageId: "answer", visual };
	const prior = { ...segment, id: "seg-5" };
	const track: ProductionTrack = { writes: [{ segmentId: prior.id, operationId: "write-five", revision: "five" }], skips: [], gap };
	expect(() => applySegmentVisualDecision([prior, segment], track, { ...request, queryId: "q-old" })).toThrow();
	const { segments, receipt } = applySegmentVisualDecision([prior, segment], track, request)!;
	expect(segments[0]).toBe(prior);
	expect(segments[1]).toMatchObject({ text, range: segment.range, criteriaRevision: 3, targets: [
		{ ...segment.targets[0], ...visual, userCriteriaRevision: 3 }, segment.targets[1],
	] });
	expect(receipt).toMatchObject({ segmentId: "seg-6", targetId: "sheath", userMessageId: "answer", criteriaRevision: 3, visual });
	expect(track.skips).toHaveLength(0);
	expect(applySegmentVisualDecision(segments, { ...track, gap: undefined, visualCriteriaChanges: [receipt] }, request)).toBeUndefined();
});
