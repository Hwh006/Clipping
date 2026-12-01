import { isProjectObjectRef } from "../../../../../../rust/ad-script/project-facts";
import { matchesProjectCandidate } from "../../../../../../rust/ad-script/project-turn";
import type { ProjectObservation } from "./project-agent";

export function unresolvedProjectTarget(name: string, args: Record<string, unknown>, message: string, receipts: ProjectObservation[]) {
	if (name !== "project_edit" && name !== "project_search_assets") return;
	const target = args.targetRef ?? args.ref;
	if (!isProjectObjectRef(target) || !target.segmentId) return;

	// A broad enumeration, a detail read, or an inferred copy of a candidate's text cannot settle an earlier ambiguity.
	for (const receipt of [...receipts].reverse()) {
		if (receipt.name !== "project_locate" || receipt.status !== "completed" || !receipt.value || typeof receipt.value !== "object") continue;
		const resolution = (receipt.value as Record<string, unknown>).resolution;
		if (!resolution || typeof resolution !== "object") continue;
		const {status, candidates, query} = resolution as Record<string, unknown>;
		if (!Array.isArray(candidates)) continue;
		const refs = candidates.filter(isProjectObjectRef);
		if (!matchesProjectCandidate(target, refs)) continue;
		if (status === "unique" && typeof query === "string" && query.trim() && message.includes(query)) return;
		if (status === "ambiguous" && refs.length > 1) return refs;
	}
}
