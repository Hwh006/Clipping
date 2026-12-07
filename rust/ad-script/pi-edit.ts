import { asksForExplanation, requestText } from "./chat";
import { semanticEditRequest, type SemanticEditRequest, type SemanticLocation } from "./semantic-edit-request";

type EditRequest = Exclude<SemanticEditRequest, { kind: "sources" }>;

export type PiEditVersion = {
	projectId: string;
	taskId: string;
	sceneId: string;
	version: number;
	revision: string;
};

export type PiSemanticEditPlan = {
	originalMessage: string;
	productionId?: string;
	scope: PiEditVersion;
	request: EditRequest;
	reviewOnly: boolean;
	visual?: string;
};

export function piEditMode(message: string): "review" | "confirmation" | undefined {
	if (semanticEditRequest(message)?.kind === "undo") return "confirmation";
	const plain = requestText(message.replace(/『[^』]*』|'[^'\n]*'/gu, "…"));
	if (!plain || asksForExplanation(message) ||
		/(?:假如|如果|假设|示例|举例|引用文案|仅讨论|只讨论)|(?:不要|先别|别|无需|不用|暂不|不需要|不想)(?!写入)[^，,。；;]{0,24}(?:换|替换|改|补|恢复|回到|还原|删除)/u.test(plain)) return;
	if (!/(?:换|替|改|补|恢复|还原|回到|退回|删|去掉|调整|剪短|撤销|撤回|撤消)/u.test(plain)) return;
	const review = /只看|仅看|先看|只给方案|先给.{0,8}方案|预览|只做方案|不要写入/u.test(plain);
	if (review) return "review";
	if (/[？?]|^(?:请问|怎么|怎样|如何|能否|能不能|可不可以|为什么)/u.test(plain)) return;
	return "confirmation";
}

function integer(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function finite(value: unknown, min: number): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= min;
}

function record(value: unknown, keys: string[]): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) return;
	return value as Record<string, unknown>;
}

function location(value: unknown): SemanticLocation | undefined {
	const fields = record(value, ["query", "atSec", "segmentNumber"]);
	if (!fields || !Object.keys(fields).length) return;
	const { query, atSec, segmentNumber } = fields;
	if (query !== undefined && (typeof query !== "string" || !query.trim() || query.length > 250)) return;
	if (atSec !== undefined && !finite(atSec, 0)) return;
	if (segmentNumber !== undefined && !integer(segmentNumber)) return;
	return { query: typeof query === "string" ? query.trim() : undefined, atSec, segmentNumber };
}

export function samePiEditVersion(a: PiEditVersion, b: PiEditVersion): boolean {
	return a.projectId === b.projectId && a.taskId === b.taskId && a.sceneId === b.sceneId &&
		a.version === b.version && a.revision === b.revision;
}

/** Ground the write in the user's own action, literal text and target. Unclear scope stays a proposal. */
export function directSemanticEdit(message: string, request: EditRequest): boolean {
	if (piEditMode(message) !== "confirmation") return false;
	const plain = requestText(message);
	const parsed = semanticEditRequest(message);
	if (request.kind === "copy") return /改|删|替换|换成|去掉/u.test(plain) &&
		typeof request.original === "string" && Boolean(request.original.trim()) && typeof request.replacement === "string" &&
		message.includes(request.original) && (request.replacement ? message.includes(request.replacement) : /删|去掉/u.test(plain));
	if (request.kind === "undo") return parsed?.kind === "undo" && parsed.ordinal === request.ordinal && parsed.filter === request.filter;
	if (request.kind === "restore") return parsed?.kind === "restore" && parsed.sourceVersion === request.sourceVersion;
	if (request.kind !== "replace" && request.kind !== "fill" && request.kind !== "reference") return false;
	if (!/换|替|补|缩短|缩到/u.test(plain)) return false;
	const grounded = (target: SemanticLocation) => {
		if (!location(target)) return false;
		const { query, atSec, segmentNumber } = target;
		if (query && !plain.includes(query)) return false;
		const parsedTarget = parsed && parsed.kind !== "subtitle" && "target" in parsed ? parsed.target : undefined;
		if (atSec !== undefined && !(parsedTarget?.atSec === atSec ||
			[...plain.matchAll(/(\d+(?:\.\d+)?)\s*(?:秒|s)/giu)].some((m) => Number(m[1]) === atSec))) return false;
		if (segmentNumber !== undefined && !(parsedTarget?.segmentNumber === segmentNumber ||
			plain.includes(`第${segmentNumber}段`) || plain.includes(`第 ${segmentNumber} 段`))) return false;
		return Boolean(query || atSec !== undefined || segmentNumber !== undefined);
	};
	return grounded(request.target) && (request.kind !== "reference" ||
		(parsed?.kind === "reference" && parsed.sourceVersion === request.sourceVersion && grounded(request.source)));
}

/** The candidate may describe an edit only against receipts read by the current tool round. */
export function bindPiSemanticEdit({ message, candidate, baseline, history }: {
	message: string;
	candidate: unknown;
	baseline: PiEditVersion;
	history: ReadonlyMap<number, PiEditVersion>;
}): PiSemanticEditPlan | undefined {
	const mode = piEditMode(message);
	const fields = record(candidate, ["sceneId", "version", "revision", "taskId", "edit"]);
	if (!mode || !fields || fields.taskId !== baseline.taskId || fields.sceneId !== baseline.sceneId ||
		fields.version !== baseline.version || fields.revision !== baseline.revision) return;
	const edit = record(fields.edit, ["kind", "target", "source", "sourceVersion", "original", "replacement", "requestedSeconds", "visual"]);
	if (!edit) return;
	const { kind, sourceVersion, original, replacement, requestedSeconds, visual } = edit;
	const target = location(edit.target);
	const instruction = requestText(message);
	let request: EditRequest;
	if (kind === "copy") {
		if (!/(?:文案|原文|字幕|字|句|[.…]{2})/u.test(instruction) ||
			typeof original !== "string" || !original.trim() || original.length > 500 ||
			typeof replacement !== "string" || replacement.length > 500 ||
			(!replacement ? !/(?:删|去掉)/u.test(instruction) : !message.includes(replacement))) return;
		request = { kind, original, replacement, preview: true };
	} else if (kind === "restore" || kind === "reference") {
		if (!integer(sourceVersion) || sourceVersion >= baseline.version) return;
		const stored = history.get(sourceVersion);
		if (!stored || stored.projectId !== baseline.projectId || stored.taskId !== baseline.taskId || stored.version !== sourceVersion) return;
		const stated = [...instruction.matchAll(/[VvＶｖ]\s*(\d+)/gu)].map((part) => Number(part[1]));
		if (!stated.includes(sourceVersion) && !(sourceVersion === baseline.version - 1 && /上一(?:个)?版/u.test(instruction))) return;
		if (kind === "restore") {
			if (!/(?:恢复|回到|还原|退回|整版|整条)/u.test(instruction)) return;
			request = { kind, sourceVersion, preview: true };
		}
		else {
			const source = location(edit.source);
			if (!target || !source) return;
			request = { kind, target, source, sourceVersion, preview: true };
		}
	} else if (kind === "replace" || kind === "fill") {
		if (!target || (kind === "fill" && !/补/u.test(instruction))) return;
		if (requestedSeconds !== undefined) {
			const durations = [...instruction.matchAll(/(?:缩(?:短)?到|缩为|长度为?|时长为?|控制在|换成)\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/giu)];
			if (!finite(requestedSeconds, Number.EPSILON) || !durations.some((part) => Number(part[1]) === requestedSeconds)) return;
		}
		if (visual !== undefined && (typeof visual !== "string" || !visual.trim() || visual.length > 200 || !message.includes(visual))) return;
		request = { kind, target, requestedSeconds, preview: true };
	} else return;
	return {
		originalMessage: message,
		scope: { ...baseline },
		request: { ...request, preview: !directSemanticEdit(message, request) },
		reviewOnly: mode === "review",
		...(typeof visual === "string" && (kind === "replace" || kind === "fill") && { visual: visual.trim() }),
	};
}
