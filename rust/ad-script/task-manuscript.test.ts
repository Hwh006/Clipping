import { expect, test } from "bun:test";
import { reconcileTaskManuscript } from "./task-manuscript";
function draft(texts: string[], revision: number) {
	let start = 0;
	return {
		copy: {
			text: texts.join(""),
			revision,
			skuId: "sku",
			source: "user" as const,
			retain: [],
		},
		segments: texts.map((text, index) => {
			const id = String(index),
				range = { start, end: start + text.length };
			start = range.end;
			return {
				id,
				criteriaRevision: revision,
				range,
				text,
				meaning: text,
				targets: [
					{
						id: id + "-target",
						description: text,
						tags: [],
						level: "must" as const,
					},
				],
				contextSegmentIds: index === 2 ? ["1"] : [],
			};
		}),
	};
}
test("adopting another complete revision invalidates transitive scene dependencies and rebases unaffected ranges", () => {
	const previous = draft(["第一段。", "第二段。", "接上段。", "末段。"], 7);
	const next = draft(["第一段。", "新的第二段。", "接上段。", "末段。"], 8);
	const result = reconcileTaskManuscript(previous, next);
	expect(result.prefix).toEqual(["0"]);
	expect(result.affected).toEqual(["1", "2"]);
	expect(result.segments.map((s) => s.criteriaRevision)).toEqual([7, 8, 8, 7]);
	expect(result.segments[3].range).toEqual(next.segments[3].range);
});
test("identical words with a changed visual goal cannot reuse a selection", () => {
	const previous = draft(["第一段。", "第二段。"], 1);
	const next = draft(["第一段。", "第二段。"], 2);
	next.segments[1].targets[0].description = "挂上墙面的结果";
	expect(reconcileTaskManuscript(previous, next).affected).toEqual(["1"]);
});
