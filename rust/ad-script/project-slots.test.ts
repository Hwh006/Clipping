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

test("a one-time production request does not authorize changing project-wide slots", async () => {
	const { explicitProjectSlotScope } = await import("./project-slots");
	expect(explicitProjectSlotScope("两条视频都用这把剪刀，规格用小号。")).toBe(false);
	expect(explicitProjectSlotScope("以后项目甲的视频都用小号规格。")).toBe(true);
	expect(explicitProjectSlotScope("这条视频后续不用近景。")).toBe(false);
});
