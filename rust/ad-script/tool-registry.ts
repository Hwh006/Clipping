import { directSemanticEdit } from "./pi-edit";
import { timelineRequest } from "./timeline-request";
import { requestsCurrentCut } from "./generation";
import { SEMANTIC_CUT_FORMAT } from "./semantic-cut";
import { requestsSemanticCutInstruction } from "./semantic-request";
import { confirmsSemanticEdit, semanticEditRequest } from "./semantic-edit-request";
import { parseTimelineReadInput, timelineReadInputSchema } from "./timeline-read";
import { requestText, asksForExplanation } from "./chat";
import { visualDispatchCondition } from "./visual-dispatch-condition";

type FieldType = "string" | "integer" | "number" | "array" | "object";
type Fields = Record<string, FieldType>;
export type ToolEntry = "chat" | "button" | "workflow" | "mcp";
export type BusinessResult =
	| "success"
	| "partial"
	| "empty"
	| "conflict"
	| "error";
export type ToolStatus =
	| "not_started"
	| "waiting_confirmation"
	| "running"
	| "completed"
	| "failed"
	| "cancelled"
	| "unknown";

function define(
	host: string,
	purpose: string,
	fields: Fields = {},
	options: {
		entries?: ToolEntry[];
		write?: boolean;
		confirm?: boolean;
		resource?: string;
		baseline?: string;
		job?: boolean;
		cancel?: boolean;
	} = {},
) {
	const required: Fields = { projectId: "string", ...fields };
	return {
		version: "0.2",
		host,
		purpose,
		fields: required,
		entries: options.entries ?? (["chat", "button"] as ToolEntry[]),
		effect: options.write ? "write" : "read",
		scope: "projectId",
		resource: options.resource ?? "projectId",
		lock: options.write ? (options.resource ?? "projectId") : null,
		baseline: options.baseline ?? null,
		confirmation: Boolean(options.confirm),
		asynchronous: Boolean(options.job),
		supportsCancellation: Boolean(options.cancel),
		inputSchema: {
			type: "object",
			properties: Object.fromEntries(
				Object.entries(required).map(([key, type]) => [key, { type }]),
			),
			required: Object.keys(required),
		},
		outputSchema: {
			type: "object",
			required: [
				"callId",
				"projectId",
				"runId",
				"status",
				"businessResult",
				"value",
			],
			properties: {
				callId: { type: "string" },
				projectId: { type: "string" },
				runId: { type: "string" },
				status: {
					enum: [
						"not_started",
						"waiting_confirmation",
						"running",
						"completed",
						"failed",
						"cancelled",
						"unknown",
					],
				},
				businessResult: {
					enum: ["success", "partial", "empty", "conflict", "error", null],
				},
				value: {},
			},
		},
	};
}
const timelineEdit = { sceneId: "string", expectedRevision: "string" } as const;
const edit = {
	write: true,
	confirm: true,
	resource: "sceneId",
	baseline: "expectedRevision",
};
const library: ToolEntry[] = ["button", "workflow"];
const storyboardGeneration = define(
	"editor",
	"从确认版本生成可编辑的初剪",
	{ storyboardId: "string", storyboardRevision: "integer" },
	{ write: true, confirm: true, resource: "storyboardId", baseline: "storyboardRevision" },
);
const semanticGeneration = define(
	"editor",
	"从已核对的文案段和采用片段生成可编辑的初剪",
	{ format: "string", taskId: "string", copyRevision: "integer", arrangementRevision: "integer", sceneId: "string" },
	{ write: true, confirm: true, baseline: "arrangementRevision" },
);
const semanticRevision = define(
	"editor", "按已核对的编排与当前时间线修订保存新视频版本",
	{ format: "string", taskId: "string", copyRevision: "integer", arrangementRevision: "integer", sceneId: "string",
		baselineSceneId: "string", baselineVersion: "integer", expectedRevision: "string" },
	{ write: true, confirm: true, baseline: "expectedRevision" },
);
const semanticRevisionTools = ["timeline_restore", "timeline_replace_shot", "timeline_revise_copy", "timeline_undo_edit", "timeline_update_subtitle"] as const;
function withSemanticInput(legacy: ReturnType<typeof define>, semantic: ReturnType<typeof define>) {
	return { ...legacy, inputSchema: { oneOf: [
		{ ...legacy.inputSchema, not: { required: ["format"] } },
		{ ...semantic.inputSchema, properties: { ...semantic.inputSchema.properties, format: { const: SEMANTIC_CUT_FORMAT } } },
	] } };
}
export const toolRegistry = {
	project_rename: define("project", "更新并读回项目名称", { name: "string", baseline: "string" }, { write: true, baseline: "baseline" }),
	project_delete: define("project", "按已确认范围删除项目及工程副本", { baseline: "string" }, { write: true, baseline: "baseline" }),
	asset_usage_get: define("library", "核对工作台副本及跨项目轨道引用", { assetId: "string" }),
	asset_delete: define("library", "按当前引用范围删除工作台副本", { assetId: "string", baseline: "string" }, { write: true, resource: "assetId", baseline: "baseline" }),
	project_get_context: define("project", "读取目标项目及当前版本"),
	project_create: define(
		"project",
		"按已给出的项目名新建项目",
		{ name: "string" },
		{ write: true },
	),
	product_list: define("library", "列出可用商品和规格"),
	product_lookup: define("library", "核对指定商品档案", {
		productId: "string",
	}),
	clip_search: define("library", "按项目及规格查已发布片段", {
		skuId: "string",
	}),
	select_shot: define("library", "按本镜锁定条件读帧并保存连续选段", { skuId: "string", shotId: "string", taskId: "string", criteriaRevision: "integer" }),
	get_frames: define(
		"library",
		"按源时码读取素材索引帧",
		{ assetId: "string", times: "array", publishedRunId: "string" },
		{ entries: ["chat", "button", "workflow"], resource: "assetId" },
	),
	clip_inspect: define("library", "核对指定片段和源区间", {
		clipId: "string",
		start: "number",
		end: "number",
	}),
	storyboard_get: define("storyboard", "读取当前工作稿", {
		storyboardId: "string",
	}),
	storyboard_draft: define("storyboard", "按试查证据与采用文案起草", {
		skuId: "string",
		query: "string",
	}),
	storyboard_amend: define("storyboard", "准备定点修改", {
		storyboardId: "string",
		storyboardRevision: "integer",
		query: "string",
	}),
	storyboard_save: define(
		"storyboard",
		"保存工作稿并返回实际修订",
		{ storyboardId: "string", storyboardRevision: "integer" },
		{ write: true, resource: "storyboardId", baseline: "storyboardRevision" },
	),
	timeline_get: {
		...define("editor", "读取当前工作轨道、指定保存版或可选版本及实际来源"),
		inputSchema: timelineReadInputSchema,
	},
	timeline_generate: withSemanticInput(storyboardGeneration, semanticGeneration),
	timeline_adjust: define("editor", "按确认范围调整视频属性", timelineEdit, edit),
	timeline_rollback: define("editor", "恢复已叫停调整前的状态", timelineEdit, edit),
	timeline_restore: withSemanticInput(define("editor", "从成功版本恢复时间线", timelineEdit, edit), semanticRevision),
	timeline_replace_shot: withSemanticInput(define("editor", "应用换片方案", timelineEdit, edit), semanticRevision),
	timeline_revise_copy: semanticRevision,
	timeline_edit_list: define("editor", "读取同一制作任务的逐次调整记录", { taskId: "string" }),
	timeline_undo_edit: semanticRevision,
	timeline_reorder: define("editor", "应用镜头改序方案", timelineEdit, edit),
	timeline_update_subtitle: withSemanticInput(define(
		"editor",
		"保存明确指定的字幕修改",
		timelineEdit,
		{ ...edit, confirm: false },
	), semanticRevision),
	asset_list: define("library", "列出项目原片"),
	asset_get: define("library", "读取原片绑定及发布状态", { assetId: "string" }),
	asset_bind: define(
		"library",
		"绑定原片与规格",
		{ assetId: "string", skuId: "string" },
		{ entries: library, write: true, resource: "assetId" },
	),
	asset_process: define(
		"library",
		"受理原片解析",
		{ assetId: "string", bindingRevision: "integer" },
		{
			entries: library,
			write: true,
			job: true,
			resource: "assetId",
			baseline: "bindingRevision",
		},
	),
	job_get: define(
		"jobs",
		"查询现有作业",
		{ jobRef: "string" },
		{ entries: library },
	),
	job_cancel: define(
		"jobs",
		"请求取消作业",
		{ jobRef: "string" },
		{ entries: library, write: true, cancel: true, resource: "jobRef" },
	),
	export_start: define(
		"export",
		"按确认快照受理渲染",
		{ snapshotId: "string" },
		{
			entries: ["button", "chat", "mcp"],
			write: true,
			confirm: true,
			job: true,
			resource: "snapshotId",
		},
	),
};
export type ToolName = keyof typeof toolRegistry;
export function isToolName(value: string): value is ToolName {
	return Object.hasOwn(toolRegistry, value);
}
export function toolResource(name: ToolName, input: Record<string, unknown>) {
	return invocationTool(name, input).resource;
}
function invocationTool(name: ToolName, input: Record<string, unknown>) {
	if (input.format === SEMANTIC_CUT_FORMAT) {
		if (name === "timeline_generate") return semanticGeneration;
		if (semanticRevisionTools.some((entry) => entry === name)) return semanticRevision;
	}
	return toolRegistry[name];
}
export function inputError(
	name: ToolName,
	entry: ToolEntry,
	projectId: string,
	input: Record<string, unknown>,
) {
	if (name === "timeline_generate" && input.format !== undefined && input.format !== SEMANTIC_CUT_FORMAT)
		return "生成格式无效。";
	if ((name === "timeline_revise_copy" || name === "timeline_undo_edit" || (semanticRevisionTools.some((entry) => entry === name) && input.format !== undefined)) &&
		input.format !== SEMANTIC_CUT_FORMAT) return "视频调整格式无效。";
	const tool = invocationTool(name, input);
	if (!tool.entries.includes(entry)) return "此入口无权调用该工具。";
	if (!projectId || input.projectId !== projectId)
		return "目标不属于本次项目。";
	if (name === "timeline_get" && !parseTimelineReadInput(input))
		return "请选择一个场景或有效的任务及版本读取方式。";
	for (const [key, type] of Object.entries(tool.fields)) {
		const value = input[key];
		const valid =
			type === "integer"
				? Number.isSafeInteger(value) && Number(value) >= 0
				: type === "number"
					? typeof value === "number" && Number.isFinite(value)
					: type === "string"
						? typeof value === "string" && value.trim().length > 0
						: type === "array"
							? Array.isArray(value)
							: value !== null &&
								typeof value === "object" &&
								!Array.isArray(value);
		if (!valid) return "工具参数无效：" + key;
	}
	if (
		name === "clip_inspect" &&
		(Number(input.start) < 0 || Number(input.end) <= Number(input.start))
	)
		return "源区间无效。";
	return null;
}
export function canonical(value: unknown): string {
	if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
	if (value !== null && typeof value === "object")
		return (
			"{" +
			Object.entries(value)
				.filter(([, item]) => item !== undefined)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([key, item]) => JSON.stringify(key) + ":" + canonical(item))
				.join(",") +
			"}"
		);
	return JSON.stringify(value) ?? "null";
}
export function requestsChatExport(message: string) {
	const text = requestText(message);
	return /导出|下载.{0,8}(?:成片|视频)/u.test(text) && !asksForExplanation(message) &&
		!/不要|别导出|不导出|暂不|先别|假如|如果|怎么|如何|预检|能否|能不能|可以吗|[？?]$/u.test(text);
}

export function acceptsConfirmation(
	name: ToolName,
	entry: ToolEntry,
	source: { kind: string; id: string; text?: string },
	input?: Record<string, unknown>,
) {
	if (!source.id) return false;
	if (entry === "mcp") return name === "export_start" && source.kind === "mcp-export" &&
		requestsChatExport(source.text ?? "") && typeof input?.snapshotId === "string" && !!input.snapshotId;
	if (entry === "chat" && source.kind === "project-turn") {
		if (name === "export_start") return Boolean(source.text?.trim());
		if (name === "timeline_generate") return Boolean(source.text?.trim()) && input?.format === SEMANTIC_CUT_FORMAT &&
			typeof input.productionId === "string" && Boolean(input.productionId);
	}
	if (input?.format === SEMANTIC_CUT_FORMAT && semanticRevisionTools.some((entry) => entry === name)) {
		if (entry === "chat" && source.kind === "project-turn") {
			return Boolean(source.text?.trim()) && input.projectMessageId === source.id &&
				typeof input.projectStepId === "string" && Boolean(input.projectStepId) && typeof input.projectStepSignature === "string" &&
				Boolean(input.projectStepSignature) && input.expandedEndSec === undefined;
		}
		if (entry !== "chat" || source.kind !== "user-message") return false;
		if (input.expandedEndSec !== undefined &&
			(name !== "timeline_replace_shot" || typeof input.expandedEndSec !== "number" ||
				!Number.isFinite(input.expandedEndSec) || input.expandedEndSec <= 0)) return false;
		if (name === "timeline_undo_edit") {
			const command = semanticEditRequest(source.text ?? "");
			return command?.kind === "undo" && !command.preview && command.ordinal === input.editOrdinal &&
				typeof input.originalOperationId === "string" && Boolean(input.originalOperationId);
		}
		if (typeof input.proposalId === "string" && input.proposalId && confirmsSemanticEdit(source.text ?? "")) return true;
		if (input.expandedEndSec !== undefined) return false;
		if (input.verifiedVisualCondition !== undefined) {
			const condition = visualDispatchCondition(source.text ?? "");
			return name === "timeline_replace_shot" && Boolean(condition && input.target &&
				canonical(input.verifiedVisualCondition) === canonical({ visual: condition.visual, shotNumber: condition.shotNumber }));
		}
		const intended = input.authorizedEdit;
		if (intended && typeof intended === "object" && "kind" in intended) {
			const candidate = intended as import("./pi-edit").PiSemanticEditPlan["request"];
			if (candidate.preview === false && directSemanticEdit(source.text ?? "", candidate))
				return candidate.kind === "copy" ? name === "timeline_revise_copy" :
					candidate.kind === "restore" ? name === "timeline_restore" : name === "timeline_replace_shot";
		}
		const command = semanticEditRequest(source.text ?? "");
		if (!command || command.kind === "sources" || command.preview) return false;
		if (name === "timeline_restore") return command.kind === "restore";
		if (name === "timeline_revise_copy") return command.kind === "copy";
		if (name === "timeline_update_subtitle") return command.kind === "subtitle";
		return ["replace", "fill", "reference"].includes(command.kind);
	}
	if (source.kind === "button")
		return (
			entry === "button" ||
			(entry === "chat" && name === "timeline_generate" &&
				input?.format === SEMANTIC_CUT_FORMAT &&
				typeof input.proposalId === "string" && Boolean(input.proposalId)) ||
			(entry === "chat" &&
				(name === "timeline_replace_shot" || name === "timeline_reorder"))
		);
	if (entry === "chat" && source.kind === "user-message") {
		if (name === "export_start") return requestsChatExport(source.text ?? "");
		const request = timelineRequest(source.text ?? "");
		if (name === "timeline_adjust") return request?.kind === "property" || request?.kind === "undo_paused";
		if (name === "timeline_rollback") return request?.kind === "undo_paused";
		if (name === "timeline_restore") return request?.kind === "restore";
	}
	return (
		entry === "chat" &&
		name === "timeline_generate" &&
		source.kind === "user-message" &&
		(input?.format === SEMANTIC_CUT_FORMAT ? requestsSemanticCutInstruction(source.text ?? "") : requestsCurrentCut(source.text ?? ""))
	);
}
