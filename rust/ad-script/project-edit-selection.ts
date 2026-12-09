import type { ProjectObjectRef } from "./project-facts";
import { canonical } from "./tool-registry";

export type PictureEditSearch = {
	ref: ProjectObjectRef;
	elementId?: string;
	actionText?: string;
};

function matchesPictureEditSearch(search: PictureEditSearch, edit: PictureEditSearch) {
	const step = search.actionText?.trim();
	const requestedStep = edit.actionText?.trim();
	return canonical(search.ref) === canonical(edit.ref) && search.elementId === edit.elementId &&
		(!step || !requestedStep || step === requestedStep);
}

type SourceScope = { explicit?: unknown; restricted?: unknown; allowedAssetIds?: unknown; excludedAssetIds?: unknown };
type SelectionCandidate = PictureEditSearch & {
	callId: string;
	status?: string;
	visual?: string;
	sourceScope: SourceScope;
	proof?: unknown;
};

function sourceScopeKey(scope: SourceScope) {
	const sorted = (ids: unknown) => Array.isArray(ids) ? [...ids].sort() : undefined;
	return canonical({ allowed: sorted(scope.allowedAssetIds), excluded: sorted(scope.excludedAssetIds) });
}

export function bindPictureEditSelection<T extends SelectionCandidate>(
	candidates: readonly T[],
	edit: PictureEditSearch & { selectionRef?: unknown; visual?: unknown },
) {
	const visual = typeof edit.visual === "string" ? edit.visual.trim() : "";
	const searches = candidates.filter(candidate => matchesPictureEditSearch(candidate, edit));
	// A follow-up unscoped search cannot bypass a named-source request.
	const scopedSearch = searches.findLast(receipt => receipt.sourceScope.restricted === true || receipt.sourceScope.explicit === true);
	const scope = scopedSearch?.sourceScope;
	const matching = searches.filter(candidate => candidate.status === "completed" && candidate.proof && candidate.visual &&
		(!visual || candidate.visual.trim() === visual) && (!scope ||
			scopedSearch?.status === "completed" && sourceScopeKey(scope) === sourceScopeKey(candidate.sourceScope)));
	const selection = edit.selectionRef === undefined
		? matching.at(-1)
		: matching.find(candidate => candidate.callId === edit.selectionRef);
	return { selection, matching, scopedSearch };
}
