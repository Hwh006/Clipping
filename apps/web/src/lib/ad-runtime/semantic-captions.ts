import { semanticCaptionOptions } from "../../../../../rust/ad-script/semantic-caption-options";
import {
	SemanticTimelineError,
	validateSemanticReady,
	type SemanticCaptionPlan,
	type SemanticTimelineInput,
} from "../../../../../rust/ad-script/semantic-timeline";
import { validateArrangementSegments } from "../../../../../rust/ad-script/semantic-cut";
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
				required: ["segmentId", "cutPlanId"],
				properties: {
					segmentId: { type: "string" },
					cutPlanId: { type: "integer", minimum: 1 },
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
	input: Omit<SemanticTimelineInput, "selections"> & Partial<Pick<SemanticTimelineInput, "selections">>;
	skill: { name: string; version: string; body: string };
	model: (input: Parameters<typeof runModel>[0]) => Promise<unknown>;
	signal: AbortSignal;
	captionSegmentIds?: string[];
}): Promise<SemanticCaptionPlan[]> {
	if (input.selections) validateSemanticReady({ ...input, selections: input.selections });
	else validateArrangementSegments(input.copy, input.segments, input.sourceSegments);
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
			? [{ segment, selection: input.selections?.[index] }]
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
	const options = rows.map(({ segment }) => semanticCaptionOptions(segment));
	const data = rows.map(({ segment: { id, meaning }, selection }, index) => ({
		segmentId: id,
		cutPlans: options[index].map(({ cards }, planIndex) => ({
			id: planIndex + 1,
			cards,
		})),
		meaning,
		pictures: selection?.pictures.map(({ description, source }) => ({
			description,
			duration: source.sourceOut - source.sourceIn,
		})),
	}));
	const result = await model({
		prompt:
			`本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}\n` +
			(input.selections ? "画面方案已就绪。" : "请基于采用稿选定口播字幕切点。") +
			'按 Skill 的语义规则为每段选一组字幕切点。cutPlans 给出本段所有可选方案，每个 cards 元素预览一张字幕，字数与原文覆盖均已由宿主校验。优先保留原换行、口播停顿、完整品牌名和词组。让承接下文的连接词与下文同卡，让修饰语与被修饰的词同卡。有画面数据时同时参考。按原段顺序只返回各段 segmentId 与选中的 cutPlanId。宿主按切点取原文并计算时码。例：{"captions":[{"segmentId":"s","cutPlanId":2}]}。下方 JSON 为任务数据。\n' +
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
	return rows.map(({ segment }, index) => {
		const plan = captions[index];
		if (plan?.segmentId !== segment.id)
			throw new SemanticTimelineError(
				"CAPTION_RANGE",
				`文案段 ${segment.id} 的字幕分卡顺序或段标识不匹配。`,
			);
		const { cutPlanId } = plan;
		if (
			!Number.isSafeInteger(cutPlanId) ||
			cutPlanId < 1 ||
			cutPlanId > options[index].length
		)
			throw new SemanticTimelineError(
				"CAPTION_RANGE",
				`文案段 ${segment.id} 的字幕切点方案编号无效。`,
			);
		return {
			segmentId: segment.id,
			ranges: options[index][cutPlanId - 1].ranges,
		};
	});
}
