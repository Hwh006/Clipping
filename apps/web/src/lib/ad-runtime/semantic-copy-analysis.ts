import {
	readSemanticCopy,
	selectableSemanticCatalogTags,
	semanticCopySchema,
	visualNeedRanges,
	type SemanticCopyInput,
} from "../../../../../rust/ad-script/semantic-copy";
import type { runModel } from "./model-server";

type StoryboardSkill = { name: "storyboard"; version: string; body: string };
export type SemanticCopyModel = (
	request: Parameters<typeof runModel>[0],
	node: "N2 广告文案" | "N3 文案理解",
) => Promise<unknown>;

export async function analyzeSemanticCopy({
	input,
	product,
	skill,
	signal,
	model,
	review,
	repairInvalidOutput = false,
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
	model: SemanticCopyModel;
	repairInvalidOutput?: boolean;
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
		productionRequest: input.productionRequest,
		visualMemory: input.visualMemory,
		product,
		shotRequests: input.shotRequests,
		catalogTags: selectableSemanticCatalogTags(input.catalogTags),
		review,
		visualNeeds:
			input.copy.visualNeeds?.map((need, index) => ({
				...need,
				...positions[index],
			})) ?? [],
	};
	const prompt =
			`本次启用的 Skill：${skill.name}（版本 ${skill.version}）\n${skill.body}\n` +
			"下方 JSON 为本次任务数据。按输出契约提交 segments，各段 text 连起来必须逐字还原 manuscript。未提供的 duration、start、end 填 null，未填写的 contextSegmentIds 填 []。目标 tags 逐字复制 catalogTags 中已有候选，找不到贴切标签时填 []。level 只能是 must、support 或 flexible，要求仍写在 description。\n" +
			(input.productionRequest
				? "productionRequest 是本制作任务已核定来源的用户委托。仅采用其中与分段及画面目标有关的要求。区分指定必需的画面和允许任选的替代画面：可选项体现为同一可满足的目标，按用户要求保留其适用范围。manuscript 是采用稿原文。拍摄条件与允许替代的描述都不能充当查片、实帧或入轨证据。\n"
				: "") +
			(input.visualMemory ? "visualMemory 是本任务的画面要求与确认。按适用范围使用有效要求；确认的单次例外只作用于答复明确覆盖的画面，保留或更新要求则按已确认版本处理，已停用的要求不再适用。确认决定优先于本轮请求中与之冲突的画面要求，采用稿仍逐字保留。\n" : "") +
			(review
				? "这是局部改稿。按 adjustedSegments 的顺序、id 和准确 text 返回完整段序。只核对 reviewSegmentIds 对应的文案与它对依赖段的影响；其他段的 meaning、targets（含 description、level、标签及顺序）和 contextSegmentIds 逐项沿用 priorSegments。依赖段没有发生实际语义变化时也沿用。依赖段确实受到影响时更新其描述、目标或引用，不扩展原稿修改范围。\n"
				: "") +
			JSON.stringify(data);
	const attempt = (feedback?: string) => model({
		prompt: feedback ? prompt + "\n上一轮校验失败：" + feedback +
			"。请核对原文和目录后重新输出完整 JSON。不得新增标签。" : prompt,
		outputSchema: semanticCopySchema,
		signal,
	}, "N3 文案理解");
	let raw = await attempt();
	let segments;
	try {
		segments = readSemanticCopy(raw, input);
	} catch (cause) {
		if (!repairInvalidOutput || !(cause instanceof Error) ||
			!cause.message.endsWith("画面目标使用了无效档位或目录外标签。")) throw cause;
		signal.throwIfAborted();
		raw = await attempt(cause.message);
		segments = readSemanticCopy(raw, input);
	}
	return {
		copyRevision: input.copy.revision,
		skill: { name: skill.name, version: skill.version },
		segments,
	};
}
