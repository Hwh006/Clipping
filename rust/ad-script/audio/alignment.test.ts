import { expect, test } from "bun:test";
import { alignNarrationCaptions, type SpeechWord } from "./alignment";

function timed(text: string, startSec: number, step = 0.1): SpeechWord[] {
	return Array.from(text, (character, index) => ({
		text: character,
		startSec: startSec + index * step,
		endSec: startSec + (index + 1) * step,
	}));
}

test("confirmed wording and separate timed cards are preserved around silence and an isolated substitution", () => {
	const text = "用瑞士力康剪刀。试试。";
	const placements = alignNarrationCaptions({
		text, ranges: [{ start: 0, end: 8 }, { start: 8, end: text.length }],
		words: [...timed("用瑞士立康剪刀", 0), ...timed("试试", 1.2)], durationSec: 1.6,
	});
	expect(placements.map((card) => [text.slice(card.range.start, card.range.end), card.timing])).toEqual([
		["用瑞士力康剪刀。", "aligned"], ["试试。", "aligned"],
	]);
	expect(placements[0].timeline?.endSec).toBeCloseTo(0.7);
	expect(placements[1].timeline?.startSec).toBeCloseTo(1.2);
});

test("a short gap is apportioned without moving reliable card boundaries", () => {
	const text = "开场。需手动确认。中段词。结束。";
	const ranges = [{ start: 0, end: 3 }, { start: 3, end: 9 }, { start: 9, end: 13 }, { start: 13, end: 16 }];
	const placements = alignNarrationCaptions({
		text, ranges, words: [...timed("开场", 0, 0.25), ...timed("结束", 0.9)], durationSec: 1.2,
	});
	expect(placements.map((card) => card.timing)).toEqual(["aligned", "temporary", "temporary", "aligned"]);
	expect(placements[1].timeline?.startSec).toBe(0.5);
	expect(placements[1].timeline?.endSec).toBeCloseTo(0.75);
	expect(placements[2].timeline?.endSec).toBeCloseTo(0.9);
	expect(placements[3].timeline?.startSec).toBe(0.9);
});

test("a card between adjacent reliable cards remains pending when there is no space", () => {
	const placements = alignNarrationCaptions({
		text: "先开始然后结束",
		ranges: [{ start: 0, end: 3 }, { start: 3, end: 5 }, { start: 5, end: 7 }],
		words: timed("先开始结束", 0, 0.25), durationSec: 1.25,
	});
	expect(placements.map((card) => card.timing)).toEqual(["aligned", "pending", "aligned"]);
	expect(placements[1].timeline).toBeUndefined();
});

test("a grouped word cannot supply separate boundary timings or resolve an ambiguous repeated letter", () => {
	const placements = alignNarrationCaptions({
		text: "红红苹果",
		ranges: [0, 1, 2, 3].map((start) => ({ start, end: start + 1 })),
		words: [{ text: "红", startSec: 0, endSec: 0.2 }, { text: "苹果", startSec: 0.2, endSec: 0.6 }],
		durationSec: 1,
	});
	expect(placements.map((card) => card.timing)).toEqual(Array(4).fill("temporary"));
});

test("a cardinal number can map to speech without changing the written number", () => {
	const placements = alignNarrationCaptions({
		text: "每天用12次。",
		ranges: [{ start: 0, end: 6 }, { start: 6, end: 7 }],
		words: timed("每天用十二次", 0.1), durationSec: 1.2,
	});
	expect(placements[0].timing).toBe("aligned");
	expect(placements[0].timeline?.endSec).toBeCloseTo(0.7);
});

test("a retry adds reliable missing timestamps without moving previous reliable cards", () => {
	const text = "开场。中段。结束。";
	const ranges = [{ start: 0, end: 3 }, { start: 3, end: 6 }, { start: 6, end: 9 }];
	const first = alignNarrationCaptions({
		text, ranges, durationSec: 2, words: [...timed("开场", 0), ...timed("结束", 1.5)],
	});
	const retried = alignNarrationCaptions({
		text, ranges, durationSec: 2, priorAligned: first,
		words: [...timed("开场", 0.1), ...timed("中段", 0.8), ...timed("结束", 1.6)],
	});
	expect(retried.map((placement) => placement.timing)).toEqual(["aligned", "aligned", "aligned"]);
	expect(retried[0]).toEqual(first[0]);
	expect(retried[1].timeline?.startSec).toBe(0.8);
	expect(retried[2]).toEqual(first[2]);
});

test("a collapsed interior timestamp keeps verified card boundaries but cannot set a boundary", () => {
	const text = "做了弹簧助力的";
	const words = timed(text, 5, 0.125);
	words[1].startSec = words[1].endSec;
	const whole = alignNarrationCaptions({ text, words, durationSec: 7, ranges: [{ start: 0, end: text.length }] });
	expect(whole[0]).toMatchObject({ timing: "aligned", timeline: { startSec: 5, endSec: 5.875 } });
	const split = alignNarrationCaptions({ text, words, durationSec: 7, ranges: [{ start: 0, end: 2 }, { start: 2, end: text.length }] });
	expect(split.map((card) => card.timing)).toEqual(["temporary", "aligned"]);
});
