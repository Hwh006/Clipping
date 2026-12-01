import type { Intent } from "./conversation";
import type { QueryIntentTask } from "./intent-recognition";
import type { TaskCheckpoint } from "./query-rewrite";
import { isProjectObjectRef } from "./project-facts";

export type ProjectAccess = "apply" | "propose" | "preview";

export function narrowProjectAccess(current: ProjectAccess, args: Record<string, unknown>, message: string): ProjectAccess {
	if (typeof args.quote !== "string" || !args.quote.trim() || !message.includes(args.quote) ||
		(args.access !== "preview" && args.access !== "propose")) throw new Error("约束需要引用本轮的用户原话。");
	return current === "preview" ? current : args.access;
}

export function projectAccess(message: string, previous?: ProjectAccess): ProjectAccess {
	if (/(?:等|待|要|需要)?我(?:先)?(?:确认|同意|批准)(?:后|完|以后|之后|了)?(?:再|才能)|先(?:给我|让我)?确认(?:方案|后再)/u.test(message)) return "propose";
	if (/(?:只|仅|先)(?:想|要|需|让我|给我)?(?:看|给|列|做|出|展示|讨论|说明)(?:看|一下|个|一份)?(?:方案|预览|计划)|(?:别|不许|请勿|不要|暂不|不用)(?:直接|实际|真的|立刻|马上)?(?:改|动|写入|执行|应用|保存|开始制作|继续制作)|仅预览/u.test(message)) return "preview";
	// An earlier restriction applies to follow-ups until the user grants execution.
	if (previous && previous !== "apply" &&
		!/(?:确认|同意|批准|允许|可以|现在|直接|开始|请)(?:执行|应用|按.{0,12}(?:改|做)|替换|修改|保存|继续制作)|^(?:确认|同意|执行|应用)[。！!\s]*$/u.test(message)) return previous;
	return "apply";
}

export interface DeliveryRef {
	projectId: string;
	taskId: string;
	number: number;
	sceneId: string;
	operationId: string;
}

/** Durable bindings decide which task may contribute detailed records to this turn. */
export function scopedTaskDetails(projectId: string, taskId?: string, deliveries: readonly DeliveryRef[] = []) {
	return (record: {projectId?: string; taskId?: string}) =>
		(record.projectId === projectId && record.taskId === taskId) ||
		deliveries.some(d => d.projectId === record.projectId && d.taskId === record.taskId);
}

export type ProjectObjectRef = import("./project-facts").ProjectObjectRef | {
	projectId: string; taskId: string; operationId: string; copyRevision: number; segmentId?: string; criteriaRevision?: number;
};

export function matchesProjectCandidate(target: unknown, candidates: readonly ProjectObjectRef[]) {
	return isProjectObjectRef(target) && candidates.some(c => "version" in c && c.projectId === target.projectId &&
		c.taskId === target.taskId && c.version === target.version && c.sceneId === target.sceneId &&
		c.revision === target.revision && c.segmentId === target.segmentId);
}

export function collectProjectRefs(value: unknown, projectId: string): ProjectObjectRef[] {
	const refs = new Map<string, ProjectObjectRef>();
	function visit(item: unknown, depth: number) {
		if (!item || typeof item !== "object" || depth > 5 || refs.size >= 32) return;
		if (Array.isArray(item)) {
			for (const child of item) visit(child, depth + 1);
			return;
		}
		const row = item as Record<string, unknown>;
		const saved = Number.isInteger(row.version) && typeof row.sceneId === "string" && typeof row.revision === "string";
		const working = typeof row.operationId === "string" && Number.isInteger(row.copyRevision);
		if (row.projectId === projectId && typeof row.taskId === "string" && (saved || working)) {
			const ref = Object.fromEntries(Object.entries(row).filter(([key]) =>
				["projectId", "taskId", "version", "sceneId", "revision", "segmentId", "elementId", "targetId", "operationId", "copyRevision", "criteriaRevision"].includes(key))) as ProjectObjectRef;
			refs.set(JSON.stringify(ref), ref);
			return;
		}
		for (const child of Object.values(row)) visit(child, depth + 1);
	}
	visit(value, 0);
	return [...refs.values()];
}

const actionIntent = {
	create_video: "script_generate", resume: "script_generate", update_conditions: "script_generate",
	after_delivery: "fallback", create_project: "project_create", generate_copy: "copy_generate", adjust_copy: "copy_adjust",
} as const;
const legacyIntents = new Set(["asset_query", "asset_delete", "project_rename", "project_delete", "script_adjust", "fallback"]);
export function handoffTask(args: Record<string, unknown>, message: string, checkpoints: TaskCheckpoint[]) {
	const { request, stepId, action, capability } = args;
	if (typeof request !== "string" || !request.trim() || !message.includes(request) ||
		typeof stepId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,70}$/u.test(stepId))
		throw new Error("交接需要稳定步骤 ID 和原话中的具体委托。");
	const intent = action === "legacy_operation" && typeof capability === "string" && legacyIntents.has(capability)
		? capability as Intent : typeof action === "string" && Object.hasOwn(actionIntent, action)
			? actionIntent[action as keyof typeof actionIntent] : undefined;
	if (!intent) throw new Error("没有对应的任务交接能力。");
	const task: QueryIntentTask = { intent, query_task_id: stepId, user_request: request, rewritten_request: request };
	if (action === "resume" || action === "update_conditions") {
		const checkpoint = checkpoints.find(c => c.taskId === args.taskId && c.operationId === args.checkpointId);
		if (!checkpoint) throw new Error("请按当前检查点指定任务和操作。");
		const terms = args.terms;
		if (action === "update_conditions" && (!Array.isArray(terms) || !terms.length ||
			terms.some(t => typeof t !== "string" || !t.trim() || !request.includes(t)))) throw new Error("筛选线索需要来自当前原话。");
		task.continuation = { taskId: checkpoint.taskId, operationId: checkpoint.operationId,
			action: action === "resume" ? "resume" : "add_search_clue", targetId: checkpoint.targetId,
			...(Array.isArray(terms) && { terms: terms as string[] }) };
	}
	return task;
}
