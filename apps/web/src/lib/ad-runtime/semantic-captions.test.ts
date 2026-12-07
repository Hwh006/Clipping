import { expect, test } from "bun:test";
import { activateDialogueSkill } from "../../../../../skills/registry.mjs";
import { semanticCaptionOptions } from "../../../../../rust/ad-script/semantic-caption-options";
import { countSubtitleCharacters } from "../../../../../rust/ad-script/semantic-cut";
import {
	assembleSemanticTimeline,
	type SemanticTimelineInput,
} from "../../../../../rust/ad-script/semantic-timeline";
import { planSemanticCaptions } from "./semantic-captions";

test("multiline narration offers a caption plan with whole phrases, including the brand and the following clause", () => {
	const text = [
		"我觉得所有厨房剪刀都应该和瑞士力康好好学一学",
		"它在开合结构上做了弹簧助力的",
		"这样剪食材的时候就轻松多了不用反复使劲捏",
		"处理鸡肉、鱼蟹这些食材也更顺手",
	].join("\n");
	const options = semanticCaptionOptions({
		id: "sample", text, range: { start: 0, end: text.length },
		criteriaRevision: 1, meaning: "剪刀使用体验", targets: [],
	});
	expect(options.every(({ cards }) =>
		cards.join("") === text && cards.every((card) => !/\n\s*\S/u.test(card)),
	)).toBe(true);
	expect(options.some(({ cards }) =>
		cards.some((card) => card.includes("瑞士力康")) &&
		cards.some((card) => card === "这样剪食材的时候") &&
		cards.some((card) => card.startsWith("就轻松多了")),
	)).toBe(true);
});

test("a line too short for its own caption can join an adjacent line", () => {
	const text = "试试\r\n把食材剪成小块";
	const options = semanticCaptionOptions({
		id: "sample", text, range: { start: 0, end: text.length },
		criteriaRevision: 1, meaning: "剪切示例", targets: [],
	});
	expect(options.length).toBeGreaterThan(0);
	for (const { cards } of options) {
		expect(cards.join("")).toBe(text);
		for (const card of cards) expect(countSubtitleCharacters(card)).toBeGreaterThanOrEqual(4);
	}
});

test("N4 生成阶段装载正式参考，按语义回包逐字还原字幕并使用宿主时码", async () => {
	const cards = [
		"我觉得所有厨房剪刀，",
		" 都应该和瑞士力康",
		"好好学一学。\r\n",
	];
	const text = cards.join("");
	const input: SemanticTimelineInput = {
		projectId: "p",
		taskId: "t",
		revision: 1,
		copy: { text, skuId: "sku", revision: 1, source: "user", retain: [] },
		segments: [
			{
				id: "s",
				text,
				range: { start: 0, end: text.length },
				criteriaRevision: 1,
				meaning: "推荐产品",
				targets: [
					{ id: "target", description: "全貌", level: "support", tags: [] },
				],
			},
		],
		selections: [
			{
				projectId: "p",
				taskId: "t",
				copyRevision: 1,
				segmentId: "s",
				criteriaRevision: 1,
				publishRevision: "index",
				coverage: [
					{ targetId: "target", status: "covered", pictureIds: ["shot"] },
				],
				pictures: [
					{
						id: "shot",
						source: {
							clipId: "clip",
							assetId: "asset",
							sourceName: "原片.mp4",
							skuId: "sku",
							sourceFingerprint: "fp",
							publishedRunId: "pub",
							sourceIn: 5,
							sourceOut: 9,
						},
						description: "产品全貌",
						reason: "原片清晰",
						targetIds: ["target"],
						evidence: [
							{
								id: 0,
								assetId: "asset",
								publishedRunId: "pub",
								requestedAtSec: 5.5,
								frameAtSec: 5.5,
								frameRef: "jpeg",
							},
						],
					},
				],
			},
		],
	};
	const skill = activateDialogueSkill("clip-selection", "v3.2");
	const signal = new AbortController().signal;
	const options = semanticCaptionOptions(input.segments[0]);
	const cutPlanId =
		options.findIndex((option) => option.cards.length === 3) + 1;
	expect(cutPlanId).toBeGreaterThan(0);
	const captions = await planSemanticCaptions({
		input,
		skill,
		signal,
		model: async ({ prompt }) => {
			expect(prompt).toContain(`clip-selection（版本 ${skill.version}）`);
			expect(prompt).toContain("## 字幕卡编排");
			expect(prompt).toContain("cutPlanId");
			return { captions: [{ segmentId: "s", cutPlanId }] };
		},
	});
	const [segment] = assembleSemanticTimeline({ ...input, captions }).segments;
	expect(
		segment.subtitles.map(({ range }) => text.slice(range.start, range.end)),
	).toEqual(options[cutPlanId - 1].cards);
	expect(
		segment.subtitles
			.map(({ range }) => text.slice(range.start, range.end))
			.join(""),
	).toBe(text);
	expect(segment.subtitles.at(-1)?.timeline.endSec).toBeCloseTo(22 / 6);
	const shift = ({
		startSec,
		endSec,
	}: {
		startSec: number;
		endSec: number;
	}) => ({ startSec: startSec + 0.25, endSec: endSec + 0.25 });
	const imported = {
		...input,
		hasNarration: true,
		audioAlignment: [
			{
				segmentId: segment.id,
				timeline: shift(segment.timeline),
				subtitles: segment.subtitles.map(({ range, timeline }) => ({
					range,
					timeline: shift(timeline),
				})),
			},
		],
	};
	const timedCaptions = await planSemanticCaptions({
		input: imported,
		skill,
		signal,
		model: async () => {
			throw new Error("已对齐字幕不可交给模型重新分卡");
		},
	});
	expect(
		assembleSemanticTimeline({ ...imported, captions: timedCaptions })
			.segments[0].subtitles,
	).toEqual(imported.audioAlignment[0].subtitles);
	for (const invalid of [undefined, "1", 0, 1.5, options.length + 1]) {
		await expect(
			planSemanticCaptions({
				input,
				skill,
				signal,
				model: async () => ({
					captions: [{ segmentId: "s", cutPlanId: invalid }],
				}),
			}),
		).rejects.toThrow("字幕切点方案编号无效");
	}
});
