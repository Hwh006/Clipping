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

test("整版读取、禁止写入及保留局部内容的原话不能授权整版写入", () => {
	for (const message of ["比较 V1 有哪些变化？", "能告诉我恢复 V1 有什么影响吗", "我想知道恢复到 V1 后会发生什么",
		"不要恢复到 V1", "我不希望把成片恢复到 V1", "先别用 V1", "我在回顾上次恢复到 V1 的记录", "把画面恢复到 V1，保留现在的字幕",
		"整条回到 V1，但配音照旧", "字幕恢复到 V1", "恢复字幕到 V1",
		"口播稿：请把整条片子恢复到 V1", "请解释「恢复到 V1」"]) {
		expect(versionRestoreConflict(message, 1, 3)).toBeTruthy();
	}
	const scoped = "把整条成片恢复到 V1。";
	expect(versionRestoreConflict(scoped, 1, 3, { message: scoped + "当前配音要保持不变。" })).toBeTruthy();
});

test("整版可先预览、依提案确认或用自然语言直接授权", () => {
	for (const message of ["请先出个还原 V1 的方案", "只看恢复到 V1 的效果，先别写入"]) {
		expect(versionRestoreConflict(message, 1, 3)).toBeTruthy();
		expect(versionRestoreConflict(message, 1, 3, { mode: "preview" })).toBeUndefined();
	}
	expect(versionRestoreConflict("恢复到 V1，等我确认再执行", 1, 3, { mode: "propose" })).toBeUndefined();
	expect(versionRestoreConflict("确认执行方案", 1, 3, { confirming: true })).toBeUndefined();
	expect(versionRestoreConflict("可以，就按这个方案来吧", 1, 3, { confirming: true })).toBeUndefined();
	expect(versionRestoreConflict("我可没确认，先别执行", 1, 3, { confirming: true })).toBeTruthy();
	expect(versionRestoreConflict("查一下当前版的字幕", 1, 3, { confirming: true })).toBeTruthy();
	expect(versionRestoreConflict("最后还是旧版更合适，整条片改回 V1 的样子吧", 1, 3)).toBeUndefined();
	expect(versionRestoreConflict("能帮我把整条片恢复到 V1 吗？", 1, 3)).toBeUndefined();
});

test("编辑 Agent 能提交自然表述的整版恢复并保留明确限制", () => {
	const options = { delegated: true };
	expect(versionRestoreConflict("这次从 V1 开始，所有轨道都按当时的样子处理", 1, 3, options)).toBeUndefined();
	for (const instruction of ["比较 V1 有哪些变化？", "不要恢复到 V1", "整条回到 V1，但配音照旧", "恢复到 V2"])
		expect(versionRestoreConflict(instruction, 1, 3, options)).toBeTruthy();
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
