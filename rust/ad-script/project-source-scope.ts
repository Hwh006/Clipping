// Bind agent-selected source names and IDs to the visible catalog.
type CatalogAsset = {
	assetId: string;
	filename: string;
	boundSkuId: string | null;
	publishedRunId: string | null;
};
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
const cameraName = (name: string) => /^img[_-]?(\d{3,})(?:\.+([a-z][a-z0-9]{1,7}))?$/u.exec(name);
const cameraMention = /(?<![a-z0-9_.-])img[_-]?\d{3,}(?:\.+[a-z][a-z0-9]{1,7})?(?![a-z0-9_-]|\.+[a-z0-9])/giu;
const cameraMentions = (message: string) => [...normalize(message).matchAll(cameraMention)].map(match => match[0]);

export const mayNameSourceFile = (text: string) =>
	/\.[a-z][a-z0-9]{1,7}(?![a-z0-9])/iu.test(text) || cameraMentions(text).length > 0;

function mention(text: string, filename: string) {
	const name = normalize(filename);
	if (!name) return false;
	const pattern = name.replace(/[.*+?^{}()|[\]\\]/g, "\\$&");
	return new RegExp("(?<![a-z0-9_.-])" + pattern + "(?![a-z0-9_-]|\\.+[a-z0-9])", "u").test(normalize(text));
}

function matchesCameraName(filename: string, query: RegExpExecArray | null) {
	const name = cameraName(normalize(filename));
	return Boolean(query && name && name[1] === query[1] && (!query[2] || name[2] === query[2]));
}

/** Preserve names from the user's message as retrieval hints. */
export function projectSourceHints(assets: CatalogAsset[], skuId: string, message: string) {
	const named = cameraMentions(message);
	const aliases = named.map(cameraName);
	const candidates = assets.filter(asset => asset.boundSkuId === skuId &&
		(mention(message, asset.filename) || aliases.some(alias => matchesCameraName(asset.filename, alias))));
	return [...new Set([...candidates.map(asset => asset.filename), ...named])].filter(term => term.length <= 256).slice(0, 12);
}

export function findProjectAssets<T extends CatalogAsset>(assets: T[], query: string) {
	const text = normalize(query).trim();
	const direct = assets.find(asset => asset.assetId === query.trim());
	if (direct) return [direct];
	const aliases = namedAssets(assets, query);
	return aliases.length || cameraName(text) ? aliases : assets.filter(asset => normalize(asset.filename).includes(text));
}

type SourceIds = { allowedAssetIds?: string[]; excludedAssetIds?: string[] };
export type ProjectSourceQuery = { query: string; role: "include" | "exclude" };

export function isProjectSourceQuery(value: unknown): value is ProjectSourceQuery {
	if (!value || typeof value !== "object") return false;
	const { query, role } = value as Record<string, unknown>;
	return typeof query === "string" && !!query.trim() && query.length <= 256 && (role === "include" || role === "exclude");
}

type SourceIssue = {
	code: "asset_query_invalid" | "asset_name_ambiguous" | "asset_not_indexed" | "asset_not_found" | "asset_scope_mismatch";
	query: string;
	reason: string;
	candidates?: { assetId: string; filename: string }[];
};

function namedAssets<T extends CatalogAsset>(assets: T[], query: string) {
	const name = normalize(query).trim();
	const alias = cameraName(/^\d{3,}$/u.test(name) ? "img" + name : name);
	const exact = assets.filter(asset => normalize(asset.filename) === name);
	// A supplied extension selects an exact filename when both spellings exist.
	if (exact.length && (!alias || alias[2])) return exact;
	return alias ? assets.filter(asset => matchesCameraName(asset.filename, alias)) : exact;
}

export function resolveProjectSourceScope(
	assets: CatalogAsset[],
	skuId: string | undefined,
	queries: unknown,
	selected: SourceIds = {},
): SourceIds & { explicit: boolean; issues: SourceIssue[]; blocked?: SourceIssue } {
	const byId = new Map(assets.filter(a => skuId === undefined || a.boundSkuId === skuId).map(a => [a.assetId, a]));
	const catalog = [...byId.values()];
	const entries = Array.isArray(queries) ? queries : [];
	const selectedIds = selected.allowedAssetIds && new Set(selected.allowedAssetIds);
	const namedIncludes = entries.some(entry => entry?.role === "include");
	const allowed = new Set<string>();
	const excluded = new Set(selected.excludedAssetIds ?? []);
	const issues: SourceIssue[] = [];
	const explicit = Boolean(selectedIds || namedIncludes);
	let blocked: SourceIssue | undefined = queries !== undefined && !Array.isArray(queries)
		? { code: "asset_query_invalid", query: "", reason: "素材引用必须为列表。" } : undefined;
	const include = (query: string, matches: CatalogAsset[]) => {
		const candidates = selectedIds ? matches.filter(asset => selectedIds.has(asset.assetId)) : matches;
		const available = candidates.filter(asset => asset.publishedRunId);
		if (available.length === 1) {
			allowed.add(available[0].assetId);
			return;
		}
		if (available.length > 1) {
			for (const asset of available) allowed.add(asset.assetId);
			issues.push({ code: "asset_name_ambiguous", query, reason: "「" + query + "」匹配多个素材。",
				candidates: available.map(({ assetId, filename }) => ({ assetId, filename })) });
		} else if (candidates.length) {
			issues.push({ code: "asset_not_indexed", query, reason: "「" + query + "」的素材索引未就绪。" });
		} else if (matches.length) {
			issues.push({ code: "asset_scope_mismatch", query, reason: "「" + query + "」与指定素材编号不符。" });
		} else {
			issues.push({ code: "asset_not_found", query, reason: "当前素材范围未找到「" + query + "」。" });
		}
	};
	if (selectedIds && !namedIncludes) {
		for (const id of selectedIds) {
			const asset = byId.get(id);
			include(asset?.filename ?? id, asset ? [asset] : []);
		}
	}
	for (const raw of entries) {
		if (!isProjectSourceQuery(raw)) {
			issues.push({ code: "asset_query_invalid", query: "", reason: "素材引用缺少有效名称或用途。" });
			continue;
		}
		const { query, role } = raw;
		const matches = namedAssets(catalog, query);
		if (role === "include") include(query.trim(), matches);
		else for (const asset of matches) excluded.add(asset.assetId);
	}
	if (explicit && !allowed.size && !issues.length && !blocked)
		blocked = { code: "asset_query_invalid", query: "", reason: "指定素材列表为空。" };
	return {
		explicit, issues,
		...(explicit && { allowedAssetIds: [...allowed] }),
		...(excluded.size && { excludedAssetIds: [...excluded] }),
		blocked: blocked ?? (explicit && !allowed.size ? issues[0] : undefined),
	};
}

export function projectSourceScope(
	assets: CatalogAsset[],
	skuId: string | undefined,
	_message: string,
	supplied: unknown,
): SourceIds & { issues?: SourceIssue[] } {
	const queries = Array.isArray(supplied) ? supplied.filter(entry => entry?.role !== "reference")
		.map(entry => ({ query: entry?.filename, role: entry?.role })) : [];
	const { allowedAssetIds, excludedAssetIds, issues, blocked } = resolveProjectSourceScope(assets, skuId, queries);
	return {
		...(allowedAssetIds && { allowedAssetIds }),
		...(excludedAssetIds && { excludedAssetIds }),
		...(issues.length > 0 ? { issues } : blocked ? { issues: [blocked] } : {}),
	};
}
