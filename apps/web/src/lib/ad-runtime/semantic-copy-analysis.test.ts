import { expect, test } from "bun:test";
import { VisualNeedLocationError } from "../../../../../rust/ad-script/semantic-copy";
import { analyzeSemanticCopy } from "./semantic-copy-analysis";
import type { ProductionVisualMemory } from "../../../../../rust/ad-script/production-memory-conflict";

const product = { name: "厨房剪刀", skuId: "sku", skuName: "白柄" };
const skill = {
	name: "storyboard" as const,
	version: "fixture",
	body: "固定回包测试用规则。",
};
const makeRow = ({
	id,
	text,
	description,
	contextSegmentIds = [],
}: {
	id: string;
	text: string;
	description: string;
	contextSegmentIds?: string[];
}) => ({
	id,
	text,
	meaning: description,
	catalogTags: true,
	start: null,
	end: null,
	duration: null,
	contextSegmentIds,
	targets: [{ description, level: "support", tags: [] }],
});

test("N3 receives the confirmed visual decision separately from the unchanged adopted manuscript", async () => {
	const copy = { text: "展示剪切过程。", skuId: "sku", revision: 3, source: "user" as const, retain: [] };
	const requirement = { id: "rule", revision: 3, content: "采用平视全景", scope: "开头", status: "effective" as const };
	const visualMemory: ProductionVisualMemory = { taskId: "task-a", effectiveRequirements: [requirement],
		confirmedDecisions: [{ questionId: "question", decision: "keep_requirement", requestQuote: "开头用近景",
			answerText: "按长期要求用平视全景", requirement }] };
	const result = await analyzeSemanticCopy({ input: { copy, criteriaRevision: 1, catalogTags: [], shotRequests: [], visualMemory },
		product, skill, signal: new AbortController().signal, model: async ({ prompt }) => {
			expect(prompt).toContain(JSON.stringify(visualMemory));
			expect(prompt).toContain(JSON.stringify(copy.text));
			return { segments: [makeRow({ id: "intro", text: copy.text, description: requirement.content })] };
		} });
	expect(result.segments[0].text).toBe(copy.text);
});

test("一个采用段保留原文，各细分目标带自己的检索词", async () => {
	const clauses = ["它配有自磨刃设计，", "每次开合都能辅助打磨，用起来很顺畅。"];
	const copy = { text: clauses.join(""), skuId: "sku", revision: 3, source: "user" as const, retain: [] };
	const result = await analyzeSemanticCopy({
		input: { copy, criteriaRevision: 1, catalogTags: [], shotRequests: [] },
		product,
		skill,
		signal: new AbortController().signal,
		model: async () => ({ segments: [{
			...makeRow({ id: "mechanism", text: copy.text, description: "卖点与用法" }),
			targets: [
				{ description: "看清所指刃口", quote: clauses[0], level: "must", tags: [], searchTerms: [" 刃口 ", "刃口", "刃面"] },
				{ description: "看清开合时的刃面配合", quote: clauses[1], level: "must", tags: [], searchTerms: ["开合", "刃面贴合"] },
			],
		}] }),
	});
	expect(result.segments).toHaveLength(1);
	expect(result.segments[0].text).toBe(copy.text);
	expect(result.segments[0].targets.map(({ quote, searchTerms }) => ({ quote, searchTerms }))).toEqual([
		{ quote: clauses[0], searchTerms: ["刃口", "刃面"] },
		{ quote: clauses[1], searchTerms: ["开合", "刃面贴合"] },
	]);
});

test("三种排版进入同一文案分析契约，原文范围保留换行和标点，实拍要求交给所属段", async () => {
	for (const texts of [
		[
			"这把剪刀我很推荐。",
			"这个弹簧让开合更顺手。",
			"这样处理鸡肉、鱼蟹都方便。",
		],
		[
			"这把剪刀我很推荐。\n",
			"这个弹簧让开合更顺手。\n",
			"这样处理鸡肉、鱼蟹都方便。",
		],
		[
			"这把剪刀我很推荐。",
			"这个弹簧\n让开合更顺手。",
			"这样处理鸡肉、鱼蟹都方便。",
		],
	]) {
		const copy = {
			text: texts.join(""),
			skuId: "sku",
			revision: 3,
			source: "optimize" as const,
			retain: [texts[0]],
			visualNeeds: [
				{ line: texts[1].trim(), requirement: "松手后手柄回弹", clipId: "" },
			],
		};
		const productionRequest = {taskId: "task-a", sourceMessageId: "user-a", text: "结尾的举例可选其中一种实拍。"};
		const result = await analyzeSemanticCopy({
			input: { copy, criteriaRevision: 1, catalogTags: [], shotRequests: [], productionRequest },
			product,
			skill,
			signal: new AbortController().signal,
			model: async ({ prompt, outputSchema }) => {
				expect(prompt).toContain(JSON.stringify(copy.text));
				expect(prompt).toContain(JSON.stringify(productionRequest));
				expect(prompt).toContain("版本 fixture");
				expect(outputSchema).toHaveProperty("properties.segments");
				return {
					segments: [
						makeRow({ id: "intro", text: texts[0], description: "推荐" }),
						makeRow({
							id: "mechanism",
							text: texts[1],
							description: "弹簧结构",
						}),
						makeRow({
							id: "use",
							text: texts[2],
							description: "剪鸡鱼蟹",
							contextSegmentIds: ["mechanism"],
						}),
					],
				};
			},
		});
		expect(result.copyRevision).toBe(3);
		expect(result.segments.map((segment) => segment.meaning)).toEqual([
			"推荐",
			"弹簧结构",
			"剪鸡鱼蟹",
		]);
		expect(
			result.segments
				.map(({ range }) => copy.text.slice(range.start, range.end))
				.join(""),
		).toBe(copy.text);
		expect(result.segments[1].targets[1]).toMatchObject({
			description: "松手后手柄回弹",
			level: "must",
			visualNeedIndices: [0],
		});
		expect(result.segments[2].contextSegmentIds).toEqual(["mechanism"]);
	}
});

test("重复实拍原文先要求定位，指定位置后按所选段绑定", async () => {
	const copy = {
		text: "悬挂方便。悬挂方便。",
		skuId: "sku",
		revision: 2,
		source: "user" as const,
		retain: [],
		visualNeeds: [
			{ line: "悬挂方便。", requirement: "松手后仍悬挂", clipId: "" },
		],
	};
	const model = async () => ({
		segments: [
			makeRow({ id: "a", text: "悬挂方便。", description: "展示" }),
			makeRow({ id: "b", text: "悬挂方便。", description: "展示" }),
		],
	});
	const options = {
		product,
		skill,
		model,
		signal: new AbortController().signal,
	};
	const input = {
		copy,
		criteriaRevision: 1,
		catalogTags: [],
		shotRequests: [],
	};
	await expect(
		analyzeSemanticCopy({ ...options, input }),
	).rejects.toBeInstanceOf(VisualNeedLocationError);
	await expect(
		analyzeSemanticCopy({ ...options, input }),
	).rejects.toMatchObject({
		candidates: [
			{ start: 0, end: 5 },
			{ start: 5, end: 10 },
		],
	});
	const located = {
		...copy,
		visualNeeds: [{ ...copy.visualNeeds[0], range: { start: 5, end: 10 } }],
	};
	const result = await analyzeSemanticCopy({
		...options,
		input: { ...input, copy: located },
	});
	expect(result.segments[0].targets).toHaveLength(1);
	expect(result.segments[1].targets[1].description).toBe("松手后仍悬挂");
});

test("整项实拍要求跨句时拒绝分开交付，保留连续内容后可关联", async () => {
	const copy = {
		text: "松手之后，\n剪刀还挂在原位。",
		skuId: "sku",
		revision: 1,
		source: "compose" as const,
		retain: [],
		visualNeeds: [
			{
				line: "松手之后，\n剪刀还挂在原位。",
				requirement: "松手后剪刀仍在原位",
				clipId: "",
			},
		],
	};
	const options = {
		input: { copy, criteriaRevision: 1, catalogTags: [], shotRequests: [] },
		product,
		skill,
		signal: new AbortController().signal,
	};
	await expect(
		analyzeSemanticCopy({
			...options,
			model: async () => ({
				segments: [
					makeRow({ id: "a", text: "松手之后，\n", description: "操作" }),
					makeRow({ id: "b", text: "剪刀还挂在原位。", description: "悬挂" }),
				],
			}),
		}),
	).rejects.toThrow("完整实拍要求跨文案段");
	const result = await analyzeSemanticCopy({
		...options,
		model: async () => ({
			segments: [
				makeRow({ id: "a", text: copy.text, description: "操作后的悬挂状态" }),
			],
		}),
	});
	expect(result.segments[0].targets[1]).toMatchObject({
		level: "must",
		description: copy.visualNeeds[0].requirement,
	});
});

test("用户指定结尾的画面放在开头不能通过校验", async () => {
	const text = "悬挂方便。";
	const copy = {
		text: text + text,
		skuId: "sku",
		revision: 1,
		source: "user" as const,
		retain: [],
	};
	const description = "松手后剪刀还挂在原处";
	const input = {
		copy,
		criteriaRevision: 2,
		catalogTags: [],
		shotRequests: [
			{ description, range: { start: text.length, end: copy.text.length } },
		],
	};
	const intro = makeRow({ id: "a", text, description: "悬挂展示" });
	const ending = makeRow({ id: "b", text, description: "结尾展示" });
	const required = { description, level: "must", tags: [] };
	const context = {
		input,
		product,
		skill,
		signal: new AbortController().signal,
	};
	await expect(
		analyzeSemanticCopy({
			...context,
			model: async () => ({
				segments: [{ ...intro, targets: [required] }, ending],
			}),
		}),
	).rejects.toThrow("所属文案段");
	const result = await analyzeSemanticCopy({
		...context,
		model: async () => ({
			segments: [intro, { ...ending, targets: [required] }],
		}),
	});
	expect(result.segments[1]).toMatchObject({ id: "b", criteriaRevision: 2 });
});

test("Pi N3 retries an invented tag once with the actual directory and preserves the adopted text", async () => {
	const copy = { text: "剪蟹更顺手。", skuId: "sku", revision: 2, source: "user" as const, retain: [] };
	const row = makeRow({ id: "crab", text: copy.text, description: "剪蟹壳" });
	let calls = 0;
	const result = await analyzeSemanticCopy({
		input: { copy, criteriaRevision: 3, catalogTags: ["厨房剪刀"], shotRequests: [] },
		product, skill, signal: new AbortController().signal, repairInvalidOutput: true,
		model: async ({ prompt }) => {
			const tags = ++calls === 1 ? ["不存在的标签"] : [];
			if (calls === 2) expect(prompt).toContain("上一轮校验失败");
			return { segments: [{ ...row, targets: [{ ...row.targets[0], tags }] }] };
		},
	});
	expect(calls).toBe(2);
	expect(result.segments[0].text).toBe(copy.text);
	expect(result.segments[0].targets[0].tags).toEqual([]);
});

test("N3 offers only catalog tags that its result validator accepts", async () => {
	const copy = { text: "剪鸡更顺手。", skuId: "sku", revision: 2, source: "user" as const, retain: [] };
	const row = makeRow({ id: "chicken", text: copy.text, description: "剪开整鸡" });
	const actionable = "内容类别/操作呈现/剪鸡";
	const oldCategory = "内容类别/食材处理演示";
	const result = await analyzeSemanticCopy({
		input: { copy, criteriaRevision: 3, catalogTags: [oldCategory, actionable, "展示对象/整鸡"], shotRequests: [] },
		product, skill, signal: new AbortController().signal,
		model: async ({ prompt }) => {
			expect(prompt).not.toContain(oldCategory);
			expect(prompt).toContain(JSON.stringify([actionable, "展示对象/整鸡"]));
			return { segments: [{ ...row, targets: [{ ...row.targets[0], tags: [actionable] }] }] };
		},
	});
	expect(result.segments[0].targets[0].tags).toEqual([actionable]);
});
