import { expect, test } from "bun:test";
import { independentSegments } from "./independent-segment";
import type { SemanticSegment } from "./semantic-cut";

function row(id: string, contextSegmentIds?: string[]): SemanticSegment {
	return { id, text: id, meaning: id, range: { start: 0, end: 1 }, targets: [], criteriaRevision: 1, contextSegmentIds };
}

test("offer later independent segments only when every declared predecessor has finished", () => {
	const rows = [row("first"), row("gap"), row("ready", ["first"]), row("waiting", ["first", "gap"]),
		row("unknown", ["missing"]), row("done"), row("free")];
	const finished = new Set(["first", "done"]);
	expect(independentSegments(rows, "gap", finished).map(s => s.id)).toEqual(["ready", "free"]);
	expect(independentSegments(rows, "free", finished)).toEqual([]);
	expect(independentSegments(rows, "other-task-gap", finished)).toEqual([]);
});
