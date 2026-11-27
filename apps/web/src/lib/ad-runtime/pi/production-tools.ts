import { Type } from "@earendil-works/pi-ai";
import { eligibleProductionTools, productionActions, type ProductionStage } from "../../../../../../rust/ad-script/production-track";
import type { PiBusinessTool } from "./session";

const descriptions = {
	context_get: "读取本轮任务、原话、已确认条件及当前段和目标的回执。",
	product_lookup: "核对本任务已绑定的商品规格和可用素材状态。",
	timeline_get: "读取实际工作轨；保存后核对同一版本和来源。",
	adopt_manuscript: "绑定已由用户选定的稿件。",
	analyze_manuscript: "使用 N3 从采用原稿取得查片段、目标和检索方向。",
	select_semantic_segment: "委托 N4 查证回执指定的当前段。根据当前目标检索、换词、取帧或提交。",
	timeline_write_segment: "将当前核准画面与原文字幕写入工作轨并读回。",
	task_segment_update: "应用用户针对当前段给出的跳过或改稿决定。",
	timeline_save: "核对所有段均已写入或明确跳过，保存该工作轨的最终版本。",
};

export function workTrackTools(execute: PiBusinessTool["execute"]): PiBusinessTool[] {
	const stages = Object.keys(productionActions) as ProductionStage[];
	return Object.entries(descriptions).map(([name, description]) => ({
		name, label: description, description,
		parameters: Type.Object({}, { additionalProperties: false }), execute,
		stages: stages.filter((stage) => eligibleProductionTools(stage).includes(name)),
	}));
}

