import { explicitlyRelaxesGap } from "./gap-impact";
import type { ProductionTrack } from "./production-track";
import { parseVisualCriteriaPatch, type VisualCriteriaPatch } from "./task-visual-criteria";

type Gap = NonNullable<ProductionTrack["gap"]>;
export interface QuestionObservation {
	id: string;
	messageId: string;
	projectId: string;
	taskId: string;
	productionId?: string;
	/** Original production operation, used to read its checkpoint after reconnect. */
	sourceId: string;
	kind: "gap" | "approval" | "duration" | "slot";
	prompt: string;
	segmentNumber?: number;
	gap?: Gap;
}
export interface WorkQuestion extends QuestionObservation {
	status: "queued" | "asked" | "deferred" | "answered" | "invalid";
	invalidReason?: string;
}
export interface SentQuestionMessage {
	id: string;
	text: string;
	shownQuestionId?: string;
	cardQuestionId?: string;
}
export interface QuestionAction {
	questionId: string;
	type: "skip" | "revise" | "retry" | "defer" | "reopen" | "undo-skip" | "approve" | "relax-duration" | "update-segment";
	text?: string;
	visual?: VisualCriteriaPatch;
	acceptImpact?: boolean;
	nextQuestionId?: string;
}
export interface QuestionDecision extends QuestionAction {
	operationId: string;
	messageId: string;
	projectId: string;
	taskId: string;
	status: "accepted" | "issued" | "unknown" | "applied" | "not-applied" | "superseded";
	previousOperationId?: string;
	receipt?: string;
}
export interface QuestionLedger {
	questions: WorkQuestion[];
	messages: (SentQuestionMessage & { visibleQuestions: string[] })[];
	decisions: QuestionDecision[];
}
export function openQuestion(q: WorkQuestion) {
	return q.status === "asked" || q.status === "queued" || q.status === "deferred";
}
function advance(questions: WorkQuestion[], nextId?: string) {
	if (questions.some(q => q.status === "asked")) return questions;
	const next = questions.find(q => q.id === nextId && openQuestion(q)) ?? questions.find(q => q.status === "queued");
	return questions.map(q => q === next ? { ...q, status: "asked" as const } : q);
}
/** Observations are the complete set of currently applicable questions in this chat. */
export function syncQuestions(prior: QuestionLedger | undefined, observations: QuestionObservation[]): QuestionLedger {
	const ledger = prior ?? { questions: [], messages: [], decisions: [] };
	const active = new Map(observations.map(q => [q.id, q]));
	const questions = ledger.questions.map(q => {
		const observation = active.get(q.id);
		active.delete(q.id);
		if (observation) return { ...q, ...observation };
		if (!openQuestion(q)) return q;
		return { ...q, status: "invalid" as const, invalidReason: "最新任务记录已结束该待办或改变了问题修订。" };
	});
	for (const observation of active.values()) questions.push({ ...observation, status: "queued" });
	return { ...ledger, questions: advance(questions) };
}
export function captureQuestion(ledger: QuestionLedger, input: SentQuestionMessage): QuestionLedger {
	const saved = ledger.messages.find(m => m.id === input.id);
	if (saved) {
		if (saved.text !== input.text) throw new Error("消息 ID 已被其他原话使用。");
		return ledger;
	}
	return { ...ledger, messages: [...ledger.messages, { ...input, visibleQuestions: ledger.questions.map(q => q.id) }] };
}
function validAction(question: WorkQuestion, action: QuestionAction) {
	if (action.type === "defer" || action.type === "reopen") return;
	if ((action.type === "approve" && question.kind === "approval") ||
		(action.type === "relax-duration" && question.kind === "duration")) return;
	const gap = question.gap;
	if (!gap) throw new Error("该答复不在此问题的可选操作中。");
	if (action.type === "revise" && action.text?.trim() && action.text.length <= 20000) return;
	if (action.type === "update-segment" && gap.targetId && parseVisualCriteriaPatch(action.visual)) return;
	if (action.type === "skip") {
		if (gap.impact ? action.acceptImpact : gap.canSkip) return;
		throw new Error("跳过这段前需要确认当前配音、字幕及时长的具体影响。");
	}
	if (action.type === "retry" || action.type === "undo-skip") return;
	throw new Error("请按此问题的可选操作提供完整答复。");
}

/** Bind an Agent decision to the observed question, without interpreting the user's prose again. */
export function bindAgentQuestionAction(question: WorkQuestion, answer: unknown): QuestionAction | undefined {
	if (!answer || typeof answer !== "object" || !openQuestion(question)) return;
	const { type, text, acceptImpact } = answer as Record<string, unknown>;
	const base = { questionId: question.id };
	if (type === "approve" && question.kind === "approval") return { ...base, type };
	if (type === "relax-duration" && question.kind === "duration") return { ...base, type };
	if (question.kind !== "gap" || !question.gap) return;
	if (type === "retry") return { ...base, type };
	if (type === "update-segment" && question.gap.targetId) {
		const visual = parseVisualCriteriaPatch((answer as Record<string, unknown>).visual);
		return visual && { ...base, type, visual };
	}
	if (type === "skip" && (question.gap.impact ? acceptImpact === true : question.gap.canSkip))
		return { ...base, type, acceptImpact: acceptImpact === true };
	if (type === "revise" && typeof text === "string" && text.trim() && text.length <= 20000)
		return { ...base, type, text };
}
export function acceptQuestion(ledger: QuestionLedger, messageId: string, action: QuestionAction, observedByAgent = false) {
	const message = ledger.messages.find(m => m.id === messageId);
	const question = ledger.questions.find(q => q.id === action.questionId);
	if (!message || !question || (!message.visibleQuestions.includes(question.id) && !observedByAgent)) throw new Error("无法核对消息发送时的问题或所属任务。");
	const prior = ledger.decisions.find(d => d.messageId === messageId && d.questionId === question.id);
	if (prior) return { ledger, decision: prior, dispatch: false };
	if (message.cardQuestionId && message.cardQuestionId !== question.id) throw new Error("答复对象与点击的问题卡不符。");
	const last = ledger.decisions.findLast(d => d.questionId === question.id && d.type !== "defer" && d.type !== "reopen");
	if (question.status === "answered" && last && last.type === action.type && last.text === action.text)
		return { ledger, decision: last, dispatch: false };
	const correction = action.type === "undo-skip" && last?.type === "skip";
	if (action.type === "undo-skip" ? !correction : !openQuestion(question)) throw new Error("这个问题或选择已经失效，请核对原操作与当前任务。");
	validAction(question, action);
	const local = action.type === "defer" || action.type === "reopen";
	const replacePending = correction && (last.status === "accepted" || last.status === "not-applied");
	const decision: QuestionDecision = { ...action, messageId, projectId: question.projectId, taskId: question.taskId,
		operationId: JSON.stringify([messageId, question.id]), status: local || replacePending ? "applied" : "accepted",
		...(correction && { previousOperationId: last.operationId }) };
	const next: WorkQuestion["status"] = action.type === "defer" ? "deferred" : action.type === "reopen" ? "asked" : replacePending ? "queued" : "answered";
	const questions = ledger.questions.map(q => q.id === question.id ? { ...q, status: next } :
		action.type === "reopen" && q.status === "asked" ? { ...q, status: "deferred" as const } : q);
	const decisions = ledger.decisions.map(d => d === last && replacePending ? { ...d, status: "superseded" as const } : d);
	return { ledger: { ...ledger, questions: advance(questions, action.nextQuestionId), decisions: [...decisions, decision] },
		decision, dispatch: decision.status === "accepted" };
}
/** Mark issued under the same transaction that grants the right to call the executor. */
export function claimQuestionDecision(ledger: QuestionLedger, operationId: string) {
	const decision = ledger.decisions.find(d => d.operationId === operationId);
	if (!decision || decision.status !== "accepted") return { ledger, claimed: false };
	return { ledger: { ...ledger, decisions: ledger.decisions.map(d => d === decision ? { ...d, status: "issued" as const } : d) }, claimed: true };
}
export function recordQuestionResult(ledger: QuestionLedger, operationId: string,
	status: "applied" | "unknown" | "not-applied", receipt: string) {
	const decision = ledger.decisions.find(d => d.operationId === operationId);
	if (!decision || !receipt.trim() || !["issued", "unknown"].includes(decision.status)) return ledger;
	// Only an observed non-write can release this question for a fresh answer.
	const latest = ledger.decisions.findLast(d => d.questionId === decision.questionId && d.type !== "defer" && d.type !== "reopen");
	const reopen = latest === decision && (status === "not-applied" || (decision.type === "undo-skip" && status === "applied"));
	return { ...ledger, questions: advance(ledger.questions.map(q => q.id === decision.questionId && q.status === "answered" && reopen ? { ...q, status: "queued" as const } : q)),
		decisions: ledger.decisions.map(d => d === decision ? { ...d, status, receipt } : d) };
}

interface ProjectName { id: string; name: string }
export interface QuestionRouteItem {
	sourceText: string;
	selector?: string;
	type: QuestionAction["type"];
	text?: string;
	questionId?: string;
	candidateIds?: string[];
	clarification?: string;
}
export interface QuestionRoute { handled: boolean; actions: QuestionAction[]; clarifications: string[]; items: QuestionRouteItem[] }
/** A restricted grammar for immediate decisions. General requests go to the Query/intent pipeline. */
function namesProject(name: string, project: ProjectName) {
	const quoted = `「${project.name}」`;
	const selector = name.replace(/^项目\s*/u, "");
	return [project.id, project.name, "@" + project.name].includes(name) || selector === project.name || selector === quoted;
}
const productionApproval = /^(.*?)(?:确认(?:现在|开始|继续)?|(?:可以|同意)(?:现在|开始|继续)?)(?:生成|制作)了?$/u;
const footageSupplied = /(?:我)?(?:已补素材|(?:已|已经|刚|刚刚)?(?:补了|补充了|上传了)(?:新)?素材|(?:新)?素材(?:已|已经)?(?:补齐|补好|上传好)了)/u;
const searchAgain = /(?:重新查片|重试(?:查片|这段)?|(?:再|重新)(?:查|找)(?:一下|一遍|一次)?(?:片|素材|这段)?)/u;
const retrySearch = new RegExp(`^(.*?)(?:${footageSupplied.source}[，, ]*)?(?:请|帮我|麻烦(?:你)?)?${searchAgain.source}$`, "u");
const footageReady = new RegExp(`^()${footageSupplied.source}$`, "u");

export function approvesPendingProduction(text: string) {
	return productionApproval.exec(text.trim().replace(/[。！!]$/u, ""))?.[1] === "";
}

function splitExplicitAnswers(text: string, projects: ProjectName[]) {
	const parts: string[] = [];
	let start = 0;
	const quotes: Record<string, string> = {"“":"”", "「":"」", "『":"』", '"':'"'};
	let close = "";
	for (let i=0; i<text.length; i++) {
		const char = text[i];
		if (close) { if (char === close) close = ""; continue; }
		if (quotes[char]) { close = quotes[char]; continue; }
		if (!"，,；;\n".includes(char)) continue;
		const following = text.slice(i+1).trimStart();
		const qualifier = following.match(/^(.*?)第\s*\d+\s*段(?:的)?(?:文案)?\s*(?:请|确认)?(?:跳过|别跳|不要跳|改成|改为|替换为|重新查片)/u)?.[1].trim();
		if (!qualifier || !projects.some(p => namesProject(qualifier,p))) continue;
		parts.push(text.slice(start,i).trim());
		start=i+1;
	}
	parts.push(text.slice(start).trim());
	return parts;
}
export function routeQuestions(ledger: QuestionLedger, messageId: string, projects: ProjectName[]): QuestionRoute {
	const source = ledger.messages.find(m => m.id === messageId);
	if (!source) return {handled:false,actions:[],clarifications:[],items:[]};
	const parts = splitExplicitAnswers(source.text,projects);
	if (parts.length === 1) return routeQuestionPart(ledger,messageId,projects,source.text);
	if (parts.some(part => /^(?:如果|要是|只要|只有|除非|等到|等|当|先|然后|再)/u.test(part))) return {handled:false,actions:[],clarifications:[],items:[]};
	const routes = parts.map(part => routeQuestionPart(ledger,messageId,projects,part));
	if (routes.some(r => !r.handled)) return {handled:false,actions:[],clarifications:[],items:[]};
	const clarifications = routes.flatMap(r => r.clarifications);
	const actions = routes.flatMap(r => r.actions);
	const items = routes.flatMap(r => r.items);
	const resolved:QuestionAction[]=[];
	for (const id of new Set(actions.map(action=>action.questionId))) {
		const related=items.filter(item=>item.questionId===id);
		if (related.some(action=>action.type!==related[0].type || action.text!==related[0].text)) {
			const clarification = "同一项待办收到了不同决定，请明确这个段最终要怎样处理。";
			clarifications.push(clarification);
			for (const item of items) if (item.questionId === id) item.clarification = clarification;
		} else resolved.push(actions.find(action=>action.questionId===id)!);
	}
	return {handled:true,actions:resolved,clarifications,items};
}
function routeQuestionPart(ledger: QuestionLedger, messageId: string, projects: ProjectName[], original:string): QuestionRoute {
	const result: QuestionRoute = { handled: false, actions: [], clarifications: [], items: [] };
	const source = ledger.messages.find(m => m.id === messageId);
	if (!source) return result;
	const recorded = ledger.decisions.filter(d => d.messageId === messageId);
	const available = ledger.questions.filter(q => source.visibleQuestions.includes(q.id));
	const focus = source.cardQuestionId ?? source.shownQuestionId;
	const text = original.trim().replace(/[。！!]$/u, "");
	const skip = text.match(/^(.*?)(?:都|均)?(?:请|确认|同意)?跳过(?:当前|这个|这一|该|本|这)?(?:段(?:画面和字幕)?)?$/u);
	const undo = text.match(/^(.*?)(?:先)?(?:别|不要|取消)跳过?了?$/u);
	const revise = original.trim().match(/^(.*?)(?:的)?(?:(?:文案|口播稿?)?(?:替换|改|换)(?:成|为)[：:]?|(?:替换稿|(?:新|替换)(?:文案|口播稿?))(?:如下)?[：:])\s*([\s\S]+)$/u);
	const defer = text.match(/^(.*?)(?:先放着|先放一放|暂缓|先搁置)(?:[，, ]*(?:先)?问\s*(.+))?$/u);
	const reopen = text.match(/^(?:重新处理|继续处理|回到|先问)\s*(.+)$/u);
	const requestedFootage = focus && available.some(q => q.id === focus && openQuestion(q) && q.kind === "gap" &&
		q.gap && /补片|补素材|(?:补充|上传)[^。！？\n]{0,12}(?:素材|原片)/u.test(q.prompt));
	const retry = retrySearch.exec(text) ?? (requestedFootage ? footageReady.exec(text) : null);
	const approve = productionApproval.exec(text) ?? (available.some(q => q.id === focus && q.kind === "approval") ? /^()(?:确认|同意)$/u.exec(text) : null);
	const duration = text.match(/^(.*?)(?:取消时长限制|不(?:用|必)(?:卡|限制)(?:这个|本次)?时长)了?(?:[，, ]*(?:并|再|然后)?继续(?:制作|剪辑?)?)?$/u);
	const special = available.find(q => q.id === focus && q.gap?.impact && explicitlyRelaxesGap(text, q.gap.impact));
	const displayedImpact = available.find(q => q.id === focus)?.gap?.impact;
	if (!special && displayedImpact && /(?:[，,、;；]|并且?|然后|同时)(?:请|确认|同意)?跳过(?:当前|这个|该|本|这)段/u.test(text)) {
		const clarification = "请逐项核对配音、字幕和时长，直接说明可以接受哪些跳过影响，或告诉我继续等素材还是替换这一段的文案。";
		return { handled:true, actions:[], clarifications:[clarification], items:[{sourceText:original, questionId:focus, type:"skip", clarification}] };
	}
	const command = special ? "skip" : undo ? "undo-skip" : skip ? "skip" : defer ? "defer" : reopen ? "reopen" :
		revise ? "revise" : retry ? "retry" : approve ? "approve" : duration ? "relax-duration" : undefined;
	if (!command) return result;
	// Replaying a recorded sub-decision resolves to its original task even after that question has left the queue.
	const eligible = available.filter(q => openQuestion(q) || q.id === source.cardQuestionId || q.id === source.shownQuestionId ||
		recorded.some(d => d.questionId === q.id) || command === "undo-skip" && ledger.decisions.some(d => d.questionId === q.id && d.type === "skip"));
	function resolve(raw: string, candidates: WorkQuestion[]) {
		let selector = raw.trim().replace(/^(?:请|帮我|把|将|给)\s*/u, "").replace(/的$/u, "").trim();
		const numbered = selector.match(/第\s*(\d+)\s*段$/u);
		if (numbered) selector = selector.slice(0, numbered.index).replace(/的$/u, "").trim();
		if (/^(?:刚才(?:这|那)?|当前|这个|那个|这|那|该|本)(?:的)?(?:一)?段$/u.test(selector)) selector = "";
		if (!selector && !numbered && command !== "undo-skip") {
			if (focus) return candidates.filter(q => q.id === focus);
			return candidates;
		}
		const matches = projects.filter(p => namesProject(selector,p));
		return candidates.filter(q => (!selector || matches.some(p => p.id === q.projectId) || selector === q.taskId) &&
			(!numbered || Number(numbered[1]) === q.segmentNumber));
	}
	const raw = special ? "" : (undo ?? skip ?? defer ?? reopen ?? revise ?? retry ?? approve ?? duration)![1].trim();
	const selectors = raw.split(/\s*(?:和|与|、|以及)\s*/u);
	const allowed = eligible.filter(q => command === "defer" || command === "reopen" ||
		(command === "approve" ? q.kind === "approval" : command === "relax-duration" ? q.kind === "duration" : q.kind === "gap") &&
		(command !== "undo-skip" || ledger.decisions.some(d => d.questionId === q.id && d.type === "skip")));
	if (allowed.length === 0) return result;
	for (const selector of selectors) {
		const matches = resolve(selector, allowed);
		const item: QuestionRouteItem = {sourceText:original, selector, type:command,
			...(command === "revise" && {text:revise![2].trim()})};
		function clarify(clarification: string) {
			result.items.push({...item, clarification});
			result.clarifications.push(clarification);
		}
		if (matches.length !== 1) {
			// A general editing request with unrelated words still belongs to intent recognition.
			if (!matches.length && selectors.length === 1 && selector && !/项目|第\s*\d+\s*段/u.test(selector) && command === "revise") return result;
			item.candidateIds = matches.map(q => q.id);
			clarify(`请明确${selector ? `「${selector}」对应的` : "要处理的"}项目和待答事项。`);
			continue;
		}
		const question = matches[0];
		item.questionId = question.id;
		if (result.actions.some(a => a.questionId === question.id)) continue;
		if (command === "skip" && question.gap?.impact && !special) {
			clarify(selectors.length > 1 ? question.prompt : "这段有关联配音、字幕或时长要求，需先处理其影响。");
			continue;
		}
		let nextQuestionId: string | undefined;
		if (defer?.[2]) {
			const next = resolve(defer[2], eligible.filter(q => q.id !== question.id && openQuestion(q)));
			if (next.length !== 1) { clarify(`请明确接下来要问的项目「${defer[2]}」及待办。`); continue; }
			nextQuestionId = next[0].id;
		}
		result.items.push(item);
		result.actions.push({ questionId: question.id, type: command, ...(command === "revise" && { text: revise![2].trim() }),
			...(special && { acceptImpact: true }), ...(nextQuestionId && { nextQuestionId }) });
	}
	result.handled = result.actions.length > 0 || result.clarifications.length > 0;
	return result;
}
