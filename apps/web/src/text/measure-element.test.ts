import { expect, test } from "bun:test";
import { buildSemanticSubtitle } from "@/lib/ad-timeline/semantic-elements";
import { buildTextLayoutParamsFromElement, measureTextElement } from "./measure-element";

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

test("较长的语义字幕在竖屏中完整显示，普通文本沿用设置的字号", () => {
	const content = "处理鸡肉、鱼蟹这些食材也更顺手";
	const canvas = { width: 1080, height: 1920 };
	const subtitle = buildSemanticSubtitle({
		card: {
			range: { start: 0, end: content.length },
			timeline: { startSec: 1, endSec: 3 },
		},
		content,
		rowId: "segment",
		canvas,
	});
	const canvasContext = {
		font: "",
		save() {},
		restore() {},
		measureText(line: string) {
			const fontSize = Number(this.font.match(/([\d.]+)px/)?.[1]);
			return { width: line.length * fontSize };
		},
	};
	const measure = (element: typeof subtitle) => measureTextElement({
		element,
		canvasWidth: canvas.width,
		canvasHeight: canvas.height,
		localTime: 0,
		ctx: canvasContext as unknown as CanvasRenderingContext2D,
	});

	expect(measure({ ...subtitle, ad: undefined }).block.maxWidth).toBeGreaterThan(canvas.width);
	const measured = measure(subtitle);
	expect(measured.visualRect.width).toBeLessThan(canvas.width);
	expect(measured.lines).toEqual([content]);
});
