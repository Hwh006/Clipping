import { segmentLocation } from "./semantic-edit-request";
import { requestText, requestsProjectChange } from "./chat";
import { approvesPendingProduction } from "./pending-questions";
import { productionRequest } from "./production-request";
import { requestsSemanticCutInstruction } from "./semantic-request";
import { namedProjects, type Intent } from "./conversation";
import type { IntentDispatchTask } from "./multi-intent-dispatch";
import type { TaskCheckpoint } from "./query-rewrite";
import { isProjectObjectRef } from "./project-facts";

export type ProjectAccess = "apply" | "propose" | "preview";

function wholeTurnInstructions(text: string) {
	const localObject = "(?:其[他它余]|别的|余下|剩余|未指定|字幕|配音|旁白|音频|转场|原文|原稿|采用稿|文案|稿件|第[一二三四五六七八九十0-9]+段)";
	const keep = "(?:不要|别|不许|请勿|不用|暂不)(?:再|去|直接|随便)?(?:改动|修改|调整|改|动|换|删|碰)";
	return text.replace(new RegExp(`${keep}\\s*${localObject}[^，,；;。\\n]*|${localObject}[^，,；;。\\n]{0,10}${keep}`,"gu"), "");
}

export function narrowProjectAccess(current: ProjectAccess, args: Record<string, unknown>, message: string): ProjectAccess {
	if (typeof args.quote !== "string" || !args.quote.trim() || !message.includes(args.quote) ||
		(args.access !== "preview" && args.access !== "propose")) throw new Error("约束需要引用本轮的用户原话。");
	const overall = wholeTurnInstructions(message);
	if (overall !== message && (!overall.includes(args.quote) || !wholeTurnInstructions(args.quote).trim()) &&
		projectAccess(overall) === "apply" && !/(?:我来决定|等我|待我|给我选|让我选)/u.test(overall))
		throw new Error("这项约束保护指定内容，不能将整轮改为仅预览；请按原委托核对可修改的对象。");
	return current === "preview" ? current : args.access;
}

export function projectAccess(message: string, previous?: ProjectAccess): ProjectAccess {
	message = wholeTurnInstructions(requestText(message));
	if (/(?:等|待|要|需要)?我(?:先)?(?:确认|同意|批准)(?:后|完|以后|之后|了)?(?:再|才能)|先(?:给我|让我)?确认(?:方案|后再)/u.test(message)) return "propose";
	if (/(?:只|仅|先)(?:想|要|需|让我|给我)?(?:看|给|列|做|出|展示|讨论|说明)(?:看|一下|个|一份)?(?:方案|预览|计划)|(?:别|不许|请勿|不要|暂不|不用)(?:直接|实际|真的|立刻|马上)?(?:改|动|写入|执行|应用|保存|开始制作|继续制作)|仅预览/u.test(message)) return "preview";
	// An earlier restriction applies to follow-ups until the user grants execution.
	if (previous && previous !== "apply" && !requestsProjectChange(message) && !approvesPendingProduction(message) &&
		!requestsSemanticCutInstruction(productionRequest(message).instruction) &&
		!/^(?:请|现在)?开始(?:生成|制作)(?:吧|了)?[。！!]?$/u.test(message) &&
		!/(?:确认|同意|批准|允许|可以|现在|直接|开始|请)(?:执行|应用|按.{0,12}(?:改|做)|替换|修改|保存|继续制作)|^(?:确认|同意|执行|应用)[。！!\s]*$/u.test(message)) return previous;
	return "apply";
}

function maskProjectQuotes(message: string) {
	return message.replace(/「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|《[^》]*》|"[^"\n]*"|'[^'\n]*'/gu, text => "~".repeat(text.length));
}

/** Recover the full sentence containing a verbatim step. A model cannot omit a
 * condition by quoting its consequent, nor detach a sentence from an unfinished guard. */
export function projectStepInstruction(message: string, quote?: unknown) {
	if (quote === undefined || quote === message) return message;
	if (typeof quote !== "string" || !quote.trim()) throw new Error("操作步骤需要本轮用户原话。");
	const rawQuote = quote.trim();
	const start = message.indexOf(rawQuote);
	if (start < 0 || start !== message.lastIndexOf(rawQuote)) throw new Error("请逐字引用本轮中可以唯一定位的操作及条件。");
	const bounds = maskProjectQuotes(message);
	const separated = bounds.replace(/[，,](?=\s*(?:另外|另行|此外|然后|接着|再))/gu, "；");
	const matches = [...separated.matchAll(/[^。；;！？!?\n]+[。；;！？!?\n]*/gu)];
	const end = start + rawQuote.length;
	const first = matches.findIndex(r => r.index! + r[0].length > start);
	const last = matches.findLastIndex(r => r.index! < end);
	if (first < 0 || last < first) return message;
	const selected = matches.slice(first, last + 1);
	const before = matches.slice(0, first);
	const after = matches.slice(last + 1);
	// Preserve a guard which governs the next sentence, including trailing prerequisites.
	// A complete conditional already names its own consequence within the other step.
	const independent = /^\s*(?:另(?:外|行)?|独立|同时另|此外|除此之外|还要单独)/u;
	const hasOwnAction = (sentence: string) => {
		const outcome = /(?:就|则|才|那么|\bthen\b)([^。；;！？!?\n]+)/u.exec(sentence)?.[1]?.trim();
		return !!outcome && !/^(?:不要|不能|不应|别|暂不|不许|禁止|取消|停止|跳过)/u.test(outcome);
	};
	if (before.some(r => hasProjectCondition(r[0])) && !independent.test(selected[0][0]) &&
		!before.filter(r => hasProjectCondition(r[0])).every(r => hasOwnAction(r[0]))) return message;
	const nextGuard = after.findIndex(r => hasProjectCondition(r[0]));
	if (nextGuard !== -1 && !after.slice(0,nextGuard+1).some(r => independent.test(r[0])) &&
		!hasOwnAction(after[nextGuard][0])) return message;
	return message.slice(selected[0].index!, selected.at(-1)!.index! + selected.at(-1)![0].length).trim();
}

/** Bind a clarified edit to the original step and the user's complete answer.
 * Quoting only the answer may identify an object, but cannot discard the original conditions. */
export function clarifiedProjectStep(original: string, answer: string, quote?: unknown) {
	const reply = answer.trim();
	const joined = (step: string) => step + "\n用户补充：" + answer;
	if (quote === undefined) return joined(original);
	if (typeof quote !== "string" || !quote.trim()) throw new Error("续接步骤需要原委托的原话。");
	const text = quote.trim();
	if (reply.includes(text)) return joined(original);
	// The model may copy the two separate messages together, with or without a separator.
	let step = text;
	if (!original.includes(text) && reply && text.endsWith(reply)) {
		step = text.slice(0, -reply.length).trimEnd();
		if (!original.includes(step)) step = step.replace(/用户补充：$/u, "").trimEnd();
	}
	return joined(projectStepInstruction(original, step));
}

export function hasProjectCondition(text: string) {
	return /如果|假如|倘若|找不到|实在没有|没有.{0,10}(?:才|再|就)|若是|若仅|若只|(?:^|[，,。\s])若|只有|仅当|除非|要是|的话|\b(?:if|unless)\b/iu.test(maskProjectQuotes(text));
}

function isManuscriptOnly(
	{ instruction, copy }: ReturnType<typeof productionRequest>,
	manuscriptText: unknown,
) {
	return !instruction && Boolean(copy?.trim()) && copy === manuscriptText;
}

export function manuscriptNamedProject(message: string, manuscript: string | undefined, projects: { id: string; name: string }[]) {
	if (!manuscript) return undefined;
	const start = message.indexOf(manuscript);
	if (start === -1 || message.indexOf(manuscript, start + manuscript.length) !== -1) return undefined;
	const before = message.slice(0, start).split(/[。！？；;\n]/u).at(-1) ?? "";
	const matches = namedProjects(before, projects);
	return matches.length === 1 ? matches[0].id : undefined;
}

export function projectHandoffQuote(message: string, quote: unknown, manuscript: string | undefined,
	projects: { id: string; name: string }[], projectId: string) {
	const manuscriptProject = manuscriptNamedProject(message, manuscript, projects);
	if (manuscriptProject) return manuscriptProject === projectId;
	if (typeof quote !== "string" || !quote.trim() || !message.includes(quote)) return false;
	const matches = namedProjects(quote, projects);
	return matches.length === 1 && matches[0].id === projectId;
}

/** Use the instruction outside the manuscript to recover conditions. Pi may
 * hand off new production when the user turn supplies the complete manuscript. */
export function handoffInstruction(
	message: string,
	request: string,
	handoff?: { action?: unknown; manuscriptText?: unknown },
) {
	const parsed = productionRequest(message);
	if (["create_video", "set_manuscript"].includes(String(handoff?.action)) && isManuscriptOnly(parsed, handoff?.manuscriptText))
		return "";
	const { instruction, ambiguousBody } = parsed;
	const step = productionRequest(request).instruction;
	const start = instruction.indexOf(step);
	if (!step || start < 0 || !/[^~\s，,。；;！？!?]/u.test(maskProjectQuotes(instruction).slice(start, start + step.length)))
		throw new Error("任务步骤须引用制作或操作指令，不能仅引用稿件正文。");
	const located = projectStepInstruction(instruction, step);
	// An unlabeled tail may still contain a prerequisite rather than supplied copy.
	return ambiguousBody ? located + "\n" + ambiguousBody : located;
}

/** A version's picture comparison proves change in placement or source. Other
 * prerequisites, including combinations of two facts, require their own proof. */
export function canVerifyPictureChange(instruction: string) {
	const text = maskProjectQuotes(instruction);
	const guard = /(?:如果|假如|要是|若是?|只要|只有|仅当|除非|\bif\b)\s*([^，,。；;\n]*?)(?=就|才|则|[，,。；;\n]|$)/giu;
	const conditions = [...text.matchAll(guard)];
	if (conditions.length > 1 || /(?:并且|而且|同时还|还要|且|以及|\band\b)/iu.test(conditions[0]?.[0] ?? text) ||
		/[，,]\s*(?:并且|而且|同时还|还要|且|以及|\band\b)/iu.test(text)) return false;
	const predicate = conditions[0]?.[1] ?? text.match(/([^，,。；;\n]+?)(?:的话|就|才)/u)?.[1];
	if (!predicate || !/(?:换|改|变|动过|差异|不同|不一样|changed?|differ)/iu.test(predicate)) return false;
	// With an explicit field, check which field actually changed. Source, playback interval
	// and ordered pictures are present in the comparison. A segment ordinal alone is a location.
	if (/(?:证据|检索|查证|字幕|文案|稿件|配音|声音|音轨|备注|标题|审核|待办)/u.test(predicate)) return false;
	const field = "(?:画面|镜头|实际原片|源区间|picture|footage)";
	const change = "(?:发生(?:了)?变化|有(?:所)?变(?:化|更)|被(?:替换|更换|改动)|换[过了]|改[过了]|动过|变[过了化更]|不(?:同|一样)|changed?|differ(?:ent)?)";
	const fieldChanged = new RegExp(field + "(?:都|只|仅|确实|已经|实际|的内容|\\s)*" + change +
		"(?=[过了的\\s]*$)|" + change + "(?:了|它的|该段的|的|\\s)*" + field + "(?=[了的\\s]*$)", "iu");
	if (fieldChanged.test(predicate)) return true;
	// Users often omit “画面” after asking for a cut comparison. Accept the unqualified
	// positional change only if the rest of the condition describes change, not another fact.
	if (segmentLocation(predicate).segmentNumber === undefined) return false;
	const remainder = predicate.replace(/第\s*[\d一二三四五六七八九十]+\s*(?:个)?段(?:落)?|开头|开场/gu,"")
		.replace(/发生|变化|变更|不一样|不同|整条片|当前版|镜头|(?:只|仅|有|是|换|动|改|变|过|了|的|才|段|被|它|在|处|一|\s)/gu,"");
	return !remainder;
}

/** When an exclusive version condition names one segment by position, verify that
 * position from the cut itself. A list copied from the comparison is not user scope. */
export function namedChangeCondition(instruction: string) {
	// The conditional comparator already means “only these segments changed”.
	// Parse the exclusive scope before the action using the ordinary position resolver.
	const matches = [...maskProjectQuotes(instruction).matchAll(/(?:只有|仅当|只|仅|唯[一独])([^，,。；;\n]*?)(?=就|才|则|时[，,]|[，,。；;\n]|$)/gu)];
	const conditions = matches.flatMap(clause => {
		const description = clause[1];
		if (/^(?:把|将|做|看|想|读)/u.test(description) || /[与和、或至到]/u.test(description) ||
			!/(?:变|改|动|换|不同|差异)/u.test(description)) return [];
		const ordinal = segmentLocation(description).segmentNumber;
		return ordinal === undefined ? [] : [{ordinal, quote:clause[0]}];
	});
	return conditions.length === 1 ? conditions[0] : undefined;
}

export function checkNamedChangeScope(instruction: string, expected: readonly string[], segments: readonly {id: string}[]) {
	const condition = namedChangeCondition(instruction);
	if (condition && (expected.length !== 1 || segments[condition.ordinal - 1]?.id !== expected[0]))
		throw new Error("提交的差异范围与原话中限定的段落不一致。请按用户条件核对。");
}

export interface DeliveryRef {
	projectId: string;
	taskId: string;
	number: number;
	sceneId: string;
	operationId: string;
}

export interface ProjectGenerationGrant {
	chatId:string; projectId:string; productionId:string; parentId:string; stepId:string; request:string; manuscriptText?:string;
	continuationInstruction?: string;
}

function matchesProjectGenerationGrant(
	grant: ProjectGenerationGrant | undefined,
	scope: { chatId: string; projectId: string; productionId?: string },
	instruction: string,
): grant is ProjectGenerationGrant {
	return !!grant && grant.chatId === scope.chatId && grant.projectId === scope.projectId &&
		grant.productionId === scope.productionId && !!grant.request.trim() && instruction.includes(grant.request);
}

export function canStartManuscriptHandoff(
	grant: ProjectGenerationGrant | undefined,
	scope: { chatId: string; projectId: string; productionId?: string },
	source?: { id: string; text: string },
) {
	return !!source && matchesProjectGenerationGrant(grant, scope, source.text) &&
		grant.parentId === source.id && (isManuscriptOnly(productionRequest(source.text), grant.manuscriptText) ||
			!!grant.continuationInstruction && source.text === grant.manuscriptText);
}

export function creationApproval(grant:ProjectGenerationGrant | undefined, run:{chatId:string;projectId:string;productionId?:string;sceneId:string;copyRevision:number;instruction:string}) {
	if (!grant) return;
	const original = grant.continuationInstruction?.trim();
	const instruction = original && original === run.instruction.trim() ? grant.request : run.instruction;
	if (!matchesProjectGenerationGrant(grant, run, instruction)) return;
	return { eventId: `${grant.parentId}/create/${grant.stepId}`, sceneId:run.sceneId,copyRevision:run.copyRevision,arrangementRevision:1 };
}

/** Durable bindings decide which task may contribute detailed records to this turn. */
export function scopedTaskDetails(projectId: string, taskId?: string, deliveries: readonly DeliveryRef[] = []) {
	return (record: {projectId?: string; taskId?: string}) =>
		(record.projectId === projectId && record.taskId === taskId) ||
		deliveries.some(d => d.projectId === record.projectId && d.taskId === record.taskId);
}

/** Older conversation records can have a selected production before its task ID has been written back. */
export function boundProjectTask(projectId: string, production: { id: string; taskId?: string } | undefined,
	checkpoints: readonly TaskCheckpoint[]) {
	if (!production || production.taskId) return production?.taskId;
	const matches = new Set(checkpoints.filter(c => c.projectId === projectId && c.productionId === production.id)
		.map(c => c.taskId));
	return matches.size === 1 ? matches.values().next().value : undefined;
}

/** Resolve missing identifiers only within the verified checkpoints visible to this turn. */
export function selectHandoffCheckpoint(checkpoints: readonly TaskCheckpoint[], args: Record<string, unknown>) {
	const matching = checkpoints.filter(c => (args.taskId === undefined || c.taskId === args.taskId) &&
		(args.productionId === undefined || c.productionId === args.productionId) &&
		(args.checkpointId === undefined || c.operationId === args.checkpointId));
	return matching.length === 1 ? matching[0] : undefined;
}

export function sameProjectCheckpoint(before: Partial<TaskCheckpoint> | undefined, after: TaskCheckpoint | undefined) {
	const keys = ["projectId","taskId","productionId","operationId","messageId","stage","copyRevision","written","segmentId","targetId","criteriaRevision"] as const;
	return !!before && !!after && keys.every(key=>before[key] === after[key]);
}

export type ProjectObjectRef = import("./project-facts").ProjectObjectRef | {
	projectId: string; taskId: string; operationId: string; copyRevision: number; segmentId?: string; criteriaRevision?: number;
};

export function matchesProjectCandidate(target: unknown, candidates: readonly ProjectObjectRef[]) {
	return isProjectObjectRef(target) && candidates.some(c => "version" in c && c.projectId === target.projectId &&
		c.taskId === target.taskId && c.version === target.version && c.sceneId === target.sceneId &&
		c.revision === target.revision && c.segmentId === target.segmentId);
}

export function clarificationText(values: unknown[], candidates: readonly ProjectObjectRef[], answer: string) {
	const lines = new Set<string>();
	const normalized = (text:string) => text.replace(/[\p{P}\s]/gu, "");
	for (const value of values) {
		if (!value || typeof value !== "object" || !("rows" in value) || !Array.isArray(value.rows)) continue;
		for (const row of value.rows) {
			if (!row || !matchesProjectCandidate(row.ref,candidates) || typeof row.text !== "string" || !Number.isInteger(row.ordinal)) continue;
			const text = row.text.trim();
			answer = answer.replace(/([「“"])([^」”"\n]+)([」”"])/gu, (original, open:string, quoted:string, close:string) =>
				normalized(quoted) === normalized(text) ? open + text + close : original);
			if (!text || answer.includes(text)) continue;
			const t = row.timeline;
			const window = t && [t.startSec,t.endSec].every(Number.isFinite) ? `（${+t.startSec.toFixed(3)}–${+t.endSec.toFixed(3)} 秒）` : "";
			lines.add(`第 ${row.ordinal} 段${window}「${text}」`);
		}
	}
	return [answer, ...(lines.size ? ["本轮核对的候选原文", ...lines] : [])].join("\n");
}

/** A newly opened workbench may only have persisted observations from a turn that another tab owns. */
export function persistedProjectFeedback(turn?: {
	semanticCard?: { number: number };
	clarification?: { question: string };
	receipts: readonly unknown[];
}, text = "") {
	if (!turn) return text;
	const saved = turn.semanticCard ? `已保存视频 V${turn.semanticCard.number}。` : undefined;
	const confirmed = [saved, turn.clarification?.question.trim()].filter(Boolean).join("\n");
	if (confirmed) return [text, confirmed].filter(Boolean).join("\n");
	if (text || !turn.receipts.length) return text;
	return `本轮已保存 ${turn.receipts.length} 条工具回执，尚未收到最终答复。`;
}

export function projectConflictFeedback(receipts: readonly {name:string; status:string; value:unknown; args?:Record<string,unknown>}[]) {
	const unresolved = new Map<string,string>();
	const revisionConflicts = new Set<string>();
	const delivered = new Map<string,string>();
	for (const receipt of receipts) {
		const value = receipt.value && typeof receipt.value === "object" ? receipt.value as Record<string, unknown> : {detail:receipt.value};
		if (receipt.name === "task_handoff" && typeof value.stepId === "string" && typeof value.state === "string") {
			const states: Record<string,string> = { accepted:"已受理",running:"执行中",waiting:"等待处理",succeeded:"已完成",failed:"失败",blocked:"受阻" };
			if (states[value.state]) delivered.set(value.stepId, `步骤 ${value.stepId} ${states[value.state]}。`);
		}
		if (receipt.name !== "project_edit") continue;
		const ref = value.targetRef ?? receipt.args?.targetRef;
		const scope = isProjectObjectRef(ref) ? JSON.stringify([ref.taskId,value.segmentId ?? ref.segmentId]) : `step:${receipt.args?.stepId ?? receipt.args?.action}`;
		if (receipt.status === "expired" && value.code === "working_revision_changed" && isProjectObjectRef(value.targetRef)) {
			const ref = value.targetRef, segment = value.segmentId ?? ref.segmentId;
			revisionConflicts.add(scope);
			unresolved.set(JSON.stringify([ref.taskId,segment]), `${segment ?? "目标"} 的基线修订为 ${value.expectedRevision}，当前修订为 ${value.actualRevision}。已保留手动修改。可以按当前工作轨重新确认该段的调整范围。`);
		} else if (receipt.status !== "completed" && value.code !== "condition_false" && receipt.args?.mode !== "preview" && receipt.args?.mode !== "propose" && !revisionConflicts.has(scope)) {
			const reason = [value.detail,value.reason,value.result].find((v):v is string=>typeof v === "string" && !!v.trim());
			unresolved.set(scope, `这项编辑尚无已保存的版本回执。${reason ?? `工作台状态为 ${receipt.status}。`}`);
		}
		if (receipt.status !== "completed" || !value.semanticCard || typeof value.semanticCard !== "object" || !("taskId" in value.semanticCard)) continue;
		const edit = value.edit as {operationId?:string; changes?:{before?:{segmentId?:string}; after?:{segmentId?:string}}[]} | undefined;
		if (!edit?.operationId || !Array.isArray(edit.changes)) continue;
		unresolved.delete(scope);
		revisionConflicts.delete(scope);
		for (const change of edit.changes) {
			for (const placement of [change.before, change.after]) {
				if (placement?.segmentId) {
					const saved = JSON.stringify([value.semanticCard.taskId,placement.segmentId]);
					unresolved.delete(saved);
					revisionConflicts.delete(saved);
				}
			}
		}
		if (typeof value.text === "string") delivered.set(edit.operationId,value.text);
	}
	return unresolved.size ? [...new Set([...unresolved.values(),...delivered.values()])].join("\n") : undefined;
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
	set_manuscript: "script_generate",
	after_delivery: "fallback", edit_video: "script_adjust", create_project: "project_create", generate_copy: "copy_generate", adjust_copy: "copy_adjust",
} as const;
const legacyIntents = new Set(["asset_query", "asset_delete", "project_rename", "project_delete"]);
export function handoffTask(args: Record<string, unknown>, message: string, checkpoints: TaskCheckpoint[]) {
	const { request, stepId, action, capability } = args;
	if (typeof request !== "string" || !request.trim() || !message.includes(request) ||
		typeof stepId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,70}$/u.test(stepId))
		throw new Error("交接需要稳定步骤 ID 和原话中的具体委托。");
	const intent = action === "legacy_operation" && typeof capability === "string" && legacyIntents.has(capability)
		? capability as Intent : typeof action === "string" && Object.hasOwn(actionIntent, action)
			? actionIntent[action as keyof typeof actionIntent] : undefined;
	if (!intent) throw new Error("没有对应的任务交接能力。");
	if (args.dependency !== undefined && !args.dependsOnStepId)
		throw new Error("dependency 缺少配对的 dependsOnStepId。本步若是独立委托，保留 request、manuscriptText 和 stepId，移除 dependency 后重试。若确实依赖其他步骤，先登记前一步，再填写其真实 stepId 及依赖类型。");
	const task: IntentDispatchTask = { intent, query_task_id: stepId, user_request: request, rewritten_request: request };
	if (args.manuscriptText !== undefined) {
		const text = args.manuscriptText;
		if (action !== "create_video" && action !== "set_manuscript") throw new Error("此步骤不接受稿件正文，请通过稿件引用指定来源。");
		if (args.sourceDeliveryCallId || (args.dependsOnStepId && args.dependency !== "ordered"))
			throw new Error("manuscriptText 与交付来源同时出现。先核对用户指定的稿源：采用上游交付稿时保留依赖并省略 manuscriptText；采用本轮原稿时保留 manuscriptText。确有步骤顺序仍应登记该顺序。");
		if (typeof text !== "string" || !text.trim() || text.length > 20000 || !message.includes(text) ||
			(action === "create_video" && text.trim() === message.trim()))
			throw new Error("manuscriptText 须逐字复制消息中将入片的原稿并保留换行。引用历史文案时使用稿件引用。");
		task.manuscriptText = text;
	}
	if (action === "resume" || action === "update_conditions") {
		const checkpoint = checkpoints.find(c => c.taskId === args.taskId && c.operationId === args.checkpointId);
		if (!checkpoint) throw new Error("请按当前检查点指定任务和操作。");
		const terms = args.terms;
		if (action === "update_conditions" && (!Array.isArray(terms) || !terms.length ||
			terms.length > 8 || terms.some(t => typeof t !== "string" || !t.trim() || t.length > 100 || !request.includes(t)))) throw new Error("筛选线索需要来自当前原话，每条最多 100 字。");
		task.continuation = { taskId: checkpoint.taskId, operationId: checkpoint.operationId,
			action: action === "resume" ? "resume" : "add_search_clue", targetId: checkpoint.targetId,
			...(Array.isArray(terms) && { terms: terms as string[] }) };
		task.continuationCheckpoint = checkpoint;
	}
	if (action === "create_video" || action === "set_manuscript" || action === "edit_video") task.handoffAction = action;
	return task;
}
