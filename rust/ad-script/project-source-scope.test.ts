import { expect, test } from "bun:test";
import { findProjectAssets, mayNameSourceFile, projectSourceScope, projectSourceHints, resolveProjectSourceScope } from "./project-source-scope";
const asset = {
	assetId: "a",
	filename: "展示(1)..MP4",
	boundSkuId: "sku",
	publishedRunId: "p",
};
const other = { ...asset, assetId: "b", filename: "alt.mov" };
const message = "只从展示(1)..MP4找，不用 alt.mov。";

test("camera shorthand searches matching sources in the selected SKU", () => {
	const clip = { ...asset, filename: "IMG_9920.MOV" };
	const duplicate = { ...clip, assetId: "duplicate", filename: "IMG_9920.MP4" };
	const quote = "第一段换IMG9920的";
	const source = { filename: "IMG9920", role: "include", quote };
	expect(mayNameSourceFile(quote)).toBe(true);
	expect(projectSourceScope([clip, { ...duplicate, boundSkuId: "other" }], "sku", quote, [source]))
		.toEqual({ allowedAssetIds: ["a"] });
	expect(projectSourceScope([clip], "sku", quote, [{ ...source, filename: "IMG_9920.MOV" }]))
		.toEqual({ allowedAssetIds: ["a"] });
	expect(projectSourceScope([clip, duplicate], "sku", quote, [source]))
		.toMatchObject({ allowedAssetIds: ["a", "duplicate"], issues: [{code:"asset_name_ambiguous"}] });
	expect(projectSourceScope([clip], "sku", quote, [{ ...source, filename: "IMG_9920.MP4" }]))
		.toMatchObject({ allowedAssetIds: [], issues: [{code:"asset_not_found"}] });
	expect(projectSourceScope([clip], "sku", quote, [])).toEqual({});
	expect(projectSourceScope([clip], "sku", quote, [{ ...source, quote: "IMG9920" }]))
		.toEqual({ allowedAssetIds: ["a"] });
});

test("the editor can look up shorthand and receive search hints without a source approval", () => {
	const clip = { ...asset, filename: "IMG_5079..MP4" };
	const request = "还是换成IMG5079吧";
	const library = [clip, other, { ...clip, filename: "IMG50791.MP4" }];
	for (const query of ["IMG5079", "5079", "img-5079.mp4", "ＩＭＧ５０７９", clip.filename])
		expect(findProjectAssets(library, query)).toEqual([clip]);
	expect(projectSourceHints(library, "sku", request)).toEqual(["IMG_5079..MP4", "img5079"]);
	expect(projectSourceHints([clip], "sku", "第一段换IMG1234的")).toEqual(["img1234"]);
});

test("uses the submitted source roles and resolves their names in the current catalog", () => {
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
test("incidental names remain hints and explicit selections must be available", () => {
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
	).toEqual({});
	expect(
		projectSourceScope([other], "sku", "在 alt.mov 中找", [
			{ filename: "alt.mov", role: "include", quote: "alt.mov" },
		]),
	).toEqual({ allowedAssetIds: ["b"] });
	expect(
		projectSourceScope(
			[{ ...other, publishedRunId: null }],
			"sku",
			"在 alt.mov 中找",
			[{ filename: "alt.mov", role: "include", quote: "在 alt.mov 中找" }],
		),
	).toMatchObject({ allowedAssetIds: [], issues: [{code:"asset_not_indexed"}] });
	expect(
		projectSourceScope([other], "another", "在 alt.mov 中找", [
			{ filename: "alt.mov", role: "include", quote: "在 alt.mov 中找" },
		]),
	).toMatchObject({ allowedAssetIds: [], issues: [{code:"asset_not_found"}] });
	expect(
		projectSourceScope([other], "sku", "找可用特写", [
			{ filename: "alt.mov", role: "include", quote: "来自 alt.mov" },
		]),
	).toEqual({ allowedAssetIds: ["b"] });
});

test("explicit alternatives keep only available choices and unresolved scope cannot broaden", () => {
	const clip = { ...asset, filename: "IMG_5079..MP4" };
	const pending = { ...other, assetId: "pending", filename: "IMG_9920.MOV", publishedRunId: null };
	const alternatives = [{ query: "IMG5079", role: "include" }, { query: "IMG9920", role: "include" }];
	expect(resolveProjectSourceScope([clip, pending, other], "sku", [...alternatives, { query: other.filename, role: "include" }]))
		.toMatchObject({ explicit: true, allowedAssetIds: ["a", "b"], blocked: undefined,
			issues: [{ code: "asset_not_indexed", query: "IMG9920" }] });
	expect(resolveProjectSourceScope([clip, pending, other], "sku", undefined, { allowedAssetIds: [other.assetId, "gone"] }))
		.toMatchObject({ explicit: true, allowedAssetIds: ["b"], blocked: undefined, issues: [{ code: "asset_not_found", query: "gone" }] });
	expect(resolveProjectSourceScope([clip, pending], "sku", [alternatives[1]]))
		.toMatchObject({ explicit: true, allowedAssetIds: [], blocked: { code: "asset_not_indexed", query: "IMG9920" } });
});

test("ambiguity keeps catalog matches eligible and records the candidate list", () => {
	const clip = { ...asset, filename: "IMG_5079..MP4" };
	const sameNumber = { ...other, filename: "IMG_5079.MOV" };
	const library = [clip, sameNumber];
	expect(resolveProjectSourceScope(library, "sku", [{ query: "IMG5079", role: "include" }]))
		.toMatchObject({ allowedAssetIds: ["a", "b"], blocked: undefined,
			issues: [{ code: "asset_name_ambiguous", candidates: [{ assetId: "a" }, { assetId: "b" }] }] });
	expect(resolveProjectSourceScope(library, "sku", undefined, { allowedAssetIds: ["b"] }))
		.toMatchObject({ allowedAssetIds: ["b"], blocked: undefined });
	expect(resolveProjectSourceScope(library, "sku", [{ query: "IMG5079", role: "include" }], { allowedAssetIds: ["b"] }))
		.toMatchObject({ allowedAssetIds: ["b"], blocked: undefined });
	expect(resolveProjectSourceScope(library, "sku", [{ query: clip.filename, role: "include" }], { allowedAssetIds: ["b"] }))
		.toMatchObject({ allowedAssetIds: [], blocked: { code: "asset_scope_mismatch" } });
});
