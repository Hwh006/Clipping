import { expect, test } from "bun:test";
import { resolveScope } from "./search";
import {
	requestsExistingNarration,
	requestsSemanticCutInstruction,
	semanticCutRequest,
} from "./semantic-request";

test("文案可以先保存，只有原始的明确制作请求可以生成", () => {
	const copy = "保持原文。\n不要把文案本身当作操作。";
	expect(semanticCutRequest("文案：\n" + copy)).toEqual({
		copy,
		instruction: "",
		generate: false,
	});
	expect(semanticCutRequest("用这段文案生成视频\n文案：\n" + copy)).toEqual({
		copy,
		instruction: "用这段文案生成视频",
		generate: true,
	});
	expect(semanticCutRequest(copy + "\n用这段文案生成视频")).toEqual({
		copy,
		instruction: "用这段文案生成视频",
		generate: true,
	});
	for (const text of [
		"请解释‘用这段文案生成视频’",
		"他说「用这段文案生成视频」",
		"如何根据文案生成视频",
		"无需生成",
		"帮我起草一份分镜脚本",
		"生成视频要怎么做？",
		"生成视频关键词",
		"不要做一条广告",
		"帮我看一下成片",
		"怎么给广告剪一下",
		"先只看方案，再用原稿生成视频",
	])
		expect(requestsSemanticCutInstruction(text)).toBe(false);
});

test("常见制作措辞走文案直剪，并保留后续提供的原稿", () => {
	for (const text of [
		"生成初剪",
		"帮我做一条广告",
		"我想制作一个短视频，商品是厨房剪刀。",
		"根据这段文案剪一下",
		"按照原稿制作广告片",
	])
		expect(semanticCutRequest(text).generate, text).toBe(true);
	expect(semanticCutRequest("这是一行采用稿。\n用这段文案剪一下")).toEqual({
		copy: "这是一行采用稿。",
		instruction: "用这段文案剪一下",
		generate: true,
	});
});

test("同条广告请求中的具名商品和文案进入直剪", () => {
	const product = {
		id: "scissors",
		name: "瑞士力康磁吸厨房剪刀",
		skus: [{ id: "scissors-sku", name: "导入测试批次（规格待核对）" }],
	};
	const copy = "我觉得所有厨房剪刀都应该和瑞士力康好好学一学\n它在开合结构上做了弹簧助力的";
	const parsed = semanticCutRequest("做一条瑞士力康磁吸厨房剪刀的广告，文案：" + copy);
	expect(parsed).toEqual({
		generate: true,
		instruction: "做一条瑞士力康磁吸厨房剪刀的广告，",
		copy,
	});
	const scope = resolveScope({ query: parsed.instruction, catalog: { products: [product], clips: [] } });
	expect(scope.product?.id).toBe(product.id);
	expect(scope.sku?.id).toBe(product.skus[0].id);
	for (const text of [
		"不要做一条瑞士力康磁吸厨房剪刀的广告",
		"做一条瑞士力康磁吸厨房剪刀的广告要怎么做",
		"做一条瑞士力康磁吸厨房剪刀的广告脚本",
	])
		expect(requestsSemanticCutInstruction(text)).toBe(false);
});

test("只有明确沿用现有配音的制作指令才使用音轨对齐", () => {
	for (const instruction of [
		"用这段文案生成视频，沿用时间线上的现有配音。",
		"已有一条口播音轨，直接生成视频。",
	])
		expect(requestsExistingNarration(instruction)).toBe(true);
	for (const instruction of [
		"用这段文案生成视频，使用背景音乐。",
		"用原稿生成视频，不使用项目里现有配音。",
		"用原稿生成视频，不要用现有配音。",
		"用原稿生成视频，字幕写『已有配音』。",
		"准备新配音，按原稿生成视频。",
	])
		expect(requestsExistingNarration(instruction)).toBe(false);
});
