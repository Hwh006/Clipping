import { canonical } from "./tool-registry";
import {
	validateSemanticSegments,
	type SemanticCopy,
	type SemanticSegment,
} from "./semantic-cut";
import { visualNeedRanges } from "./semantic-copy";

export interface DraftReference {
	taskId: string;
	projectId?: string;
	messageId: string;
	revision: number;
}
export interface AdoptTaskDraft {
	projectId: string;
	taskId: string;
	userMessageId: string;
	source: DraftReference;
}
type Analysis = { copy: SemanticCopy; segments: SemanticSegment[] };

/** Reuse evidence only when text, target contract and all referenced context still match. */
export function reconcileTaskManuscript(previous: Analysis, next: Analysis) {
	validateSemanticSegments(next.copy, next.segments);
	const prior = new Map(previous.segments.map((row) => [row.id, row]));
	function needs(
		copy: SemanticCopy,
		row: SemanticSegment,
		ranges: { start: number; end: number }[],
	) {
		return (copy.visualNeeds ?? [])
			.filter(
				(_, i) =>
					ranges[i].start < row.range.end && ranges[i].end > row.range.start,
			)
			.map(({ line, requirement, clipId }) => ({ line, requirement, clipId }));
	}
	const before = visualNeedRanges(previous.copy),
		after = visualNeedRanges(next.copy);
	const retained = new Set<string>();
	for (const row of next.segments) {
		const old = prior.get(row.id);
		if (
			old &&
			old.text === row.text &&
			old.meaning === row.meaning &&
			old.estimatedSeconds === row.estimatedSeconds &&
			row.contextSegmentIds?.some((id) => !retained.has(id)) !== true &&
			canonical(old.targets) === canonical(row.targets) &&
			canonical(old.contextSegmentIds ?? []) ===
				canonical(row.contextSegmentIds ?? []) &&
			canonical(needs(previous.copy, old, before)) ===
				canonical(needs(next.copy, row, after))
		)
			retained.add(row.id);
	}
	const segments = next.segments.map((row) =>
		retained.has(row.id) ? { ...prior.get(row.id)!, range: row.range } : row,
	);
	const boundary = segments.findIndex(
		(row, i) => previous.segments[i]?.id !== row.id || !retained.has(row.id),
	);
	const prefix = segments
		.slice(0, boundary < 0 ? segments.length : boundary)
		.map((row) => row.id);
	return {
		segments,
		retained,
		prefix,
		affected: [
			...new Set(
				[...previous.segments, ...segments]
					.filter((row) => !retained.has(row.id))
					.map((row) => row.id),
			),
		],
	};
}
