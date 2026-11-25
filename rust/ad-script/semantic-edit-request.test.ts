import { expect, test } from "bun:test";
import {
	confirmsSemanticEdit,
	semanticEditRequest,
} from "./semantic-edit-request";
import { acceptsConfirmation } from "./tool-registry";
import { SEMANTIC_CUT_FORMAT } from "./semantic-cut";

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
});
