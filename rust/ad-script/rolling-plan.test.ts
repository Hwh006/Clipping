import { expect, test } from "bun:test";
import { activateRollingSkill, modelSkillPrompt } from "../../skills/registry.mjs";
import { adjustmentPlanRequest } from "./rolling-adjustment";
import type { RollingSkillPrompt } from "./rolling-agent";
import { currentAudioWindow, currentPictureScope, planRequest, readCurrentPlan, replacementExclusions, type PlanInput } from "./rolling-plan";

const loadSkill: RollingSkillPrompt = (name, references) => modelSkillPrompt(activateRollingSkill(name, references));
const prefix = "😀先看这里。\r\n";
const phrase = "先看这里。";
const text = prefix + phrase + " ";
const input: PlanInput = {
	projectId: "project", taskId: "task", segmentId: "s1", revision: 1, cursor: 0,
	copy: { text, revision: 1, source: "user", skuId: "sku", retain: [] },
	instruction: "按稿生成" + text, completed: [],
};
const output = { captions: [prefix], meaning: "先展示结构",
	targets: [{ description: "看清结构", level: "must", tags: [], searchTerms: ["展示"] }] };

test("planning receives one complete manuscript and can return only the current exact prefix", () => {
	const prompt = planRequest(input, loadSkill).prompt;
	expect(prompt.split(JSON.stringify(text))).toHaveLength(2);
	const first = readCurrentPlan(input, output);
	expect(first.segment.range).toEqual({ start: 0, end: prefix.length });
	expect(() => readCurrentPlan(input, { ...output, segments: [] })).toThrow();
	expect(() => readCurrentPlan(input, { ...output, captions: [phrase] })).toThrow();
	expect(() => readCurrentPlan({ ...input, cursor: prefix.length }, output)).toThrow();
});

test("generation loads the current-segment rules and its example passes actual caption and cue validation", () => {
	const { systemPrompt, outputSchema } = planRequest(input, loadSkill);
	expect(systemPrompt).toContain("【generation-plan.md】");
	expect(systemPrompt).toContain("【visual-targets.md】");
	expect(systemPrompt).toContain("【narration-alignment.md】");
	expect(systemPrompt).not.toMatch(/【(adjustment-plan|plan-revision|conditions)\.md】|contextSegmentIds|N3|N4/);
	const example = JSON.parse(systemPrompt.split("```json")[1].split("```")[0]);
	expect(Object.keys(example)).toEqual(outputSchema.required);
	const plan = readCurrentPlan({ ...input, copy: { ...input.copy, text: "轻轻一按，轻轻一按就出液。" } }, example);
	expect(plan.segment.targets[0].quote).toBe("轻轻一按就出液");

	const constraints = { catalogTags: ["展示对象/泵头"] };
	const retry = planRequest({ ...input, constraints, feedback: "保留跨句动作" }, loadSkill);
	expect(retry.systemPrompt).toContain("【conditions.md】");
	expect(retry.systemPrompt).toContain("【plan-revision.md】");
	const retained = planRequest({ ...input, constraints,
		pictureScope: { range: { start: 0, end: prefix.length }, replace: false } }, loadSkill);
	expect(retained.systemPrompt).not.toContain("【conditions.md】");
});

test("adjustment loads the scoped task and acceptance rules without generation instructions", () => {
	const request = { instruction: "只调音量", scope: {}, timeline: [], feedback: "保留字幕" };
	const { prompt, systemPrompt, outputSchema } = adjustmentPlanRequest(request, loadSkill);
	expect(JSON.parse(prompt)).toEqual(request);
	expect(systemPrompt).toContain("【adjustment-plan.md】");
	expect(systemPrompt).toContain("【plan-revision.md】");
	expect(systemPrompt).not.toMatch(/【(generation-plan|visual-targets|narration-alignment)\.md】|captions|N3|N4/);
	const example = JSON.parse(systemPrompt.split("```json")[1].split("```")[0]);
	expect(Object.keys(example)).toEqual(outputSchema.required);
	expect(example.tasks.length).toBeGreaterThan(0);
	expect(example.acceptance.length).toBeGreaterThan(0);
});

test("a retained two-card segment can neither be split nor swallowed by its replaced neighbour", () => {
	const cards = [0, 1, 2].map(i => ({ replace: !i, segmentId: i ? "retained" : "s1",
		range: { start: i * phrase.length, end: (i + 1) * phrase.length }, keepAssetIds: ["a" + i] }));
	const copy = { ...input.copy, text: phrase.repeat(3) };
	const scoped = { ...input, copy, pictureScope: currentPictureScope(cards, 0) };
	expect(() => readCurrentPlan(scoped, { ...output, captions: [phrase, phrase] })).toThrow("授权");
	const first = readCurrentPlan(scoped, { ...output, captions: [phrase] });
	expect(replacementExclusions(cards, first.segment.range, ["other"])).toEqual(["other", "a0"]);
	const next = { ...scoped, segmentId: "retained", cursor: phrase.length, pictureScope: currentPictureScope(cards, phrase.length),
		completed: [{ id: "s1", range: first.segment.range, timeline: { basis: "estimated" as const, startSec: 0, endSec: 1 }, pictures: [] }] };
	expect(() => readCurrentPlan(next, { ...output, captions: [phrase] })).toThrow("授权");
	const last = readCurrentPlan(next, { ...output, captions: [phrase, phrase] });
	expect(last.segment.range).toEqual({ start: phrase.length, end: copy.text.length });
	expect(replacementExclusions(cards, last.segment.range, [])).toEqual([]);
	expect(currentPictureScope(cards.map(c => ({ ...c, replace: true })), 0)).toBeUndefined();
});

test("repeated utterances stay aligned to the correct UTF-16 range and never shift an earlier placement", () => {
	const first = readCurrentPlan(input, output);
	const second = readCurrentPlan({ ...input, segmentId: "s2", cursor: prefix.length,
		completed: [{ id: "s1", range: first.segment.range, timeline: { basis: "audio-aligned", startSec: 0, endSec: 4 }, pictures: [] }],
	}, { ...output, captions: [phrase + " "] });
	expect(first.segment.text + second.segment.text).toBe(text);
	const source = { durationSec: 9, words: Array.from("先看这里先看这里",
		(text, index) => ({ text, startSec: index, endSec: index + 1 })) };
	expect(currentAudioWindow(text, first, 0, source).timeline.endSec).toBe(4);
	expect(currentAudioWindow(text, second, 4, source).timeline).toEqual({ startSec: 4, endSec: 9 });
	expect(() => currentAudioWindow(text, second, 5, source)).toThrow();
	expect(() => currentAudioWindow(text, first, 0, { ...source, words: [] })).toThrow();
});

test("spoken cues use the quoted words and preserve pauses without stretching subtitles", () => {
	const target = { ...output.targets[0], quote: "看这里" };
	const first = readCurrentPlan(input, { ...output, targets: [target] });
	expect(first.segment.targets[0].quote).toBe("看这里");
	expect(() => readCurrentPlan(input, { ...output, targets: [{ ...target, quote: "其他内容" }] })).toThrow("口播");
	const source = { durationSec: 12, words: Array.from("先看这里先看这里", (text, i) => ({
		text, startSec: i < 4 ? i + 0.5 : i + 2, endSec: i < 4 ? i + 1 : i + 3,
	})) };
	const cut = currentAudioWindow(text, first, 0, source);
	expect(cut.timeline).toEqual({ startSec: 0, endSec: 6 });
	expect(cut.subtitles[0].timeline).toEqual({ startSec: 0.5, endSec: 4 });
	expect(currentAudioWindow(text, first, 0, { subtitles: cut.subtitles }).timeline)
		.toEqual({ startSec: 0.5, endSec: 4 });
	expect(() => currentAudioWindow(text, first, 0, { words: source.words.slice(0, 4), durationSec: 12 })).toThrow();
});
