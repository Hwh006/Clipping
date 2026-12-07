import type { SemanticSegment } from "./semantic-cut";

/** Only offer later rows whose declared predecessors already have a write or an explicit skip. */
export function independentSegments(segments: SemanticSegment[], currentId: string, finished: Set<string>) {
	const index = segments.findIndex(row => row.id === currentId);
	return index < 0 ? [] : segments.slice(index + 1).filter(row =>
		!finished.has(row.id) && (row.contextSegmentIds ?? []).every(id => finished.has(id)));
}
