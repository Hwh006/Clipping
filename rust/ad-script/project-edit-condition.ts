import { isProjectObjectRef, type ProjectObjectRef } from "./project-facts";
import { hasProjectCondition } from "./project-turn";
import { segmentLocation } from "./semantic-edit-request";
import type { TargetObservation } from "./project-target-guard";

type Evidence = { name: string; callId: string; excerpt: string };
type AssetRevision = { publishRevision: string; productFactsKey?: string };

export type EditCondition = {
	outcome: "met" | "not_met" | "unknown";
	quote: string;
	reason: string;
	evidence: Evidence[];
} & ({ outcome: "unknown" } | {
	outcome: "met" | "not_met";
	target: ProjectObjectRef;
	elementId?: string;
	workingRevision: string;
	versions: ProjectObjectRef[];
	assetRevisions: AssetRevision[];
	ordinal?: number;
	atSec?: number;
});

export type CheckedEditCondition = Extract<EditCondition, { target: ProjectObjectRef }>;

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function sameEditVersion(a: ProjectObjectRef, b: ProjectObjectRef) {
	return a.projectId === b.projectId && a.taskId === b.taskId && a.version === b.version &&
		a.sceneId === b.sceneId && a.revision === b.revision;
}

function sameTarget(a: unknown, target: ProjectObjectRef) {
	return isProjectObjectRef(a) && sameEditVersion(a, target) && a.segmentId === target.segmentId;
}

export function matchesConditionalEdit(condition: CheckedEditCondition, target: ProjectObjectRef, elementId: unknown) {
	return sameTarget(target, condition.target) && (condition.elementId === undefined || condition.elementId === elementId);
}

export function matchesConditionWorkingTrack(condition: CheckedEditCondition, track: { projectId?: string; sceneId: string; revision: string }) {
	return condition.target.projectId === track.projectId && condition.target.sceneId === track.sceneId && condition.workingRevision === track.revision;
}

function knownPosition(step: string, message: string, pattern: RegExp, key: "segmentNumber" | "atSec") {
	const positions = (text: string) => [...new Set([...text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"/gu, " ").matchAll(pattern)]
		.map(([phrase]) => segmentLocation(phrase)[key]).filter(n => n !== undefined))];
	const local = positions(step);
	const candidates = local.length ? local : positions(message);
	return candidates.length === 1 ? candidates[0] : undefined;
}

const savedFields = new Set(["text", "targets", "pictures", "subtitles", "searches", "frames", "decisions", "rules", "history"]);

export function hasEditCondition(text: string) {
	const instruction = text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"\n]*"|'[^'\n]*'/gu, " ");
	return hasProjectCondition(text) || /只要|前提是|[！？!?；;]若|(?:找到|查到|核实|确认|不符合|不满足|不匹配)[^。！？；;\n]{0,36}(?:就|才|则)/u.test(instruction);
}

/** Bind the model's decision to facts returned by tools in this turn. */
export function bindEditCondition({ decision, evidenceIds, receipts, projectId, taskId, step, message, assetRevision }: {
	decision: unknown; evidenceIds: unknown; receipts: readonly TargetObservation[];
	projectId: string; taskId?: string; step: string; message: string;
	assetRevision?: (value: unknown) => AssetRevision | undefined;
}): EditCondition | undefined {
	const { outcome, quote, reason, targetRef, elementId } = record(decision);
	if ((outcome !== "met" && outcome !== "not_met" && outcome !== "unknown") ||
		typeof quote !== "string" || !quote.trim() || !step.includes(quote) || hasEditCondition(step) && !hasEditCondition(quote) ||
		typeof reason !== "string" || !reason.trim() || reason.length > 2000) return;
	if (outcome === "unknown") return { outcome, quote, reason, evidence: [] };
	if (!Array.isArray(evidenceIds) || !evidenceIds.length || evidenceIds.length > 6 || new Set(evidenceIds).size !== evidenceIds.length ||
		!isProjectObjectRef(targetRef) || targetRef.projectId !== projectId || taskId && targetRef.taskId !== taskId ||
		elementId !== undefined && (typeof elementId !== "string" || !elementId.trim() || !targetRef.segmentId)) return;
	const ordinal = knownPosition(step, message, /第\s*[\d一二三四五六七八九十]+\s*(?:个)?段/gu, "segmentNumber");
	const atSec = knownPosition(step, message, /(?:成片|时间点|第)\s*\d+(?:\.\d+)?\s*秒|\d+(?:\.\d+)?\s*秒(?:钟)?(?:处|位置|那个镜头)/gu, "atSec");
	if ((ordinal !== undefined || atSec !== undefined) && !targetRef.segmentId) return;
	const versions = [targetRef];
	const assetRevisions: AssetRevision[] = [];
	const evidence: Evidence[] = [];
	let liveRevision: string | undefined;
	let savedTrackEvidence = false;
	let elementObserved = false;
	for (const callId of evidenceIds) {
		const receipt = receipts.find(item => item.callId === callId && (item.status === "completed" ||
			item.name === "project_search_assets" && item.status === "no-match"));
		if (!receipt) return;
		const value = record(receipt.value);
		const rows = Array.isArray(value.rows) ? value.rows.map(record) : [];
		let excerpt: unknown = value;
		if (receipt.name === "project_locate" && value.kind === "working_track" && value.basis === "live-editor") {
			if (!targetRef.segmentId || value.projectId !== targetRef.projectId || value.taskId !== targetRef.taskId ||
				value.sceneId !== targetRef.sceneId || typeof value.revision !== "string" || !value.revision ||
				liveRevision !== undefined && value.revision !== liveRevision) return;
			const facts = rows.filter(row => sameTarget(row.ref, targetRef) && row.segmentId === targetRef.segmentId &&
				(ordinal === undefined || row.ordinal === ordinal) &&
				(row.type === "gap" || row.type === "picture" && typeof row.sourceName === "string" && typeof row.elementId === "string" &&
					typeof row.sourceIn === "number" && typeof row.sourceOut === "number" && row.sourceOut > row.sourceIn ||
					row.type === "subtitle" && typeof row.text === "string" && typeof row.elementId === "string"));
			if (!facts.length || facts.length !== rows.length || value.nextOffset !== undefined ||
				atSec !== undefined && !facts.some(row => typeof row.start === "number" && typeof row.duration === "number" &&
					atSec >= row.start && atSec < row.start + row.duration && (elementId === undefined || row.elementId === elementId))) return;
			elementObserved ||= elementId !== undefined && facts.some(row => row.elementId === elementId);
			liveRevision = value.revision;
			excerpt = { ...value, rows: facts };
		} else if (receipt.name === "project_read" && value.basis === "saved-version" && sameTarget(value.ref, targetRef) &&
			typeof value.field === "string" && savedFields.has(value.field) && rows.some(row => Object.keys(row).length) && !value.missing) {
			savedTrackEvidence ||= value.field !== "text" && value.field !== "targets";
			elementObserved ||= elementId !== undefined && rows.some(row => row.elementId === elementId);
		} else if (receipt.name === "project_compare" && !elementId && value.complete === true && value.readOnly !== true) {
			const { left, right } = value;
			const compared = record(value.coverage).comparedSegmentIds;
			if (!isProjectObjectRef(left) || !isProjectObjectRef(right) || left.segmentId || right.segmentId ||
				left.projectId !== projectId || right.projectId !== projectId || left.taskId !== targetRef.taskId || right.taskId !== targetRef.taskId ||
				sameEditVersion(left, right) || ![left, right].some(ref => sameEditVersion(ref, targetRef)) ||
				!Array.isArray(compared) || !compared.length || targetRef.segmentId && !compared.includes(targetRef.segmentId)) return;
			const fact = record(value.changeCondition);
			if (typeof fact.matched === "boolean" && typeof fact.quote === "string" && step.includes(fact.quote) &&
				fact.matched !== (outcome === "met")) return;
			versions.push(left, right);
			savedTrackEvidence = true;
		} else if (receipt.name === "project_search_assets" && sameTarget(value.ref, targetRef) && (
			value.complete === true && Array.isArray(value.pictures) && value.elementId === elementId &&
			(receipt.status === "completed" ? value.outcome === "found" && value.pictures.length > 0 :
				value.outcome === "missing" && !value.pictures.length))) {
			const revision = assetRevision?.(receipt.value);
			if (!revision) return;
			assetRevisions.push(revision);
			elementObserved ||= elementId !== undefined;
		} else return;
		evidence.push({ name: receipt.name, callId: receipt.callId, excerpt: JSON.stringify(excerpt).slice(0, 1600) });
	}
	if (elementId !== undefined && !elementObserved || savedTrackEvidence && liveRevision && liveRevision !== targetRef.revision) return;
	return { outcome, quote, reason, evidence, target: targetRef, elementId, workingRevision: liveRevision ?? targetRef.revision,
		versions: versions.filter((ref, i) => versions.findIndex(other => sameEditVersion(ref, other)) === i), assetRevisions, ordinal, atSec };
}
