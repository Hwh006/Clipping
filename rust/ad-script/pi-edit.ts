import { asksForExplanation, requestText } from "./chat";
import { semanticEditRequest, type SemanticEditRequest, type SemanticLocation, versionRestoreConflict } from "./semantic-edit-request";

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
	const plain = requestText(message.replace(/『[^』]*』|'[^'\n]*'/gu, "…"))
		.replace(/^(?:能(?:不能)?|可(?:不可以|以))帮我(.+?)(?:吗|呢)?[？?]?$/u, "$1");
	if (!plain || asksForExplanation(message) ||
		/(?:假如|如果|假设|示例|举例|引用文案|仅讨论|只讨论)|(?:不要|先别|别|无需|不用|暂不|不需要|不想)(?!写入)[^，,。；;]{0,24}(?:换|替换|改|补|恢复|回到|还原|删除)/u.test(plain)) return;
	if (!/(?:换|替|改|补|恢复|还原|回到|退回|回退|删|去掉|移除|调整|剪短|缩短|润色|更新|撤销|撤回|撤消)/u.test(plain)) return;
	const review = /只看|仅看|先看|只给方案|先给.{0,8}方案|预览|只做方案|不要写入|(?:等|待)我(?:先)?确认/u.test(plain);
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

function record(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return;
	return value as Record<string, unknown>;
}

function location(value: unknown): SemanticLocation | undefined {
	const fields = record(value);
	if (!fields) return;
	const { query, atSec, segmentNumber } = fields;
	if (query === undefined && atSec === undefined && segmentNumber === undefined) return;
	if (query !== undefined && (typeof query !== "string" || !query.trim() || query.length > 250)) return;
	if (atSec !== undefined && !finite(atSec, 0)) return;
	if (segmentNumber !== undefined && !integer(segmentNumber)) return;
	return { query: typeof query === "string" ? query.trim() : undefined, atSec, segmentNumber };
}

export function samePiEditVersion(a: PiEditVersion, b: PiEditVersion): boolean {
	return a.projectId === b.projectId && a.taskId === b.taskId && a.sceneId === b.sceneId &&
		a.version === b.version && a.revision === b.revision;
}

/** Use the Agent's resolved target, checking explicit constraints recognized from the request. */
export function directSemanticEdit(message: string, request: EditRequest): boolean {
	if (piEditMode(message) !== "confirmation") return false;
	const parsed = semanticEditRequest(message);
	if (parsed && (parsed.kind === "sources" || parsed.kind !== request.kind || parsed.preview)) return false;
	if (request.kind === "copy") return typeof request.original === "string" && Boolean(request.original.trim()) &&
		typeof request.replacement === "string" && (parsed?.kind !== "copy" ||
			parsed.original === request.original && parsed.replacement === request.replacement);
	if (request.kind === "undo") return parsed?.kind === "undo" && parsed.ordinal === request.ordinal && parsed.filter === request.filter;
	if (request.kind === "restore") return integer(request.sourceVersion) &&
		!versionRestoreConflict(message, request.sourceVersion, request.sourceVersion + 1);
	if (request.kind !== "replace" && request.kind !== "fill" && request.kind !== "reference") return false;
	const matches = (resolved: SemanticLocation, stated?: SemanticLocation) => Boolean(location(resolved)) &&
		(stated?.atSec === undefined || stated.atSec === resolved.atSec) &&
		(stated?.segmentNumber === undefined || stated.segmentNumber === resolved.segmentNumber);
	const statedTarget = parsed && (parsed.kind === "replace" || parsed.kind === "fill" || parsed.kind === "reference") ? parsed.target : undefined;
	if (!matches(request.target, statedTarget)) return false;
	if (request.kind === "reference") return integer(request.sourceVersion) && matches(request.source,
		parsed?.kind === "reference" ? parsed.source : undefined) &&
		(parsed?.kind !== "reference" || parsed.sourceVersion === request.sourceVersion);
	return parsed?.kind !== "replace" || parsed.requestedSeconds === undefined || parsed.requestedSeconds === request.requestedSeconds;
}

/** The candidate may describe an edit only against receipts read by the current tool round. */
export function bindPiSemanticEdit({ message, candidate, baseline, history }: {
	message: string;
	candidate: unknown;
	baseline: PiEditVersion;
	history: ReadonlyMap<number, PiEditVersion>;
}): PiSemanticEditPlan | undefined {
	const mode = piEditMode(message);
	const fields = record(candidate);
	if (!mode || !fields || (fields.taskId !== undefined && fields.taskId !== baseline.taskId) ||
		(fields.sceneId !== undefined && fields.sceneId !== baseline.sceneId) ||
		(fields.version !== undefined && fields.version !== baseline.version) ||
		(fields.revision !== undefined && fields.revision !== baseline.revision)) return;
	const edit = record(fields.edit);
	if (!edit) return;
	const { kind, sourceVersion, original, replacement, requestedSeconds, visual } = edit;
	const target = location(edit.target);
	const instruction = requestText(message);
	let request: EditRequest;
	if (kind === "copy") {
		if (typeof original !== "string" || !original.trim() || original.length > 500 ||
			typeof replacement !== "string" || replacement.length > 500) return;
		request = { kind, original, replacement, preview: true };
	} else if (kind === "restore" || kind === "reference") {
		if (!integer(sourceVersion) || sourceVersion >= baseline.version) return;
		const stored = history.get(sourceVersion);
		if (!stored || stored.projectId !== baseline.projectId || stored.taskId !== baseline.taskId || stored.version !== sourceVersion) return;
		const stated = [...instruction.matchAll(/[VvＶｖ]\s*(\d+)/gu)].map((part) => Number(part[1]));
		if ((stated.length === 1 && !stated.includes(sourceVersion)) ||
			(!stated.length && /上一(?:个)?版/u.test(instruction) && sourceVersion !== baseline.version - 1)) return;
		if (kind === "restore") {
			if (versionRestoreConflict(message, sourceVersion, baseline.version, { mode: mode === "review" ? "preview" : "apply" })) return;
			request = { kind, sourceVersion, preview: true };
		}
		else {
			const source = location(edit.source);
			if (!target || !source) return;
			request = { kind, target, source, sourceVersion, preview: true };
		}
	} else if (kind === "replace" || kind === "fill") {
		if (!target || (requestedSeconds !== undefined && !finite(requestedSeconds, Number.EPSILON))) return;
		if (visual !== undefined && (typeof visual !== "string" || !visual.trim() || visual.length > 200)) return;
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
