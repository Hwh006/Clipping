import assert from "node:assert/strict";
import {test} from "node:test";
import {rankSegmentCandidates} from "./segment-ranking.mjs";

test("a source identity opens its published ranges without inventing visual matches", () => {
	const asset = (assetId, sourceName, description) => ({assetId, sourceName, summary: "", ranges: [{sourceIn: 0, sourceOut: 2, description, tags: []}]});
	const clips = [asset("a", "clip-a.mov", "手柄、外观"), asset("b", "Clip-B.mov", "手持单品")];
	for (const identity of ["CLIP-B.MOV", "b"]) {
		const [requested, semantic] = rankSegmentCandidates(clips, [identity, "外观", "手柄"], []);
		assert.equal(requested.assetId, "b");
		assert.ok(requested.ranges[0].ranking.score > 0);
		assert.deepEqual(requested.ranges[0].ranking.matchedTerms, []);
		assert.deepEqual(requested.ranking.sourceTerms, [identity.toLowerCase()]);
		assert.deepEqual(semantic.ranges[0].ranking.matchedTerms, ["外观", "手柄"]);
	}
});
