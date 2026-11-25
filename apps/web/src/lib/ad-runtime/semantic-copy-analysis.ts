import {
	readSemanticCopy,
	semanticCopySchema,
	visualNeedRanges,
	type SemanticCopyInput,
} from "../../../../../rust/ad-script/semantic-copy";
import type { runModel } from "./model-server";

type StoryboardSkill = { name: "storyboard"; version: string; body: string };

export async function analyzeSemanticCopy({
	input,
	product,
	skill,
	signal,
	model,
	review,
}: {
	input: SemanticCopyInput;
	product: {
		name: string;
		skuId: string;
		skuName: string;
		description?: string;
		sellingPoints?: string;
	};
	skill: StoryboardSkill;
	signal: AbortSignal;
	model: (request: Parameters<typeof runModel>[0]) => Promise<unknown>;
	review?: {
		priorManuscript: string;
		priorSegments: Pick<
			import("../../../../../rust/ad-script/semantic-cut").SemanticSegment,
			"id" | "text" | "range" | "meaning" | "targets" | "contextSegmentIds"
		>[];
		adjustedSegments: Pick<
			import("../../../../../rust/ad-script/semantic-cut").SemanticSegment,
			"id" | "text" | "range"
		>[];
		reviewSegmentIds: string[];
	};
}) {
	if (product.skuId !== input.copy.skuId)
		throw new Error("商品规格与采用稿不符。");
	if (skill.name !== "storyboard" || !skill.version || !skill.body.trim())
		throw new Error("未启用文案分析 Skill。");
	const positions = visualNeedRanges(input.copy);
	const data = {
		manuscript: input.copy.text,
		product,
		shotRequests: input.shotRequests,
		catalogTags: input.catalogTags,
		review,
		visualNeeds:
			input.copy.visualNeeds?.map((need, index) => ({
				...need,
				...positions[index],
			})) ?? [],
	};
	const raw = await model({
		prompt:
			`本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}\n` +
			"下方 JSON 为本次任务数据。按输出契约提交 segments，各段 text 连起来必须逐字还原 manuscript。未提供的 duration、start、end 填 null，未填写的 contextSegmentIds 填 []。\n" +
			(review
				? "这是局部改稿。按 adjustedSegments 的顺序、id 和准确 text 返回完整段序。只核对 reviewSegmentIds 对应的文案与它对依赖段的影响；其他段的 meaning、targets（含 description、level、标签及顺序）和 contextSegmentIds 逐项沿用 priorSegments。依赖段没有发生实际语义变化时也沿用。依赖段确实受到影响时更新其描述、目标或引用，不扩展原稿修改范围。\n"
				: "") +
			JSON.stringify(data),
		outputSchema: semanticCopySchema,
		signal,
	});
	return {
		copyRevision: input.copy.revision,
		skill: { name: skill.name, version: skill.version },
		segments: readSemanticCopy(raw, input),
	};
}
