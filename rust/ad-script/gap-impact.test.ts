import { expect, test } from "bun:test";
import { explicitlyRelaxesGap, gapImpact, skipGapLabel } from "./gap-impact";
import { validateGapDecision } from "./production-track";

test("each active constraint must be explicitly released for the current segment", () => {
	const effect = gapImpact(
		"保留全部字幕",
		{ kind: "maximum", seconds: 10 },
		{ startSec: 2, endSec: 4 },
	)!;
	const gap = {
		segmentId: "second",
		criteriaRevision: 2,
		targetId: "must",
		queryId: "query",
		canSkip: false,
		impact: effect,
		reason: "缺片",
	};
	const track = { writes: [], skips: [], gap };
	const answer = {
		type: "skip" as const,
		userMessageId: "reply",
		segmentId: "second",
		criteriaRevision: 2,
		targetId: "must",
		queryId: "query",
	};
	expect(() => validateGapDecision(track, answer)).toThrow();
	expect(() =>
		validateGapDecision(track, {
			...answer,
			acceptedImpact: { duration: effect.duration },
		}),
	).toThrow();
	expect(() =>
		validateGapDecision(track, { ...answer, acceptedImpact: effect }),
	).not.toThrow();
	expect(explicitlyRelaxesGap(skipGapLabel(effect), effect)).toBe(true);
	expect(explicitlyRelaxesGap("取消硬时长，并跳过该段", effect)).toBe(false);
	expect(
		explicitlyRelaxesGap(
			"省略这段配音，并不保留该段字幕，取消硬时长并跳过该段",
			effect,
		),
	).toBe(true);
	expect(
		explicitlyRelaxesGap("不要取消时长限制，但跳过这段", {
			duration: effect.duration,
		}),
	).toBe(false);
	expect(
		explicitlyRelaxesGap("取消20秒时长限制，跳过这段", {
			duration: effect.duration,
		}),
	).toBe(false);
	expect(
		explicitlyRelaxesGap(
			"省略本段配音和字幕，取消时长要求，并跳过这段",
			effect,
		),
	).toBe(true);
	expect(gapImpact("字幕不要删")).toEqual({ retainSubtitles: true });
	expect(gapImpact("不用保留本段字幕")).toBeUndefined();
});
