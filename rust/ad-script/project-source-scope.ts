// Bind the agent's reading of a source reference to the user's words and the visible catalog.
type CatalogAsset = {
	assetId: string;
	filename: string;
	boundSkuId: string | null;
	publishedRunId: string | null;
};
export const mayNameSourceFile = (text: string) =>
	/\.[a-z][a-z0-9]{1,7}(?![a-z0-9])/iu.test(text);
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

function mentions(text: string, filename: string) {
	const name = normalize(filename);
	if (!name) return false;
	const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		`(?<![a-z0-9_.-])${pattern}(?![a-z0-9_-]|\\.[a-z0-9])`,
		"u",
	).test(normalize(text));
}

export function projectSourceScope(
	assets: CatalogAsset[],
	skuId: string | undefined,
	message: string,
	supplied: unknown,
):
	| { reason: string }
	| { allowedAssetIds?: string[]; excludedAssetIds?: string[] } {
	const relevant = assets.filter((asset) => mentions(message, asset.filename));
	const names = [...new Set(relevant.map((a) => normalize(a.filename)))];
	const entries = Array.isArray(supplied) ? supplied : [];
	const normalized = new Set<string>();
	const allowed: string[] = [],
		excluded: string[] = [];
	for (const entry of entries) {
		if (
			!entry ||
			typeof entry.filename !== "string" ||
			typeof entry.quote !== "string" ||
			!["include", "exclude", "reference"].includes(entry.role)
		)
			return { reason: "请标清文件名、用途及其对应的用户原话。" };
		const filename = normalize(entry.filename);
		if (
			!names.includes(filename) ||
			normalized.has(filename) ||
			!message.includes(entry.quote) ||
			!mentions(entry.quote, entry.filename)
		)
			return {
				reason:
					"来源引用须在本轮原话与项目素材目录中精确匹配，且每个文件只说明一次用途。",
			};
		if (
			entry.role !== "reference" &&
			normalize(entry.quote)
				.replace(filename, "")
				.replace(/[\s\p{P}\p{S}]/gu, "").length < 1
		)
			return {
				reason:
					"请引用明确要求使用或排除该文件的完整原话；只提到文件名时填 reference。",
			};
		normalized.add(filename);
		if (entry.role === "reference") continue;
		const matches = relevant.filter(
			(a) => normalize(a.filename) === filename && (skuId === undefined || a.boundSkuId === skuId),
		);
		if (entry.role === "include" && !matches.some((a) => a.publishedRunId))
			return {
				reason: `「${entry.filename}」在当前规格内没有可核验的已发布素材。`,
			};
		for (const asset of matches) {
			if (entry.role === "exclude") excluded.push(asset.assetId);
			else if (asset.publishedRunId) allowed.push(asset.assetId);
		}
	}
	const pending = relevant.filter(
		(a) => !normalized.has(normalize(a.filename)),
	);
	if (pending.length)
		return {
			reason: `请按本轮原话在 sources 说明这些目录文件分别是限定来源 include、排除来源 exclude 或仅作参照 reference，并附带关系的原话：${[...new Set(pending.map((a) => a.filename))].join("、")}`,
		};
	return {
		...(allowed.length && { allowedAssetIds: allowed }),
		...(excluded.length && { excludedAssetIds: excluded }),
	};
}
