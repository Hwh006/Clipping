import { isToolName, toolRegistry, type ToolName } from "./tool-registry";
import type { LoopEvent } from "./turn-loop";

const operations: Record<ToolName, string> = {
	project_rename: "修改项目名称",
	project_delete: "删除项目",
	asset_usage_get: "核对素材引用",
	asset_delete: "删除工作台素材副本",
	project_get_context: "查看项目资料",
	project_create: "创建剪辑项目",
	product_list: "查看商品和规格",
	product_lookup: "查看商品档案",
	clip_search: "运行素材查询",
	select_shot: "读帧并保存单镜选段",
	get_frames: "读取原片帧",
	clip_inspect: "核对素材片段",
	storyboard_get: "查看分镜脚本",
	storyboard_draft: "起草分镜脚本",
	storyboard_amend: "准备分镜修改",
	storyboard_save: "保存分镜脚本",
	timeline_get: "查看时间线",
	timeline_adjust: "调整视频属性",
	timeline_rollback: "恢复停止前状态",
	timeline_restore: "恢复历史时间线",
	timeline_generate: "生成初剪",
	timeline_replace_shot: "更换镜头素材",
	timeline_revise_copy: "保存局部文案调整",
	timeline_edit_list: "读取调整记录",
	timeline_undo_edit: "撤销指定调整",
	timeline_reorder: "调整镜头顺序",
	timeline_update_subtitle: "更新镜头字幕",
	asset_list: "查看原片列表",
	asset_get: "查看原片信息",
	asset_bind: "绑定原片规格",
	asset_process: "运行原片解析",
	job_get: "查看作业状态",
	job_cancel: "取消作业",
	export_start: "运行导出",
};

// Stored events can refer to operations retired from the executable registry.
type DisplayEvent = Omit<LoopEvent, "name"> & { name?: string };
const retired = new Map([
	["preview_show", { label: "打开预览", purpose: "显示方案或工作台预览" }],
	["export_prepare", { label: "准备导出", purpose: "为工作台导出冻结快照" }],
]);
export function operationLabel(event: DisplayEvent): string | undefined {
	switch (event.type) {
		case "tool_started":
		case "tool_finished":
			return event.name && isToolName(event.name)
				? operations[event.name]
				: (event.name && retired.get(event.name)?.label) || "运行工具";
		case "model_task_started":
			if (event.summary === "文案优化") return "优化广告文案";
			if (event.summary === "文案拟写") return "拟写广告文案";
			return "分析本轮需求";
		case "wait_changed":
			return "等待补充信息";
	}
}

export function toolEventStatus(event: DisplayEvent): string | undefined {
	if (event.type === "tool_started") return "执行中";
	if (event.type !== "tool_finished") return;
	const purpose = event.name && (isToolName(event.name) ? toolRegistry[event.name].purpose :
		retired.get(event.name)?.purpose);
	const prefix = purpose ? purpose + " · " : "";
	const status = event.summary.startsWith(prefix)
		? event.summary.slice(prefix.length)
		: event.summary;
	switch (status) {
		case "success":
		case "completed":
		case "已完成":
			return "已完成";
		case "empty":
			return "无匹配";
		case "partial":
			return "部分完成";
		case "cancelled":
			return "已取消";
		case "conflict":
			return "需核对版本";
		case "error":
		case "failed":
			return "未完成";
		case "waiting_confirmation":
			return "等待确认";
		case "unknown":
			return "结果待核对";
		default:
			return "已返回结果";
	}
}
