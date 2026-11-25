import {
	SemanticTimelineError,
	validateSemanticReady,
	type SemanticCaptionPlan,
	type SemanticTimelineInput,
} from "../../../../../rust/ad-script/semantic-timeline";
import type { runModel } from "./model-server";

const outputSchema = {
	type: "object",
	additionalProperties: false,
	required: ["captions"],
	properties: {
		captions: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["segmentId", "cards"],
				properties: {
					segmentId: { type: "string" },
					cards: { type: "array", items: { type: "string" } },
				},
			},
		},
	},
};

export async function planSemanticCaptions({
	input,
	skill,
	model,
	signal,
	captionSegmentIds,
}: {
	input: SemanticTimelineInput;
	skill: { name: string; version: string; body: string };
	model: (input: Parameters<typeof runModel>[0]) => Promise<unknown>;
	signal: AbortSignal;
	captionSegmentIds?: string[];
}): Promise<SemanticCaptionPlan[]> {
	validateSemanticReady(input);
	const requested = captionSegmentIds && new Set(captionSegmentIds);
	if (
		requested &&
		(requested.size !== captionSegmentIds!.length ||
			[...requested].some(
				(id) => !input.segments.some((segment) => segment.id === id),
			))
	)
		throw new Error("字幕分卡的指定文案段无效。");
	const rows = input.segments.flatMap((segment, index) =>
		!requested || requested.has(segment.id)
			? [{ segment, selection: input.selections[index] }]
			: [],
	);
	if (!rows.length) return [];
	if (input.audioAlignment)
		return input.audioAlignment
			.filter(({ segmentId }) => !requested || requested.has(segmentId))
			.map(({ segmentId, subtitles }) => ({
				segmentId,
				ranges: subtitles.map(({ range }) => range),
			}));
	if (skill.name !== "clip-selection" || !skill.version || !skill.body.trim())
		throw new Error("未启用字幕编排 Skill。");
	const data = rows.map(({ segment: { id, text, meaning }, selection }) => ({
		segmentId: id,
		text,
		meaning,
		pictures: selection.pictures.map(({ description, source }) => ({
			description,
			duration: source.sourceOut - source.sourceIn,
		})),
	}));
	const result = await model({
		prompt:
			`本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}\n` +
			"画面方案已就绪。只执行生成阶段的字幕分卡。按段序返回每段的 segmentId 和 cards。cards 每个字符串是本段原文的连续切片，按序直接拼接须逐字还原本段 text，包括标点、空格和换行。时码由宿主计算。下方 JSON 为任务数据。\n" +
			JSON.stringify(data),
		outputSchema,
		signal,
	});
	const { captions } = (result ?? {}) as { captions?: unknown };
	if (!Array.isArray(captions) || captions.length !== rows.length)
		throw new SemanticTimelineError(
			"CAPTION_RANGE",
			"字幕分卡未返回所有文案段。",
		);
	return rows.map(({ segment: { id, text, range } }, index) => {
		const plan = captions[index];
		const cards: unknown[] = Array.isArray(plan?.cards) ? plan.cards : [];
		if (
			plan?.segmentId !== id ||
			cards.length > text.length ||
			!cards.every(
				(card): card is string => typeof card === "string" && !!card,
			) ||
			cards.join("") !== text
		)
			throw new SemanticTimelineError(
				"CAPTION_RANGE",
				`文案段 ${id} 的字幕分卡未逐字还原该段原文。`,
			);
		let start = range.start;
		return {
			segmentId: id,
			ranges: cards.map((card) => {
				const end = start + card.length;
				const range = { start, end };
				start = end;
				return range;
			}),
		};
	});
}
