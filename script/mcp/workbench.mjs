import { z } from "zod";

export const id = z.string().trim().min(1).max(250);
const natural = z.number().int().nonnegative();
const positive = z.number().int().positive();
const seconds = z.number().nonnegative();
const paging = { offset: natural.optional(), limit: positive.max(100).optional() };
const project = { projectId: id };
const task = { taskId: id.optional() };
export const chat = { ...project, chatId: id };
export const saved = z.strictObject({ ...project, taskId: id, version: positive, sceneId: id, revision: id });
const segmentId = id.optional();
const working = z.strictObject({ ...project, taskId: id, operationId: id, copyRevision: natural,
	segmentId, criteriaRevision: natural.optional() });

export function registerWorkbench(tool) {
	tool("agent_request", "原样提交用户委托给现有主 Agent。制作、换镜、修改字幕或文案、配音定位、调整分镜、恢复版本、项目记忆、答复待办、补充和继续任务均走此入口。由主 Agent 交接给子 Agent。相同请求重试须复用 requestId。受理后查询 task_status。", {
		...chat, request: z.string().min(1).max(22000).refine(text => Boolean(text.trim())),
		requestId: z.uuid().optional(), expectedRevision: id.optional(),
	}, undefined, false);
	tool("task_status", "读取 agent_request 的消息和各子任务回执。replied 仅表示已答复，成片以 delivery 为准。", {
		...chat, requestId: z.uuid(),
	});
	tool("worker_control", "暂停当前聊天全部任务。继续、补充或处理单个任务时，用 agent_request 转交用户原话。", {
		...chat, action: z.literal("pause_all"),
	}, undefined, false);
	tool("context_get", "读取本轮会话的任务、来源与待答问题。", { ...chat, ...task, productionId: id.optional() });
	tool("project_slots_get", "读取项目采用的商品、规格和素材范围。", project);
	tool("project_memory_list", "查询长期要求或指定记忆的历史。", {
		...project, memoryId: id.optional(), history: z.boolean().optional(), offset: natural.optional(),
	});
	tool("manuscript_get", "查询对话稿件。续读原文请带上 messageId 和 revision。", {
		...chat, selector: z.enum(["recent", "history", "adopted", "latest"]).optional(),
		messageId: id.optional(), revision: positive.optional(), field: z.enum(["metadata", "text", "source"]).optional(),
		offset: natural.optional(), limit: positive.max(4000).optional(),
	});
	tool("project_locate", "定位任务、运行、版本、段落或当前工作轨。ordinal 从 1 开始，atSec 使用秒。", {
		...project, ...task, ...paging, kind: z.enum(["versions", "segments", "tasks", "runs", "working_track"]),
		operationId: id.optional(), selector: z.enum(["current", "latest", "version"]).optional(), version: positive.optional(),
		query: id.optional(), ordinal: positive.optional(), atSec: seconds.optional(),
	});
	tool("project_read", "按 project_locate 返回的引用读取工程字段、决策或证据。", {
		...project, ...paging, ref: z.union([saved.extend({ segmentId }), working]), targetId: id.optional(),
		field: z.enum(["text", "targets", "pictures", "subtitles", "searches", "frames", "decisions", "rules", "history"]),
	});
	tool("project_compare", "按源区间、位置与顺序比较同一任务的两个保存版。", { ...project, left: saved, right: saved });
	tool("timeline_get", "读工作轨及音轨用 live，列版本用 available。current/latest/version 需 taskId，version 还需版号。", {
		...project, ...task, selector: z.enum(["live", "available", "current", "latest", "version"]), version: positive.optional(),
	});
	tool("timeline_edit_list", "读取同一制作任务的逐次调整和撤销记录。", { ...project, taskId: id });
	tool("storyboard_get", "列出本项目已有的分镜稿，或按 storyboardId 读取工作稿。", { ...project, storyboardId: id.optional() });
	tool("product_list", "列出可用商品和规格。", project);
	tool("product_lookup", "读取指定商品和规格。", { ...project, productId: id });
	tool("asset_list", "在项目可见的素材库中按名称或规格分页查找原片。", { ...project, ...paging, skuId: id.optional(), query: id.optional() });
	tool("asset_get", "读取原片的绑定修订、发布索引和片段。", { ...project, ...paging, assetId: id });
	tool("asset_usage_get", "核对原片在本地工程和时间线中的引用。", { ...project, assetId: id });
	tool("clip_search", "按规格查找已发布片段，可提供画面检索词。", { ...project, skuId: id, criteria: id.optional() });
	tool("clip_inspect", "核对指定片段及原片区间，单位为秒。", {
		...project, skuId: id, clipId: id, start: seconds.optional(), end: seconds.optional(),
	});
	tool("get_frames", "按已发布索引和源时码（秒）读取最多 8 帧图片。", {
		...project, skuId: id, assetId: id, publishedRunId: id, times: z.array(seconds).min(1).max(8),
	});
	const asset = { ...project, assetId: id, bindingRevision: natural };
	tool("asset_bind", "按 asset_get 的绑定修订，将素材绑定到商品规格。", { ...asset, skuId: id }, undefined, false);
	tool("asset_process", "按绑定修订提交原片解析，使用 job_get 查询。", { ...asset, retryOf: id.optional() }, undefined, false);
	tool("job_get", "查询素材解析作业。", { ...project, jobRef: id });
	tool("job_cancel", "请求取消指定素材解析作业。", { ...project, jobRef: id }, undefined, false);
	tool("worker_executions", "读取当前聊天的剪辑执行状态、进度及可恢复性。", chat);
}
