import { expect, test } from "bun:test";
import { visualDispatchCondition } from "./visual-dispatch-condition";
import { SEMANTIC_CUT_FORMAT } from "./semantic-cut";
import { acceptsConfirmation } from "./tool-registry";

test("extracts the user's conditional visual, exact shot ordinal and no-write fallback", () => {
	const source = "找到清楚的剪鸡特写，就换掉第二镜，找不到就保留原镜头。";
	expect(visualDispatchCondition(source)).toEqual({
		source,
		visual: "清楚的剪鸡特写", shotNumber: 2, editMessage: "把第 2 镜换成清楚的剪鸡特写", keepsOriginal: true,
	});
	expect(visualDispatchCondition("如果查到剪鸡特写才把第 12 个镜头换掉；没找到剪鸡特写，就先保持原样")?.shotNumber).toBe(12);
	expect(visualDispatchCondition("找到剪鸡特写就换第2镜")?.keepsOriginal).toBe(false);
});

test("cannot authorize a different action, an unresolved target, or a preview", () => {
	for (const query of [
		"找到剪鸡特写就换，找不到保留原镜头",
		"找到剪鸡特写就换掉第二镜，找不到再考虑换别的",
		"找到剪鸡特写就换掉第二镜，没找到切菜特写就保持原样",
		"找到剪鸡特写就换掉第二镜，找不到就删除第二镜",
		"找到剪鸡特写就换第二镜，暂不应用",
		"先看方案，找到剪鸡特写就换第二镜",
		"找到剪鸡特写并且用户确认后才替换画面，就换第二镜",
		"找到剪鸡特写就换掉第二镜，再把第三镜删掉",
		"找到剪鸡特写就换掉第二镜？",
		"文案：找到剪鸡特写就换掉第二镜，找不到保留原镜头",
		"找到剪鸡特写就换掉第零镜",
	]) expect(visualDispatchCondition(query)).toBeUndefined();
});

test("conditional replacement confirmation is tied to the original user condition and target", () => {
	const text = "找到清楚的剪鸡特写，就换掉第二镜，找不到就保留原镜头。";
	const source = { kind: "user-message", id: "operation", text };
	const input = {
		format: SEMANTIC_CUT_FORMAT, target: { segmentId: "segment", elementId: "picture" },
		verifiedVisualCondition: { visual: "清楚的剪鸡特写", shotNumber: 2 },
	};
	expect(acceptsConfirmation("timeline_replace_shot", "chat", source, input)).toBe(true);
	expect(acceptsConfirmation("timeline_restore", "chat", source, input)).toBe(false);
	expect(acceptsConfirmation("timeline_replace_shot", "chat", source, { ...input, target: undefined })).toBe(false);
	expect(acceptsConfirmation("timeline_replace_shot", "chat", source, { ...input, verifiedVisualCondition: { visual: "剪蟹", shotNumber: 2 } })).toBe(false);
	expect(acceptsConfirmation("timeline_replace_shot", "chat", { ...source, text: "只看方案，" + text }, input)).toBe(false);
});
