import { expect, test } from "bun:test";
import {
	confirmsSemanticEdit,
	semanticEditRequest,
	versionRestoreConflict,
} from "./semantic-edit-request";
import { acceptsConfirmation } from "./tool-registry";
import { SEMANTIC_CUT_FORMAT } from "./semantic-cut";

test("整版快照校验保留局部动作范围，条件中的段号不限定其后整版操作", () => {
	expect(versionRestoreConflict("恢复到 V1", 1, 3)).toBeUndefined();
	expect(versionRestoreConflict("我想沿用上一版整条成片", 2, 3)).toBeUndefined();
	expect(versionRestoreConflict("如果只有开头变了，就把整片还原到 V1", 1, 3)).toBeUndefined();
	expect(versionRestoreConflict("如果只有开头变了，就把开头还原到 V1", 1, 3)).toBeTruthy();
	expect(versionRestoreConflict("恢复第2段到 V1", 1, 3)).toBeTruthy();
	expect(versionRestoreConflict("用 V2 的完整成片", 1, 3)).toBeTruthy();
	expect(versionRestoreConflict("沿用上一个版本的整条成片", 1, 3)).toBeTruthy();
});

test("换片预览、直接授权和方案确认彼此独立", () => {
	const preview = "只看换片方案：把剪蟹那段换掉";
	const execute = "把剪蟹那段缩到两秒";
	expect(semanticEditRequest(preview)).toEqual({
		kind: "replace",
		target: { query: "剪蟹" },
		preview: true,
	});
	expect(semanticEditRequest(execute)).toEqual({
		kind: "replace",
		target: { query: "剪蟹" },
		preview: false,
		requestedSeconds: 2,
	});
	expect(semanticEditRequest("把第3段的剪蟹那段换掉")?.kind).toBe("replace");
	expect(semanticEditRequest("第3段用了哪条原片？")?.kind).toBe("sources");
	expect(semanticEditRequest("不要把剪蟹那段换掉")).toBeUndefined();
	const input = { format: SEMANTIC_CUT_FORMAT };
	const user = { kind: "user-message", id: "turn" };
	expect(
		acceptsConfirmation(
			"timeline_replace_shot",
			"chat",
			{ ...user, text: preview },
			input,
		),
	).toBe(false);
	expect(
		acceptsConfirmation(
			"timeline_replace_shot",
			"chat",
			{ ...user, text: execute },
			input,
		),
	).toBe(true);
	expect(confirmsSemanticEdit("确认执行方案")).toBe(true);
	expect(
		acceptsConfirmation(
			"timeline_replace_shot",
			"chat",
			{ ...user, text: "确认执行方案" },
			input,
		),
	).toBe(false);
	expect(
		acceptsConfirmation(
			"timeline_replace_shot",
			"chat",
			{ ...user, text: "确认执行方案" },
			{ ...input, proposalId: "previous" },
		),
	).toBe(true);
	const expansion = { ...input, expandedEndSec: 7 };
	expect(
		acceptsConfirmation(
			"timeline_replace_shot",
			"chat",
			{ ...user, text: execute },
			expansion,
		),
	).toBe(false);
	expect(
		acceptsConfirmation(
			"timeline_replace_shot",
			"chat",
			{ ...user, text: "确认执行方案" },
			{ ...expansion, proposalId: "previous" },
		),
	).toBe(true);
});

test("局部改稿保持用户引用和替换文字的精确边界", () => {
	expect(
		semanticEditRequest("把「处理鱼蟹也更顺手」改成「剪鸡和剪鱼也顺手」"),
	).toEqual({
		kind: "copy",
		original: "处理鱼蟹也更顺手",
		replacement: "剪鸡和剪鱼也顺手",
		preview: false,
	});
	expect(semanticEditRequest("删掉「蟹」")).toEqual({
		kind: "copy",
		original: "蟹",
		replacement: "",
		preview: false,
	});
	expect(semanticEditRequest("如何把「蟹」改成「鱼」")).toBeUndefined();
});

test("历史来源和当前目标分别解析，整版恢复使用指定版本", () => {
	expect(semanticEditRequest("把开场弹簧那段换成 V1 的开合画面")).toEqual({
		kind: "reference",
		target: { query: "弹簧", segmentNumber: 1 },
		source: { query: "开合" },
		sourceVersion: 1,
		preview: false,
	});
	expect(semanticEditRequest("回到 V1")).toEqual({
		kind: "restore",
		sourceVersion: 1,
		preview: false,
	});
	expect(semanticEditRequest("查看 V1 画面来源")).toEqual({
		kind: "sources",
		target: {},
		sourceVersion: 1,
	});
});

test("补片请求定位已有待补目标，带否定的请求不授权写入", () => {
	expect(semanticEditRequest("把缺的剪鱼补上")).toEqual({
		kind: "fill",
		target: { query: "剪鱼" },
		preview: false,
	});
	expect(semanticEditRequest("补上第3段缺的剪鱼")).toEqual({
		kind: "fill",
		target: { query: "剪鱼", segmentNumber: 3 },
		preview: false,
	});
	expect(semanticEditRequest("先不要把缺的剪鱼补上")).toBeUndefined();
});

test("撤销对应同一任务的单次调整，纯预览和来源错误均不授权写入", () => {
	expect(semanticEditRequest("撤销第一次调整")).toEqual({ kind: "undo", ordinal: 1, preview: false });
	expect(semanticEditRequest("撤回刚才的换片")).toMatchObject({ kind:"undo",ordinal:"last",filter:"picture" });
	expect(semanticEditRequest("不要刚才那次换片")).toMatchObject({ kind: "undo", ordinal: "last", filter: "picture" });
	const input = { format: SEMANTIC_CUT_FORMAT, editOrdinal: 1, originalOperationId: "the-first-edit" };
	const source = { kind: "user-message", id: "undo-turn", text: "撤销第一次调整" };
	expect(acceptsConfirmation("timeline_undo_edit", "chat", source, input)).toBe(true);
	expect(acceptsConfirmation("timeline_undo_edit", "chat", { ...source, text: "撤销第二次调整" }, input)).toBe(false);
	expect(acceptsConfirmation("timeline_undo_edit", "chat", { ...source, text: "只看方案：撤销第一次调整" }, input)).toBe(false);
	expect(acceptsConfirmation("timeline_undo_edit", "chat", { ...source, kind: "model" }, input)).toBe(false);
});

test("明确换片保留编号和新画面，用户可以要求回退", () => {
	const request = "将第三段的视频内容换成剪鱼的";
	expect(semanticEditRequest(request)).toEqual({
		kind: "replace", target: { segmentNumber: 3 }, visual: "剪鱼的", preview: false,
	});
	expect(semanticEditRequest("只看方案：" + request)).toMatchObject({ preview: true });
	expect(semanticEditRequest("第三段改成「新品上线」")).toBeUndefined();
	expect(semanticEditRequest("回退上一次换片")).toMatchObject({ kind: "undo", ordinal: "last", filter: "picture", preview: false });
	expect(semanticEditRequest("回退到 V1")).toMatchObject({ kind: "restore", sourceVersion: 1, preview: false });
});
