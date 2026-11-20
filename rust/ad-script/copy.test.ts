import { expect, test } from "bun:test";
import {
	asksCopyOptimization,
	checkedCopy,
	copyFromMessage,
	copyLocal,
	declinedCopy,
	planCopy,
	retainedLines,
} from "./copy";
import { draftLocal, amendLocal } from "./draft";
import { pickClip } from "./search";
import type { DraftInput } from "./types";

const input: DraftInput = {
	query: "剪刀",
	productId: "P",
	skuId: "R",
	existingScript:
		"第1镜：画面：剪肉；字幕：剪肉\n第2镜：画面：洗刀；字幕：冲洗",
	catalog: {
		products: [
			{
				id: "P",
				name: "剪刀",
				skus: [
					{ id: "R", name: "红柄款" },
					{ id: "B", name: "黑柄款" },
				],
			},
		],
		clips: [
			{
				id: "meat",
				productId: "P",
				skuId: "R",
				sourceName: "meat.mp4",
				label: "剪肉",
				sourceIn: 0,
				sourceOut: 8,
				previewUrl: "/preview",
				sourceUrl: "/media",
				tags: ["操作演示/剪肉"],
			},
		],
	},
};
test("采用原文、保留句、优化和缺文案分别识别", () => {
	const text = "剪肉。剪肉。用后冲洗。";
	const request = "文案：「" + text + "」，必须原样保留「用后冲洗。」";
	expect(copyFromMessage(request)).toBe(text);
	expect(retainedLines(request)).toEqual(["用后冲洗。"]);
	expect(asksCopyOptimization(request)).toBe(false);
	expect(asksCopyOptimization(request + "，请优化文案")).toBe(true);
	const spec = {
		mode: "optimize" as const,
		original: text,
		retain: ["用后冲洗。"],
		goal: "剪肉",
		targetSeconds: 4,
	};
	expect(copyLocal(spec).text).toBe("剪肉。用后冲洗。");
	expect(() => checkedCopy({ text: "剪肉。" }, spec)).toThrow("保留句");
	expect(() => checkedCopy({ text: "用后冲洗。只要99元。" }, spec)).toThrow(
		"数值",
	);
	expect(declinedCopy("没有现成文案")).toBe(true);
	expect(
		copyLocal({ ...spec, mode: "compose", original: "", retain: [] }).text,
	).toBe("剪肉");
});
test("20 字时长进入真实选段，无口播镜保留动作依据与总时长差异", () => {
	const original = "一二三四五六七八九十一二三四五六七八九十";
	const draft = draftLocal(input);
	const result = planCopy(
		draft.shots,
		{ text: original, source: "user", retain: [original] },
		10,
	);
	expect(result.shots[0].voiceover).toBe(original);
	expect(result.shots[0].duration).toBe(4);
	expect(result.shots[1].timingBasis).toContain("画面");
	expect(result.timing.difference).toBe(result.timing.seconds - 10);
	const selected = pickClip(
		{ ...result.shots[0], candidateIds: ["meat"] },
		input.catalog,
	);
	expect(selected!.sourceOut - selected!.sourceIn).toBe(4);
});
test("仅改明确镜头的 SKU，其他镜头逐字段保留", () => {
	const shots = draftLocal(input).shots;
	const result = amendLocal({ ...input, shots, query: "把第二镜换成黑柄款" });
	expect(result.shots[0]).toEqual(shots[0]);
	expect(result.shots[1].skuId).toBe("B");
});
