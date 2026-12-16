import { rollingCall } from "./rolling-core";

export type SourceRef = { assetId: string; publishedRunId: string };
export type FrameRef = SourceRef & { frameAtSec: number; frameRef: string };

export type ContextBinding = {
	projectId: string;
	taskId: string;
	runId: string;
	generation: number | string;
	role: "main" | "editor";
	planId: string;
	revision: number | string;
	authorization: string;
};

export type WorkContext = ContextBinding & {
	sharedRefs?: string[];
	onModelDispatch(): void;
	onToolDispatch(name: string, args: unknown): void;
	remainingBudget(): unknown;
	onWarning?(detail: string): void;
	onDocument?(docId: string): void;
	validateFrame?(frame: FrameRef): boolean;
	validateSource?(source: SourceRef): boolean;
	onImages?(ids: number[], frames: FrameRef[]): void;
	historyTokenLimit?: number;
};

export type EvidenceFrame = FrameRef & { id: number; requestedAtSec: number };
export type Query = {
	docId?: string; offset?: number; limit?: number; fields?: string[];
	keyword?: string; planId?: string; targetId?: string; tool?: string;
	assetId?: string; sourceIn?: number; sourceOut?: number; candidateId?: string;
};

export type EvidenceIndex = {
	docId: string; tool: string; planId: string; revision: string | number;
	role: string; targetId?: string; summary: string; status: string;
	sources: (SourceRef & { sourceIn?: number; sourceOut?: number; frameAtSec?: number; rangeId?: string })[];
};

export type Selection = {
	callIds: string[]; docIds: string[]; facts: string[]; decision: string;
	chars: number; tokens: number; saved: boolean; paired: boolean;
};

export type Summary = {
	coveredEventIds: string[]; sources: string[]; observations: string[]; decision: string;
};

export function selectHistory(input: {
	groups: Selection[]; retained: string[]; window: number; required: number; historyLimit: number; boundary: boolean;
}) {
	return rollingCall<{ summaries: Summary[]; estimated: number; shortfall: number }>("context", { op: "assemble", ...input });
}

export function searchEvidence(index: EvidenceIndex[], query: Query) {
	return rollingCall<{ results: EvidenceIndex[]; nextOffset?: number }>("context", { op: "search", index, query });
}

export function readEvidence(value: unknown, query: Query) {
	return rollingCall<{ frames?: EvidenceFrame[]; newImageIds?: number[]; nextOffset?: number }>("context", { op: "read", value, query });
}

type Candidate = SourceRef & {
	sourceName: string; ranges: { sourceIn: number; sourceOut: number; rangeId: string }[];
};
type Observation = {
	candidates?: Candidate[]; frames?: EvidenceFrame[]; detail?: string; matchCount?: number; sourceDocId?: string;
};

export function evidenceIndex(docId: string, tool: string, binding: ContextBinding,
	args: Record<string, unknown>, status: string, value: unknown): EvidenceIndex {
	const { planId, revision, role } = binding;
	const { candidates, frames, detail, matchCount } = (value ?? {}) as Observation;
	const sources: EvidenceIndex["sources"] = (candidates ?? []).flatMap(({ assetId, publishedRunId, ranges }) =>
		ranges.length ? ranges.map(({ sourceIn, sourceOut, rangeId }) => ({ assetId, publishedRunId, sourceIn, sourceOut, rangeId })) :
			[{ assetId, publishedRunId }] as EvidenceIndex["sources"]);
	for (const { assetId, publishedRunId, frameAtSec } of frames ?? []) sources.push({ assetId, publishedRunId, frameAtSec });
	const summary = [
		args.terms && "检索 " + JSON.stringify(args.terms),
		candidates && "返回 " + (matchCount ?? candidates.length) + " 条候选",
		frames?.map(f => `${f.assetId} @ ${f.frameAtSec}s #${f.id}`).join("、"),
		args.docId && "回查 " + args.docId,
		detail ?? (typeof value === "string" ? value : undefined),
	].filter(Boolean).join("，") || tool + " " + status;
	return { docId, tool, planId, revision, role, status, sources, summary,
		...(typeof args.targetId === "string" && { targetId: args.targetId }) };
}

export function decisionNotes(args: Record<string, unknown>) {
	return ["observation", "gap", "reason", "nextCheck", "detail"].flatMap(key =>
		typeof args[key] === "string" && args[key].trim() ? [key + "=" + args[key]] : []).join("；");
}
