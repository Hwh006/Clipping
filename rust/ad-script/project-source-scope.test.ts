import { expect, test } from "bun:test";
import { projectSourceScope } from "./project-source-scope";
const asset = {
	assetId: "a",
	filename: "展示(1)..MP4",
	boundSkuId: "sku",
	publishedRunId: "p",
};
const other = { ...asset, assetId: "b", filename: "alt.mov" };
const message = "只从展示(1)..MP4找，不用 alt.mov。";

test("resolves explicit include and exclude from quoted words and current catalog", () => {
	expect(
		projectSourceScope([asset, other], "sku", message, [
			{
				filename: asset.filename,
				role: "include",
				quote: "只从展示(1)..MP4找",
			},
			{ filename: other.filename, role: "exclude", quote: "不用 alt.mov" },
		]),
	).toEqual({ allowedAssetIds: ["a"], excludedAssetIds: ["b"] });
});
test("a reference, embedded suffix, unpublished, or omitted file cannot silently expand scope", () => {
	expect(
		projectSourceScope([other], "sku", "刚才用的是 alt.mov？找别的。", [
			{ filename: "alt.mov", role: "reference", quote: "刚才用的是 alt.mov" },
		]),
	).toEqual({});
	expect(projectSourceScope([other], "sku", "从 default.mov 找", [])).toEqual(
		{},
	);
	expect(
		projectSourceScope([other], "sku", "在 alt.mov 中找", []),
	).toHaveProperty("reason");
	expect(
		projectSourceScope([other], "sku", "在 alt.mov 中找", [
			{ filename: "alt.mov", role: "include", quote: "alt.mov" },
		]),
	).toHaveProperty("reason");
	expect(
		projectSourceScope(
			[{ ...other, publishedRunId: null }],
			"sku",
			"在 alt.mov 中找",
			[{ filename: "alt.mov", role: "include", quote: "在 alt.mov 中找" }],
		),
	).toHaveProperty("reason");
	expect(
		projectSourceScope([other], "another", "在 alt.mov 中找", [
			{ filename: "alt.mov", role: "include", quote: "在 alt.mov 中找" },
		]),
	).toHaveProperty("reason");
	expect(
		projectSourceScope([other], "sku", "找可用特写", [
			{ filename: "alt.mov", role: "include", quote: "来自 alt.mov" },
		]),
	).toHaveProperty("reason");
});
