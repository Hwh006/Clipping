import { isProjectObjectRef } from "./project-facts";
import { matchesProjectCandidate, type ProjectObjectRef } from "./project-turn";
import { segmentLocation } from "./semantic-edit-request";

export interface TargetObservation {
	name: string;
	status: string;
	callId: string;
	value: unknown;
	args?: Record<string, unknown>;
}

export function unresolvedProjectTarget(name: string, args: Record<string, unknown>, message: string, receipts: TargetObservation[], previous: readonly ProjectObjectRef[] = []) {
	if (name !== "project_edit" && name !== "project_search_assets") return;
	const target = args.targetRef ?? args.ref;
	if (!isProjectObjectRef(target) || !target.segmentId || args.action === "confirm" || args.action === "undo") return;
	const explicit = segmentLocation(message);

	// A broad enumeration, a detail read, or an inferred copy of a candidate's text cannot settle an earlier ambiguity.
	for (const receipt of [...receipts].reverse()) {
		if (receipt.status !== "completed" || !receipt.value || typeof receipt.value !== "object") continue;
		const value = receipt.value as Record<string, unknown>;
		if (receipt.name === "project_compare" && args.action === "reference" && Array.isArray(value.changes) &&
			value.changes.some(c => matchesProjectCandidate(target, [c?.leftRef, c?.rightRef].filter(isProjectObjectRef)))) return;
		if (receipt.name !== "project_locate") continue;
		if (value.kind === "segments" && Array.isArray(value.rows) && value.rows.some(row =>
			isProjectObjectRef(row?.ref) && matchesProjectCandidate(target,[row.ref]) && (
				(explicit.segmentNumber !== undefined && row.ordinal === explicit.segmentNumber) ||
				(explicit.atSec !== undefined && explicit.atSec >= row.timeline?.startSec && explicit.atSec < row.timeline?.endSec)
			))) return;
		const resolution = value.resolution;
		if (!resolution || typeof resolution !== "object") continue;
		const {status, candidates, query} = resolution as Record<string, unknown>;
		if (!Array.isArray(candidates)) continue;
		const refs = candidates.filter(isProjectObjectRef);
		if (!matchesProjectCandidate(target, refs)) continue;
		if (status === "unique" && typeof query === "string" && query.trim() && message.includes(query)) return;
		if (status === "ambiguous" && refs.length > 1) return refs;
	}
	const priorSegments = previous.filter(ref => "version" in ref && ref.version === target.version &&
		ref.revision === target.revision && ref.projectId === target.projectId && ref.taskId === target.taskId && ref.segmentId);
	if (priorSegments.length === 1 && matchesProjectCandidate(target, priorSegments)) return;
	// An element or a guessed segment reference identifies a database row but does not bind it to the user's request.
	return [];
}
