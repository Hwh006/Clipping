import { expect, test } from "bun:test";
import { buildSemanticSubtitle } from "@/lib/ad-timeline/semantic-elements";
import { buildTextLayoutParamsFromElement } from "./measure-element";

test("语义字幕显示时忽略文案范围末尾的换行，保留卡内换行和原文", () => {
	const content = "剪刀开合\n弹簧助力\n";
	const subtitle = buildSemanticSubtitle({
		card: {
			range: { start: 0, end: content.length },
			timeline: { startSec: 1, endSec: 3 },
		},
		content,
		rowId: "segment",
		canvas: { width: 1920, height: 1080 },
	});

	expect(buildTextLayoutParamsFromElement({ element: subtitle }).content).toBe(
		"剪刀开合\n弹簧助力",
	);
	expect(subtitle.params.content).toBe(content);
	expect(
		buildTextLayoutParamsFromElement({ element: { ...subtitle, ad: undefined } })
			.content,
	).toBe(content);
});
