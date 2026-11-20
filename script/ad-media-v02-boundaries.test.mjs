// Regression against recorded real provider replies and source-frame annotations.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const dir = new URL("../docs/v0.2/evidence/media/boundaries/", import.meta.url);
const read = async (name) =>
	JSON.parse(await readFile(new URL(name, dir), "utf8"));
const [reference, finalCut, occlusion] = await Promise.all([
	read("reference.json"),
	read("verified-action.json"),
	read("verified-obscuration.json"),
]);

test("one continuous cut contains both visible results and fits both one-second boundary tolerances", () => {
	const actions = finalCut.usableRanges.filter(
		(r) => r.category === "操作演示",
	);
	assert.equal(
		actions.length,
		1,
		"no separate result at the existing floret's bounce",
	);
	const [action] = actions;
	const deltaIn = Math.abs(action.fromSec - reference.continuousAction.fromSec);
	const deltaOut = Math.abs(action.toSec - reference.continuousAction.toSec);
	assert.ok(
		deltaIn <= reference.toleranceSecPerEndpoint,
		"start deviation " + deltaIn,
	);
	assert.ok(
		deltaOut <= reference.toleranceSecPerEndpoint,
		"end deviation " + deltaOut,
	);
	for (const result of reference.observedResults) {
		assert.ok(
			action.fromSec < result.detachedAtSec &&
				action.toSec > result.visibleInBowlAtSec,
			"the adopted interval must include the actual detachment and the visible result",
		);
	}
	assert.equal(
		finalCut.usableRanges.length,
		1,
		"active cutting is not an independent static product shot",
	);
});

test("the obstructed source interval has no adoptable clip and the unsubstantiated load claim is absent", () => {
	for (const result of [finalCut, occlusion]) {
		assert.doesNotMatch(
			JSON.stringify(result),
			/100\s*(?:公|千)斤|100\s*kg|百公斤/i,
		);
		for (const clip of result.usableRanges)
			for (const issue of result.issues)
				assert.ok(clip.toSec <= issue.fromSec || clip.fromSec >= issue.toSec);
	}
	const shadow = reference.obscuredSample.unusable;
	assert.ok(
		occlusion.issues.some(
			(r) => r.fromSec <= shadow.fromSec && r.toSec >= shadow.toSec,
		),
	);
	assert.ok(occlusion.usableRanges.every((r) => r.fromSec >= shadow.toSec));
});
