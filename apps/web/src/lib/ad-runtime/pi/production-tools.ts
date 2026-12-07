import { Type } from "@earendil-works/pi-ai";
import { eligibleProductionTools, productionActions, type ProductionStage } from "../../../../../../rust/ad-script/production-track";
import type { PiBusinessTool } from "./session";

const descriptions = {
	task_search_clue: "将已投递且明确适用于当前未写段目标的用户补充写入查片条件。使用补充的 messageRef 和本轮任务的段、目标、修订；terms 逐字来自用户补充，写入成功后再查片。",
	project_memory_list: "查当前绑定项目的有效长期要求。按 nextOffset 翻页，或用 memoryId 核对已定位要求的当前修订。",
	task_report_memory_conflict: "本次用户要求与已核对的项目长期要求可能冲突时，暂停受影响的制作，通过这项工具通知主 Agent。传真实 memoryId、revision、用户要求原话 requestQuote 和具体冲突 reason。收到同一任务的确认回执后按决定继续。",
	context_get: "读取本轮任务、原话、已确认条件及当前段和目标的回执。用已知 questionId 阅读该任务的记忆冲突确认详情。",
	product_list: "读取当前项目的实际商品和规格清单。",
	asset_list: "读取绑定规格的可用原片和发布状态。",
	asset_get: "读取绑定规格内指定原片的当前状态。",
	product_lookup: "核对本任务已绑定的商品规格和可用素材状态。",
	timeline_get: "读取实际工作轨；保存后核对同一版本和来源。",
	manuscript_get: "按当前已确认的稿件引用读回原稿、来源和采用状态。",
	manuscript_adopt: "绑定已由用户选定的稿件。",
	analyze_manuscript: "使用 N3 从采用原稿取得查片段、目标和检索方向。",
	narration_voices: "查询千问实时配音可用状态、当前电脑默认音色和带声音描述的音色列表。可按用户本次偏好查实际候选。",
	narration_generate: "为本任务采用稿生成一段完整配音。用户指定音色时用实际 voice ID；描述偏好时先查列表再选，并逐字提供 preferenceQuote。缺少本次要求时省略两个字段以使用默认音色；无法合理匹配时只传原话及具体 unavailableReason 请用户决定。",
	narration_align: "用已保存的连续配音及当前采用稿对齐字幕，继续查片前读取实际口播时间窗和待处理范围。",
	select_semantic_segment: "委托 N4 查证回执指定的当前段。根据当前目标检索、换词、取帧或提交。可从 facts.independentSegmentIds 选择 ifGapSearchSegmentId。仅在当前段确实待答时，后台独立查证该后段；写轨仍按段序。",
	timeline_write_segment: "将当前核准画面与原文字幕写入工作轨并读回。",
	task_segment_update: "应用用户针对当前段给出的跳过或改稿决定。",
	timeline_save: "核对所有段均已写入或明确跳过，保存该工作轨的最终版本。",
};

const optionalId = Type.Optional(Type.String({ minLength: 1, maxLength: 256 }));
const expectedRevision = Type.Optional(Type.String({ minLength: 1, maxLength: 256,
	description: "使用 timeline_get(selector=live) 返回的 revision。未建立的工作轨返回 empty；省略时宿主使用任务当前基线。" }));
const scope = { taskId: optionalId };
const parameters = {
	task_search_clue: { messageRef: Type.String({ minLength: 1, maxLength: 256 }), segmentId: optionalId,
		targetId: Type.String({ minLength: 1, maxLength: 256 }), criteriaRevision: Type.Integer({ minimum: 0 }),
		terms: Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { minItems: 1, maxItems: 8 }) },
	project_memory_list: { memoryId: optionalId, offset: Type.Optional(Type.Integer({ minimum: 0 })) },
	task_report_memory_conflict: { memoryId: Type.String({ minLength: 1, maxLength: 256 }),
		revision: Type.Integer({ minimum: 1 }), requestQuote: Type.String({ minLength: 1, maxLength: 1000 }),
		reason: Type.String({ minLength: 1, maxLength: 1000 }) },
	context_get: { segmentId: optionalId, questionId: optionalId },
	product_lookup: { productId: optionalId },
	asset_get: { assetId: Type.String({ minLength: 1 }) },
	manuscript_get: { manuscriptRef: optionalId },
	manuscript_adopt: { manuscriptRef: optionalId },
	narration_generate: { voice: optionalId, preferenceQuote: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
		unavailableReason: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })) },
	timeline_get: { ...scope, selector: Type.Optional(Type.Union(["live", "current", "latest", "version", "available"].map((s) => Type.Literal(s)))),
		version: Type.Optional(Type.Integer({ minimum: 1 })) },
	select_semantic_segment: { ...scope, segmentId: optionalId, ifGapSearchSegmentId: optionalId },
	timeline_write_segment: { ...scope, segmentId: optionalId, expectedRevision,
		action: Type.Optional(Type.Literal("insert")), pictureIds: Type.Optional(Type.Array(Type.String())) },
	timeline_save: { ...scope, sceneId: optionalId, expectedRevision },
	task_segment_update: { ...scope, segmentId: optionalId, action: Type.Optional(Type.Union([Type.Literal("skip"), Type.Literal("replace_copy")])),
		text: Type.Optional(Type.String({ maxLength: 20000 })), criteriaRevision: Type.Optional(Type.Integer({ minimum: 0 })) },
};
export function workTrackTools(execute: PiBusinessTool["execute"]): PiBusinessTool[] {
	const stages = Object.keys(productionActions) as ProductionStage[];
	return Object.entries(descriptions).map(([name, description]) => ({
		name, label: description, description,
		parameters: Type.Object(parameters[name as keyof typeof parameters] ?? {}, { additionalProperties: false }), execute,
		stages: stages.filter((stage) => eligibleProductionTools(stage).includes(name)),
	}));
}
