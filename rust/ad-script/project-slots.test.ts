import { expect, test } from "bun:test";
import { mergeProjectAssetScope } from "./project-slots";

test("task source scope can narrow the project defaults, and empty intersection never becomes unrestricted", () => {
	const project = { allowedAssetIds: ["a", "b"], excludedAssetIds: ["c"] };
	expect(mergeProjectAssetScope(project, { allowedAssetIds: ["b", "c"], excludedAssetIds: ["d"] }))
		.toEqual({ allowedAssetIds: ["b"], excludedAssetIds: ["c", "d"], blocked: false });
	expect(mergeProjectAssetScope(project, { allowedAssetIds: ["c"] }).blocked).toBe(true);
	expect(mergeProjectAssetScope(undefined, { excludedAssetIds: ["c"] })).toEqual({
		allowedAssetIds: undefined, excludedAssetIds: ["c"], blocked: false,
	});
});
