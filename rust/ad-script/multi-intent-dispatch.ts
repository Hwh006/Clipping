import { namedProjects } from "./conversation";
import type { IntentPlan, IntentRelation, QueryIntentTask } from "./intent-recognition";
import type { TaskCheckpoint } from "./query-rewrite";
import { productionRequest } from "./production-request";
import { hasExplicitProjectLead, projectLead, scopedProjectAction, projectReferencesInText, type ProjectReference } from "./project-references";
import type { ProjectChoice } from "./project-requests";

export interface IntentDispatchTask extends QueryIntentTask {
	delivery?: import("./project-turn").DeliveryRef;
	handoffKey?: string;
	manuscriptText?: string;
	manuscriptRef?: string;
	adoptManuscript?: { messageId: string; revision: number };
	manuscriptProjectId?: string;
	productionId?: string;
	handoffAction?: "create_video" | "set_manuscript" | "edit_video";
	editAccess?: import("./project-turn").ProjectAccess;
	editRecoveryBaseline?: import("./edit-recovery").EditWorkerBaseline;
	editTaskId?: string;
	editHandoff?: import("./project-turn").EditHandoff;
	productionSlots?: import("./project-slots").ProjectSlots;
	editQuestionId?: string;
	conversationOnly?: boolean;
	editEvidence?: { name: string; callId: string; excerpt: string }[];
	editCondition?: import("./project-edit-condition").EditCondition;
	memoryRefs?: import("./project-memory").ProjectMemoryRef[];
	deferredRead?: { original?: import("./project-turn").DeliveryRef };
	project?: ProjectChoice;
	implicitProject?: boolean;
	projectChoices?: ProjectChoice[];
	batchProjects?: ProjectChoice[];
	unavailableProjectId?: string;
	requestedVersion?: number;
	continuationCheckpoint?: TaskCheckpoint;
}

export interface IntentDispatchReceipt {
	state: "succeeded" | "failed" | "waiting" | "running" | "blocked" | "skipped";
	result?: { projectId?: string; manuscriptRef?: string; delivery?: import("./project-turn").DeliveryRef };
	/** Conditions evaluated by the host from tool or storage receipts. */
	outcomes?: Record<string, boolean>;
}

export type IntentDispatchGate =
	| { state: "ready"; projectId?: string; manuscriptRef?: string; delivery?: import("./project-turn").DeliveryRef }
	| { state: "waiting" | "blocked" | "skipped"; reason: string; condition?: string };

function projectReferencesForTask(query: string, source: string, references: readonly ProjectReference[]) {
	const matched = new Map<string, ProjectReference>();
	if (!source) return [];
	for (let start = query.indexOf(source); start >= 0; start = query.indexOf(source, start + source.length)) {
		const end = start + source.length;
		for (const reference of references) {
			const within = reference.start < end && reference.end > start;
			const immediatelyBefore = reference.end <= start && /^[\s，,:：]*$/u.test(query.slice(reference.end, start));
			if (within || immediatelyBefore) matched.set(reference.projectId, reference);
		}
	}
	return [...matched.values()];
}



function projectNames(message: string, projects: ProjectChoice[]) {
	const instruction = productionRequest(message).instruction.trim();
	const leading = projects.flatMap((project) => {
		const name = project.name.trim();
		if (!name) return [];
		const stem = name.replace(/^(?:项目|工程)\s*|\s*(?:项目|工程)$/gu, "");
		const alias = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
		const bare = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
		const variants = bare ? `(?:${alias}|(?:项目|工程)\\s*${bare}|${bare}\\s*(?:项目|工程))` : alias;
		const pattern = new RegExp(projectLead.source + '[「『“"]?(' + variants + ')[」』”"]?(?=' + scopedProjectAction + ')', "u");
		const hit = instruction.match(pattern)?.[1];
		return hit ? [{ project, length: hit.length, exact: hit === name }] : [];
	});
	const longest = Math.max(...leading.map(({ length }) => length), 0);
	const best = leading.filter(({ length }) => length === longest);
	const exact = best.filter((match) => match.exact);
	return best.length ? (exact.length ? exact : best).map(({ project }) => project) : namedProjects(instruction, projects);
}

function usesProjectsFromReceipt(relation: IntentRelation) {
	return relation.type === "depends_on" && /\bprojectId\b/u.test(relation.use_result ?? "");
}

export function planIntentDispatch({ plan, originalQuery, projectReferences, projects, currentProjectId, checkpoints = [] }: {
	plan: IntentPlan;
	originalQuery: string;
	projectReferences: readonly ProjectReference[];
	projects: ProjectChoice[];
	currentProjectId?: string;
	checkpoints?: readonly TaskCheckpoint[];
}): IntentDispatchTask[] {
	const tasks = new Map(plan.tasks.map((task) => [task.query_task_id, task]));
	const catalog = new Map(projects.map((project) => [project.id, project]));
	const verified = projectReferencesInText(originalQuery, projectReferences);
	return plan.execution_order.map((taskId) => {
		const task = tasks.get(taskId)!;
		const requested = [...new Set([...task.rewritten_request.matchAll(/[VvＶｖ]\s*(\d+)/gu)]
			.map((match) => Number(match[1])).filter((version) => Number.isSafeInteger(version) && version > 0))];
		const result: IntentDispatchTask = { ...task, ...(requested.length === 1 && { requestedVersion: requested[0] }) };
		if (task.intent === "project_create") return result;
		const references = projectReferencesForTask(originalQuery, task.user_request, verified);
		if (task.intent === "project_delete" && /全部|一并|一起|都删|批量|和|及|、|两个|这几/u.test(task.user_request)) {
			const named = references.length ? references.flatMap((ref) => catalog.get(ref.projectId) ?? []) :
				projects.filter(({ name }) => name && task.user_request.includes(name));
			const unique = [...new Map(named.map((p) => [p.id, p])).values()];
			if (unique.length > 1 && new Set(unique.map((p) => p.name)).size === unique.length)
				return { ...result, project: unique[0], batchProjects: unique };
		}
		if (references.length === 1) {
			const id = references[0].projectId;
			const project = catalog.get(id);
			return project ? { ...result, project } : { ...result, unavailableProjectId: id };
		}
		if (references.length > 1 && task.intent === "script_generate") {
			const named = projectNames(task.rewritten_request, projects).filter(p => references.some(ref => ref.projectId === p.id));
			if (named.length === 1) return { ...result, project: named[0] };
		}
		if (references.length > 1)
			return { ...result, projectChoices: references.flatMap(({ projectId }) => {
				const project = catalog.get(projectId);
				return project ? [project] : [];
			}) };
		if (plan.relations.some((relation) => relation.type === "depends_on" && relation.to === taskId && usesProjectsFromReceipt(relation))) return result;
		// A shared clue can produce several scoped continuations for the same verbatim phrase.
		// Keep an explicit project qualifier from the full utterance when all tasks quote that phrase.
		const source = task.continuation && plan.tasks.every(t => t.user_request === task.user_request) ? originalQuery : task.user_request;
		const fromSource = projectNames(source, projects);
		const sourceInstruction = productionRequest(source).instruction.trim();
		if (!fromSource.length && hasExplicitProjectLead(sourceInstruction))
			return { ...result, projectChoices: [] };
		if (task.intent === "script_generate" && fromSource.length > 1) {
			const named = projectNames(task.rewritten_request, fromSource);
			if (named.length === 1) return { ...result, project: named[0] };
		}
		if (!fromSource.length && task.continuation) {
			const ref = task.continuation;
			const checkpoint = checkpoints.find(c => c.taskId === ref.taskId && c.operationId === ref.operationId);
			const project = checkpoint && catalog.get(checkpoint.projectId);
			if (project) return { ...result, project };
		}
		const candidates = fromSource.length ? fromSource : projectNames(task.rewritten_request, projects);
		if ((task.intent === "project_delete" || task.intent === "project_rename") && !fromSource.length &&
			!/(?:当前|本项目|本工程|这个|这项|刚建|刚才|刚创建)/u.test(sourceInstruction))
			return { ...result, projectChoices: [] };
		if (candidates.length === 1) return { ...result, project: candidates[0] };
		if (candidates.length > 1) return { ...result, projectChoices: candidates };
		const current = currentProjectId && catalog.get(currentProjectId);
		if (current) return { ...result, project: current, implicitProject: true };
		return currentProjectId ? { ...result, unavailableProjectId: currentProjectId } : result;
	});
}

export function intentDispatchGate({ taskId, relations, receipts }: {
	taskId: string;
	relations: readonly IntentRelation[];
	receipts: Readonly<Record<string, IntentDispatchReceipt | undefined>>;
}): IntentDispatchGate {
	let projectId: string | undefined;
	let manuscriptRef: string | undefined;
	let delivery: import("./project-turn").DeliveryRef | undefined;
	const receipt = (id: string) => Object.hasOwn(receipts, id) ? receipts[id] : undefined;
	for (const relation of relations) {
		if (relation.type === "parallel") continue;
		if (relation.type === "exclusive") {
			if (!relation.tasks.includes(taskId) || relation.selected === taskId) continue;
			if (relation.selected) return { state: "skipped", reason: "用户已选择另一项操作。" };
			return { state: "waiting", reason: "请先选择要执行的方案。" };
		}
		if (relation.to !== taskId) continue;
		const prior = relation.from ? receipt(relation.from) : undefined;
		if (relation.type === "ordered") {
			if (prior?.state === "running") return { state: "waiting", reason: "等待先安排上一项。" };
			continue;
		}
		if (relation.type === "depends_on") {
			if (!prior || prior.state === "running" || prior.state === "waiting")
				return { state: "waiting", reason: "等待前置任务成功。", condition: relation.condition };
			if (prior.state !== "succeeded")
				return { state: "blocked", reason: "前置任务未成功。", condition: relation.condition };
			if (relation.use_result) {
				const usesProject = usesProjectsFromReceipt(relation);
				const usesManuscript = /\bmanuscriptRef\b/u.test(relation.use_result);
				const usesDelivery = /\bdeliveryRef\b/u.test(relation.use_result);
				if (usesDelivery) {
					if (!prior.result?.delivery) return { state: "waiting", reason: "等待前置任务实际保存的成片。" };
					if (delivery && delivery.operationId !== prior.result.delivery.operationId) return { state: "blocked", reason: "前置任务指向多个成片，请明确采用范围。" };
					delivery = prior.result.delivery;
				}
				if (!usesProject && !usesManuscript && !usesDelivery || usesProject && !prior.result?.projectId || usesManuscript && !prior.result?.manuscriptRef)
					return { state: "blocked", reason: "前置任务缺少所需回执。", condition: relation.condition };
				if (usesProject) {
					if (projectId && projectId !== prior.result!.projectId)
						return { state: "blocked", reason: "不同前置回执指向不同的项目。", condition: relation.condition };
					projectId = prior.result!.projectId;
				}
				if (usesManuscript) {
					if (manuscriptRef && manuscriptRef !== prior.result!.manuscriptRef)
						return { state: "blocked", reason: "前置任务给出了多份稿件，请指定一份。", condition: relation.condition };
					manuscriptRef = prior.result!.manuscriptRef;
				}
			}
			continue;
		}
		const verified = (relation.from ? prior : receipt(taskId))?.outcomes;
		const outcome = verified && Object.hasOwn(verified, relation.condition) ? verified[relation.condition] : undefined;
		if (prior?.state === "running" || outcome === undefined) {
			if (prior?.state === "failed" || prior?.state === "blocked" || prior?.state === "skipped")
				return { state: "blocked", reason: "未能核实前置条件。", condition: relation.condition };
			return { state: "waiting", reason: "等待核实触发条件。", condition: relation.condition };
		}
		if (!outcome) return { state: "skipped", reason: "触发条件未满足。", condition: relation.condition };
		if (relation.type === "fallback_branch" && relation.decision_required)
			return { state: "waiting", reason: "请先确认备选操作。", condition: relation.condition };
	}
	return { state: "ready", ...(projectId && { projectId }), ...(manuscriptRef && { manuscriptRef }), ...(delivery && { delivery }) };
}

/** Enforce business edges, preserving the default order except for independent production or lookup work. */
export async function dispatchIndependentTasks(tasks: IntentDispatchTask[], relations: IntentRelation[],
	dispatch: (taskId: string) => Promise<void>) {
	const running = new Map<string, Promise<void>>();
	for (const [index, task] of tasks.entries()) {
		const dependencies = tasks.slice(0, index).filter(prior => {
			const edge = relations.some(r => "from" in r && r.from === prior.query_task_id && r.to === task.query_task_id);
			if (edge) return true;
			const parallel = relations.some(r => r.type === "parallel" &&
				r.tasks.includes(task.query_task_id) && r.tasks.includes(prior.query_task_id));
			const independent = [task, prior].every(t => ["script_generate", "asset_query", "project_create"].includes(t.intent)) &&
				(task.implicitProject || prior.implicitProject || task.project?.id !== prior.project?.id);
			const separateProjects = task.project?.id && prior.project?.id && task.project.id !== prior.project.id &&
				[task, prior].every(t => ["script_generate", "script_adjust", "copy_generate", "copy_adjust", "asset_query"].includes(t.intent));
			return !parallel && !independent && !separateProjects;
		});
		running.set(task.query_task_id, Promise.allSettled(dependencies.map(d => running.get(d.query_task_id))).then(() => dispatch(task.query_task_id)));
	}
	const results = await Promise.allSettled(running.values());
	const failure = results.find(r => r.status === "rejected");
	if (failure?.status === "rejected") throw failure.reason;
}
