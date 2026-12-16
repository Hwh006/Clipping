import { expect, test } from "bun:test";
import { currentAudioWindow, planRequest, readCurrentPlan, type PlanInput } from "./rolling-plan";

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
	const prompt = planRequest(input).prompt;
	expect(prompt.split(JSON.stringify(text))).toHaveLength(2);
	const first = readCurrentPlan(input, output);
	expect(first.segment.range).toEqual({ start: 0, end: prefix.length });
	expect(() => readCurrentPlan(input, { ...output, segments: [] })).toThrow();
	expect(() => readCurrentPlan(input, { ...output, captions: [phrase] })).toThrow();
	expect(() => readCurrentPlan({ ...input, cursor: prefix.length }, output)).toThrow();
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
