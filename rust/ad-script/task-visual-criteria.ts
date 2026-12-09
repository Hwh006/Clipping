import type { SemanticSegment } from "./semantic-cut";

export interface VisualCriteriaPatch {
	description: string;
	searchTerms?: string[];
}

export function parseVisualCriteriaPatch(input: unknown): VisualCriteriaPatch | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return;
	const { description, searchTerms } = input as Record<string, unknown>;
	if (typeof description !== "string" || !description.trim() || description.length > 2000) return;
	if (searchTerms !== undefined && (!Array.isArray(searchTerms) || searchTerms.length > 8 ||
		searchTerms.some(term => typeof term !== "string" || !term.trim() || term.length > 100))) return;
	return { description: description.trim(), ...(Array.isArray(searchTerms) &&
		{ searchTerms: [...new Set(searchTerms.map(term => term.trim()))] as string[] }) };
}

export function patchSegmentVisualCriteria(segment: SemanticSegment, targetId: string, expectedRevision: number,
	patch: VisualCriteriaPatch): SemanticSegment {
	if (segment.criteriaRevision !== expectedRevision || !segment.targets.some(target => target.id === targetId))
		throw new Error("画面目标或条件修订已变化，请刷新当前任务。");
	const criteriaRevision = segment.criteriaRevision + 1;
	return { ...segment, criteriaRevision,
		searchClues: segment.searchClues?.filter(clue => clue.targetId !== targetId),
		targets: segment.targets.map(target => target.id === targetId ? { ...target, ...patch,
			searchTerms: patch.searchTerms, userCriteriaRevision: criteriaRevision } : target) };
}
