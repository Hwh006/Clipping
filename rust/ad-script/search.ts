import type { AdCatalog, AdClip, AdProduct, AdShot, AdSku } from "./types";

const clean = (value: string) => value.normalize("NFKC").toLowerCase().trim();
export function leaf(tag: string) {
	return clean(tag.split("/").pop() || tag);
}
const cameraGroup = /景别|方位|角度|俯仰|开场用途|场所|运镜/;
const evidenceTags = (clip: AdClip) =>
	clip.outputKind === "clip_index" ? clip.assetTags ?? clip.tags : clip.tags;
export const contentTags = (clip: AdClip) =>
	evidenceTags(clip).filter((tag) => !cameraGroup.test(tag.split("/")[0]));
const negative =
	/无法|未能|未(?:观察到|显示|见|出现|确认|展示|发生|完成)|没有|不能确认|不清楚|不确定|难以辨认|不可见|无可见/;
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const filler = new Set(
	"的 在 和 的确 并 用 用于 为 将 一个 一条 本次 画面 镜头 拍摄 特写 近景 全景 中景 远景 中近景 拍到 拍出 展示 显示 可见 可 清晰 清楚 完整 需要 要求 持续 然后 最后 主体 动作 产品 商品 突出 重点 广告 短视频 视频 剪辑 生成 制作 请 这款 介绍 表现 证明 看见 看清 从 到 选择 建议 时候 保留 通过 确认 只要 镜 展现 使用 功能 拿出 一个镜头".split(
		" ",
	),
);
export function words(value: string) {
	return [
		...new Set(
			Array.from(segmenter.segment(clean(value)))
				.filter((part) => part.isWordLike)
				.map((part) => part.segment)
				.filter((word) => !filler.has(word) && !/^\d+$/.test(word)),
		),
	];
}
function evidence(clip: AdClip) {
	const observed = clip.label
		.split(/[，,；;。.!！]/)
		.filter((clause) => !negative.test(clause));
	return clean(
		[
			...evidenceTags(clip).filter((tag) => !negative.test(tag)).map(leaf),
			...observed,
		].join(" "),
	);
}
export function skuClips(catalog: AdCatalog, productId: string, skuId: string) {
	const product = catalog.products.find((item) => item.id === productId);
	if (
		!product ||
		(product.status && product.status !== "active") ||
		!product.skus.some((sku) => sku.id === skuId)
	)
		return [];
	return catalog.clips.filter(
		(clip) =>
			clip.productId === productId &&
			clip.skuId === skuId &&
			clip.sourceUrl &&
			(clip.outputKind === "clip_index" || clip.previewUrl) &&
			Number.isFinite(clip.sourceIn) &&
			Number.isFinite(clip.sourceOut) &&
			clip.sourceIn >= 0 &&
			clip.sourceOut > clip.sourceIn,
	);
}
interface ScopeInput {
	query: string;
	catalog: AdCatalog;
	productId?: string;
	skuId?: string;
	defaultSkuId?: string;
}
interface Scope {
	skuCandidates?: AdSku[];
	product?: AdProduct;
	sku?: AdSku;
	message?: string;
}
export function resolveScope({
	query,
	catalog,
	productId,
	skuId,
	defaultSkuId,
}: ScopeInput): Scope {
	const unavailable = catalog.products.find(
		(p) =>
			p.status &&
			p.status !== "active" &&
			(query.includes(p.name) || query.includes(p.id)),
	);
	if (unavailable) return { message: "该商品已停用，请重新选择本次商品。" };
	const products = catalog.products.filter(
		(p) => !p.status || p.status === "active",
	);
	const text = clean(query);
	const namedProducts = products.filter(
		(p) => text.includes(clean(p.name)) || text.includes(p.id),
	);
	// A longer exact name can contain another product's shorter name.
	const exactProducts = namedProducts.filter(
		(p) =>
			!namedProducts.some(
				(other) => other !== p && other.name.includes(p.name),
			),
	);
	if (exactProducts.length > 1)
		return { message: "需求包含多个商品，请分别制作。" };
	// A category at the end of the stored product name lets a user say “厨房剪刀”
	// without repeating the full brand. Multiple compatible products require a choice.
	const prefixName = text.match(
		/^([\p{L}]{2,24}?)\s*(?:的)?(?:\d+(?:\.\d+)?\s*(?:s|秒)\s*(?:的)?)?(?:商品广告|广告|宣传片)/u,
	)?.[1];
	const explicitPrefix =
		prefixName &&
		!/做|制作|剪一|起草|设计|生成|帮|请|给|写|视频|这款|这个|该款|本款|产品|商品|本次|拍一/.test(
			prefixName,
		)
			? prefixName
			: undefined;
	const mentionedName =
		text.match(
			/(?:商品名称|产品名称|商品名|产品名|商品|产品)\s*(?:为|是|[：:])\s*[「“"]?([^，,。；;、」”"\s]+)/,
		)?.[1] ||
		text.match(
			/(?:^|[，,。 ])(?:给|为)\s*([^，,。；;、]{1,45}?)\s*(?:做|制作|拍|剪|起草|生成)(?:一条|一版|一个|广告|视频|脚本)/,
		)?.[1] ||
		explicitPrefix;
	const skuNames = products
		.flatMap((p) => p.skus.map((s) => clean(s.name)))
		.sort((a, b) => b.length - a.length);
	const stripped = skuNames
		.reduce((name, sku) => name.replace(sku, ""), mentionedName || "")
		.replace(/^(?:这个|这种|这款|该款|本款)/, "")
		.trim();
	const explicitName =
		/^(?:它|本品|该商品|当前商品|产品|商品|这个|这款)?$/.test(stripped)
			? undefined
			: stripped;
	const aliasProducts = products.filter((p) => {
		const name = clean(p.name),
			last = words(name)
				.filter((w) => w.length >= 2)
				.at(-1);
		return (
			(last && text.includes(last)) ||
			(explicitName && name.includes(explicitName))
		);
	});
	if (
		explicitName &&
		!exactProducts.length &&
		!products.some((p) => clean(p.name).includes(explicitName))
	)
		return {
			message:
				"商品档案中找不到「" + explicitName + "」，请核对名称或选择商品。",
		};
	const skuOwners = products.filter((p) => p.skus.some((sku) => text.includes(clean(sku.name)) || text.includes(sku.id)));
	const product =
		exactProducts[0] ||
		products.find((p) => p.id === productId) ||
		(aliasProducts.length === 1 ? aliasProducts[0] : undefined) ||
		(skuOwners.length === 1 ? skuOwners[0] : undefined);
	if (!product)
		return {
			message: products.length
				? "未能从本次需求唯一定位商品，请核对名称或选择商品。"
				: "请在素材管理中先建立商品。",
		};
	const match = product.skus.filter(
		(s) => text.includes(clean(s.name)) || text.includes(s.id),
	);
	const exact = match.filter(
		(s) => !match.some((other) => other !== s && other.name.includes(s.name)),
	);
	if (exact.length > 1)
		return { product, skuCandidates: exact, message: "本次需求包含多个规格，请保留一个或分别制作。" };
	// Do not interpret a missing explicitly named variant as the project default.
	const variant = text.match(
		/(?:红|白|黑|粉|蓝|绿|黄|紫)(?:色款|柄款?|色版)|(?:大号|中号|小号)(?:款|规格)/,
	)?.[0];
	const requested = text.match(
		/(?:指定规格|规格(?:为|是|[：:]))\s*[「“"']?([^\s，,。；;、」”"']+)/,
	)?.[1];
	if (
		!exact.length &&
		variant &&
		!product.skus.some((s) => clean(s.name).includes(variant))
	)
		return {
			product,
			message: "商品档案中找不到指定款式「" + variant + "」。",
		};
	if (
		!exact.length &&
		requested &&
		!product.skus.some((s) => clean(s.name) === requested)
	)
		return {
			product,
			message: "商品档案中找不到指定规格「" + requested + "」。",
		};
	const shortVariant = variant
		? product.skus.filter((s) => clean(s.name).includes(variant))
		: [];
	if (!exact.length && shortVariant.length > 1)
		return { product, skuCandidates: shortVariant, message: "多种规格符合所述款式，请选择本次制作的规格。" };
	// Imported offline fixtures can contain a provisional SKU alongside the actual variants.
	const verified = product.skus.filter((s) => s.name !== "导入测试批次（规格待核对）");
	const automatic = verified.length ? verified : product.skus;
	const sku =
		exact[0] ||
		shortVariant[0] ||
		product.skus.find((s) => s.id === skuId) ||
		automatic.find((s) => s.id === (defaultSkuId || product.defaultSkuId)) ||
		(automatic.length === 1 ? automatic[0] : undefined);
	return sku
		? { product, sku }
		: {
				product,
				message: product.skus.length
					? "请选择本次制作的规格。"
					: "请为该商品添加规格。",
			};
}
function equivalent(text: string, term: string) {
	if (text.includes(term)) return true;
	const canonical = (value: string) =>
		value
			.replace(/透明保鲜盒|透明食材盒|透明容器|透明盒子|保鲜盒|盒子/g, "容器")
			.replace(/进入|落入|装入|放入|落进|掉入/g, "入")
			.replace(/辣椒切段|切段辣椒/g, "辣椒段");
	if (canonical(text).includes(canonical(term))) return true;
	// Splitting arbitrary single Chinese characters ("剪" in "厨房剪刀") would turn a still life into action evidence.
	if (/^(剪|切|喷|擦|冲洗)(.+)/.test(term)) {
		const [, verb, obj] = term.match(/^(冲洗|剪|切|喷|擦)(.+)/)!;
		if (
			text.includes(obj) &&
			new RegExp(
				verb +
					"(?:切|开|断|下|成|洗|碎|裁|到|拭|向|出|红|青|绿|白|黄|黑|小|大|去)",
			).test(text)
		)
			return true;
	}
	if (term === "磁吸收纳")
		return /(?:吸附|磁吸).{0,12}(?:固定|收纳|挂|贴)|(?:冰箱|柜门|墙面).{0,12}吸附/.test(
			text,
		);
	const aliases = [
		["侧拍", "侧面", "偏侧", "侧视"],
		["俯拍", "俯视"],
		["正拍", "正面"],
		["回弹", "弹开"],
		["磁吸", "吸附"],
	];
	return aliases.some(
		(group) =>
			group.includes(term) && group.some((token) => text.includes(token)),
	);
}
/** Ranks explanatory labels after selection; it never admits or excludes an indexed range. */
function scoreTags(shot: AdShot, tags: string[]) {
	const visual = clean(shot.visual);
	const subtitle = clean(shot.subtitle);
	const visualWords = words(visual).filter((term) => term.length > 1);
	const subtitleWords = words(subtitle).filter((term) => term.length > 1);
	const requested = shot.tags.map(leaf);
	return tags
		.filter((tag) => !negative.test(tag))
		.map((tag) => {
			const value = leaf(tag);
			const inVisual = equivalent(visual, value);
			const inSubtitle = equivalent(subtitle, value);
			const visualOverlap = visualWords.filter((term) =>
				equivalent(value, term),
			);
			const subtitleOverlap = subtitleWords.filter((term) =>
				equivalent(value, term),
			);
			const score =
				Number(requested.includes(value)) * 8 +
				Number(inVisual) * 5 +
				(inSubtitle ? 10 * (value.length / subtitle.length) : 0) +
				visualOverlap.length * 2 +
				subtitleOverlap.length;
			return { tag, score };
		})
		.filter(({ score }) => score > 0)
		.sort((first, second) => second.score - first.score);
}

/** Select labels from the same SKU, with subtitle evidence ranking otherwise valid pictures. */
export function matchShotTags(shot: AdShot, catalog: AdCatalog): string[] {
	const source = skuClips(catalog, shot.productId, shot.skuId);
	const checked = refreshShot(
		{
			...shot,
			tags: [],
			tagRequirements: undefined,
			catalogTags: true,
		},
		catalog,
	);
	const candidates = new Set(checked.candidateIds);
	const subtitle = clean(shot.subtitle);
	const subtitleTerms = words(subtitle).filter((term) => term.length > 1);
	const ranked = source
		.filter((clip) => candidates.has(clip.id))
		.map((clip) => {
			const scored = scoreTags({ ...shot, tags: [] }, evidenceTags(clip)).slice(0, 3);
			const observed = evidence(clip);
			const subtitleMatches = subtitleTerms.filter((term) =>
				equivalent(observed, term),
			).length;
			const captionMatch = Math.max(
				0,
				...scored.map(({ tag }) => {
					const value = leaf(tag);
					return equivalent(subtitle, value) ? value.length : 0;
				}),
			);
			return {
				tags: scored.map(({ tag }) => tag),
				captionMatch,
				score:
					scored.reduce((total, tag) => total + tag.score, 0) + subtitleMatches,
			};
		})
		.sort(
			(first, second) =>
				second.captionMatch - first.captionMatch || second.score - first.score,
		);
	return [...new Set(ranked[0]?.tags ?? [])];
}

/**
 * Keep the semantic request (including unfulfilled requirements) separate from
 * editable catalogue labels. Only offer labels shared by the current candidates,
 * so normalizing a draft never removes an already valid alternative.
 */
export function groundShotTags(shot: AdShot, catalog: AdCatalog): AdShot {
	if (shot.catalogTags && !shot.tagRequirements) return refreshShot(shot, catalog);
	const requirements = shot.tagRequirements ?? shot.tags;
	const checked = refreshShot({ ...shot, tags: requirements, catalogTags: false }, catalog);
	const ids = new Set(checked.candidateIds);
	const eligible = skuClips(catalog, shot.productId, shot.skuId).filter(
		(clip) => ids.has(clip.id),
	);
	const shared =
		(eligible.length ? evidenceTags(eligible[0]) : []).filter((tag) =>
			eligible.every((clip) => evidenceTags(clip).includes(tag)),
		);
	const tags = [
		...new Set(
			scoreTags(shot, shared)
				.slice(0, 4)
				.map(({ tag }) => tag),
		),
	];
	return { ...checked, tags, tagRequirements: requirements, catalogTags: true };
}

/** Preserve the model's validated order; only old clips and the explicit recovery flag use lexical matching. */
export function refreshShot(shot: AdShot, catalog: AdCatalog): AdShot {
	const clips = skuClips(catalog, shot.productId, shot.skuId);
	if (shot.search?.selectionOutcome) {
		const available = new Set(clips.filter((clip) => clip.outputKind === "clip_index").map((clip) => clip.id));
		const candidateIds = [...new Set(shot.candidateIds)].filter((id) => available.has(id));
		const refreshed = { ...shot, candidateIds };
		return { ...refreshed, gap: candidateGap(refreshed, catalog) };
	}
	const needed = (shot.catalogTags ? (shot.tagRequirements ?? []) : shot.tags)
		.filter(
			(tag) => !cameraGroup.test(tag.split("/")[0]) && !negative.test(tag),
		)
		.map(leaf);
	const changed = shot.evidenceVisual !== shot.visual;
	// Guard visible actions even if a proposed tag list only mentions the product.
	const movements = [
		/剪(?:切|开|断|碎|裁|辣椒|鱼|纸|钢板|鸡|西兰花|猪肉)/,
		/(?:吸附|贴附|吸住)/,
		/(?:松手|放手)/,
		/(?:回弹|弹开)/,
		/(?:冲洗|冲刷)/,
		/(?:落入|掉入|落碗|落在.{0,3}碗)/,
	];
	const positiveVisual = shot.visual
		.split(/[，,。；;]/)
		.filter((clause) => !negative.test(clause))
		.join(" ");
	// A product name alone cannot substantiate the particular object and action in a shot.
	const product = catalog.products.find((p) => p.id === shot.productId);
	const hasPictureRequirement = needed.some((term) => !product?.name.includes(term));
	const visualWords = changed || !hasPictureRequirement ? words(positiveVisual) : [];
	const copyWords = words(shot.subtitle + " " + shot.voiceover).filter((w) => w.length > 1);
	const requiredMotions = movements.filter((pattern) =>
		pattern.test(positiveVisual),
	);
	const scored = clips
		.flatMap((clip) => {
			if (clip.outputKind === "clip_index" && !catalog.legacyIndexMatching) return [];
			const text = evidence(clip);
			if (requiredMotions.some((pattern) => !pattern.test(text))) return [];
			if (
				shot.requiredView &&
				!shot.requiredView
					.split(/[,，、]/)
					.every((view) => equivalent(text, clean(view)))
			)
				return [];
			if (shot.catalogTags) {
				if (!shot.tags.every((tag) => evidenceTags(clip).includes(tag))) return [];
			}
			if (!needed.every((term) => {
				if (equivalent(text, term)) return true;
				const parts = words(term);
				return parts.length > 1 && parts.every((part) => equivalent(text, part));
			})) return [];
			if (
				visualWords.length &&
				!visualWords.every((word) => equivalent(text, word))
			)
				return [];
			if (!shot.tags.length && !needed.length && !visualWords.length) return [];
			const scopeScore = shot.tags.filter((tag) =>
				evidenceTags(clip).includes(tag),
			).length;
			const viewScore = [shot.shotSize, shot.camera].filter(
				(view) => view && text.includes(clean(view)),
			).length;
			const span = clip.sourceOut - clip.sourceIn;
			const fits = span + 0.001 >= shot.duration;
			return [
				{
					id: clip.id,
					score: scopeScore + viewScore + copyWords.filter((word) => equivalent(text, word)).length + Number(fits) * 10,
					distance: Math.abs(span - shot.duration),
				},
			];
		})
		.sort(
			(a, b) =>
				b.score - a.score ||
				a.distance - b.distance ||
				a.id.localeCompare(b.id),
		);
	const candidateIds = scored.map((item) => item.id);
	const refreshed = { ...shot, candidateIds };
	return { ...refreshed, gap: candidateGap(refreshed, catalog) };
}
/** 文案已改，选段虽保留但不再自动套用到时间线，等人工确认或重新选段。 */
export const STALE_SELECTION = "文案已变更，选段待确认";
export function candidateGap(shot: AdShot, catalog: AdCatalog): string {
	if (shot.stale) return STALE_SELECTION;
	if (shot.chosenRange)
		return chosenClip(shot, catalog) ? "" : "已保存区间的原片已不可用，请重新选段。";
	const outcome = shot.search?.selectionOutcome;
	if (outcome === "index_missing") return "本规格的原片待解析或缺少索引。";
	if (outcome === "not_selected") return "未完成选段，请重试或从候选原片手动挑选。";
	if (outcome === "no_content") return "缺少画面 · " + (shot.search?.missing || shot.visual || "没有符合本镜要求的区间。");
	if (outcome === "selected" && !shot.candidateIds.length)
		return "素材索引已更新，请重新查片。";
	if (!outcome && !catalog.legacyIndexMatching && !shot.candidateIds.length &&
		catalog.clips.some((clip) => clip.skuId === shot.skuId && clip.outputKind === "clip_index"))
		return "等待按本镜要求选段。";
	if (!shot.candidateIds.length) {
		const pending = catalog.coverage?.find((item) => item.skuId === shot.skuId)
			?.unprocessedDetails.some((asset) => asset.status === "queued" || asset.status === "running");
		if (pending) return "已发布片段未匹配，本规格仍有素材待解析。";
	}
	return !shot.candidateIds.length
		? "已查本规格，缺少「" +
				(shot.requiredView ? shot.requiredView + " · " : "") +
				(shot.visual || shot.tags.map(leaf).join("、")) +
				"」。"
		: shot.selectedIds !== null &&
			  !shot.candidateIds.some((id) => shot.selectedIds?.includes(id))
			? "人工勾选范围内没有可用片段。"
			: !pickClip(shot, catalog)
				? "所选候选没有可用的源区间，请核对原片或选择其他片段。"
				: "";
}

export function chosenClip(shot: AdShot, catalog: AdCatalog): AdClip | undefined {
	const range = shot.chosenRange;
	if (!range || range.skuId !== shot.skuId ||
		!Number.isFinite(range.sourceIn) || !Number.isFinite(range.sourceOut) ||
		range.sourceIn < 0 || range.sourceOut <= range.sourceIn) return;
	const product = catalog.products.find((item) => item.id === shot.productId);
	if (!product || (product.status && product.status !== "active") ||
		!product.skus.some((sku) => sku.id === range.skuId)) return;
	const evidence = catalog.clips.find((clip) => clip.id === range.clipId && clip.skuId === range.skuId &&
		clip.sourceAssetId === range.assetId && clip.sourceFingerprint === range.sourceFingerprint);
	const source = (catalog.sources ?? (evidence ? [{
		assetId: evidence.sourceAssetId, skuId: evidence.skuId, fingerprint: evidence.sourceFingerprint,
		sourceUrl: evidence.sourceUrl, sourceName: evidence.sourceName, durationSec: evidence.sourceDuration,
	}] : [])).find(
		(item) => item.assetId === range.assetId && item.skuId === range.skuId &&
			item.fingerprint === range.sourceFingerprint && range.sourceOut <= (item.durationSec ?? 0),
	);
	if (!source) return;
	return {
		id: range.clipId, productId: shot.productId, skuId: shot.skuId,
		label: evidence?.label ?? shot.visual, tags: evidence ? evidenceTags(evidence) : shot.tags,
		sourceName: source.sourceName, sourceUrl: source.sourceUrl, previewUrl: "",
		outputKind: "clip_index", sourceAssetId: range.assetId, sourceFingerprint: range.sourceFingerprint,
		publishRevision: range.publishedRunId, sourceIn: range.sourceIn, sourceOut: range.sourceOut,
		sourceDuration: source.durationSec,
	};
}
/** Return the original-media interval to place, keeping the original time of the preview’s first frame for fallback playback. */
export function pickClip(
	shot: AdShot,
	catalog: AdCatalog,
	usedIds: string[] = [],
): AdClip | undefined {
	// 文案变更后旧选段不再自动入选，避免新口播配旧画面。
	if (shot.stale) return undefined;
	if (shot.chosenRange) return chosenClip(shot, catalog);
	if (!Number.isFinite(shot.duration) || shot.duration <= 0) return undefined;
	const byId = new Map(
		skuClips(catalog, shot.productId, shot.skuId).map((clip) => [
			clip.id,
			clip,
		]),
	);
	const allowed = shot.selectedIds === null ? null : new Set(shot.selectedIds);
	if (shot.search?.selectionOutcome) {
		if (shot.search.selectionOutcome !== "selected") return undefined;
		const ranges = new Map(shot.candidateRanges?.map((range) => [range.rangeId, range]));
		for (const id of shot.candidateIds) {
			if (allowed && !allowed.has(id)) continue;
			const clip = byId.get(id);
			const range = ranges.get(id);
			if (clip?.outputKind !== "clip_index" || !range ||
				!Number.isFinite(range.fromSec) || !Number.isFinite(range.toSec) ||
				range.fromSec < clip.sourceIn || range.toSec > clip.sourceOut ||
				range.toSec <= range.fromSec || range.toSec - range.fromSec > shot.duration + 1e-6) continue;
			return { ...clip, sourceIn: range.fromSec, sourceOut: range.toSec, tags: evidenceTags(clip) };
		}
		return undefined;
	}
	const entire =
		/完整(?:保留|展示|呈现|看到|动作|过程)|保留从.+到|从.+到.+(?:全过程|完整)/.test(
			shot.visual,
		);
	const choices = shot.candidateIds.flatMap((id) => {
		const clip = byId.get(id);
		if (!clip || (clip.outputKind === "clip_index" && !catalog.legacyIndexMatching) ||
			(allowed && !allowed.has(id))) return [];

		const actionIn = clip.actionIn ?? (entire ? clip.sourceIn : undefined);
		const actionOut = clip.actionOut ?? (entire ? clip.sourceOut : undefined);
		let actionDuration = 0;
		if (actionIn !== undefined || actionOut !== undefined) {
			if (
				actionIn === undefined ||
				actionOut === undefined ||
				!Number.isFinite(actionIn) ||
				!Number.isFinite(actionOut) ||
				actionIn < clip.sourceIn ||
				actionOut > clip.sourceOut ||
				actionOut <= actionIn
			)
				return [];
			actionDuration = actionOut - actionIn;
		}

		const duration = Math.min(
			clip.sourceOut - clip.sourceIn,
			Math.max(shot.duration, actionDuration),
		);
		const sourceIn = Math.max(
			clip.sourceIn,
			(actionOut ?? clip.sourceIn) - duration,
		);
		const sourceOut = Math.min(clip.sourceOut, sourceIn + duration);
		return [
			{
				clip: {
					...clip,
					sourceIn,
					sourceOut,
					previewSourceIn: clip.previewSourceIn ?? clip.sourceIn,
				},
				// Round only the ranking key so floating-point dust can't outrank a fresh candidate.
				timingDifference: Math.round(
					Math.abs(duration - shot.duration) * 1_000_000,
				),
				used: usedIds.includes(id),
			},
		];
	});
	choices.sort(
		(a, b) =>
			a.timingDifference - b.timingDifference ||
			Number(a.used) - Number(b.used),
	);
	return choices[0]?.clip;
}
/** Operator edits to a proposed angle become hard requirements on the next search. */
export function applyShotEdit(previous: AdShot, next: AdShot): AdShot {
	const edited = { ...next };
	const changedSubject = next.subject.trim() !== previous.subject.trim();
	const changedAction = next.action.trim() !== previous.action.trim();
	if (
		next.visual !== previous.visual &&
		JSON.stringify(next.tags) === JSON.stringify(previous.tags)
	) {
		edited.tags = words(next.visual);
		edited.evidenceVisual = undefined;
	}
	if (changedSubject || changedAction) {
		if (next.visual === previous.visual)
			edited.visual = [next.subject, next.action].join(" ");
		if (JSON.stringify(next.tags) === JSON.stringify(previous.tags)) {
			edited.tags = [next.subject, next.action].filter(Boolean);
			edited.evidenceVisual = edited.visual;
		}
	}
	const views = [
		...(previous.requiredView || "").split(/[、，,]/).filter(Boolean),
	];
	for (const k of ["shotSize", "camera"] as const) {
		if (next[k] === previous[k]) continue;
		const prior = views.indexOf(previous[k]);
		if (prior >= 0) views.splice(prior, 1);
		if (next[k].trim()) views.push(next[k].trim());
	}
	edited.requiredView = [...new Set(views)].join("、") || undefined;
	if (next.skuId !== previous.skuId || next.visual !== previous.visual ||
		changedSubject || changedAction || next.camera !== previous.camera || next.shotSize !== previous.shotSize)
		edited.chosenRange = undefined;
	return edited;
}
export function shotIssues(
	shot: AdShot,
	{ editableOnly = false }: { editableOnly?: boolean } = {},
): string[] {
	const issues: string[] = [];
	if (!(Number.isFinite(shot.duration) && shot.duration > 0))
		issues.push("每镜时长须大于 0 秒。");
	if (
		!Number.isFinite(shot.transition) ||
		!(
			shot.transition === 0 ||
			(shot.transition >= 0.5 && shot.transition <= 1)
		) ||
		shot.transition >= shot.duration
	)
		issues.push("转场须为 0 或 0.5–1 秒，并短于本镜。");
	if (shot.conditionsProtocol === "v3.1") {
		if (!shot.visual.trim()) issues.push("请填写本镜画面要点。");
		if (!shot.subtitle.trim()) issues.push("请填写本镜口播字幕。");
		return issues;
	}
	if (editableOnly) {
		if (!shot.visual.trim()) issues.push("请填写画面。");
	} else if (
		!shot.visual.trim() ||
		!shot.subject.trim() ||
		!shot.action.trim() ||
		!shot.shotSize.trim()
	) {
		issues.push("请填写画面、主体、动作和景别。");
	}
	const lines = shot.subtitle.trim().split("\n");
	if (lines.length > 2 || lines.some((line) => Array.from(line).length > 12))
		issues.push("字幕最多两行，每行最多 12 字。");
	if (editableOnly) return issues;
	const spokenWords = Array.from(
		shot.voiceover.replace(/[\s\p{P}\p{S}]/gu, ""),
	).length;
	if (spokenWords > Math.floor((shot.duration - shot.transition) * 5))
		issues.push("口播超过每秒 5 字，请精简文案或重新安排时长。");
	const prices =
		shot.voiceover.match(/(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*元)/g) || [];
	if (prices.some((price) => !shot.subtitle.includes(price)))
		issues.push("请把口播中明确的价格同时写入字幕。");
	return issues;
}
export function shotAdvice(shot: AdShot) {
	const notes: string[] = [];
	if (shot.duration > 5) notes.push("超过 5 秒，核对镜内动作或画面变化。");
	if (shot.conditionsProtocol !== "v3.1" && shot.subtitle && clean(shot.voiceover) === clean(shot.subtitle))
		notes.push("字幕与口播相同，建议字幕给结论、口播解释原因。");
	if (!shot.subtitle.trim()) notes.push("静音观看时本镜没有字幕。");
	if (shot.keywords.some((word) => !shot.subtitle.includes(word)))
		notes.push("部分强调词未出现在字幕中。");

	return notes;
}
// A selling point may be demonstrated without appearing verbatim in an observation.
export function sharpnessDemo(clip: AdClip) {
	const observed = evidence(clip);
	return /剪切|剪开|剪断|剪碎|剪下|切开|切断|切成|切片操作|裁开|划开|削皮|削去/.test(observed)
		|| clip.tags.some((tag) => /^(操作演示|动作)\/(?:修剪|剪(?!刀)|切割)/.test(tag) && !negative.test(tag));
}
export function requestsSharpness(intent: string) {
	return /锋利|锐利/.test(intent) && !/(?:不要|不必|无需|避免|不展示)[^，。；]{0,6}(?:锋利|锐利)/.test(intent);
}
export function rankedByIntent(intent: string, clips: AdClip[]) {
	const terms = words(intent);
	const sharpness = requestsSharpness(intent);
	return clips
		.map((clip) => {
			const text = evidence(clip);
			const matches = equivalent(text, clean(intent))
				? terms
				: terms.filter((term) =>
					term.length > 1 && (equivalent(text, term) ||
						(sharpness && requestsSharpness(term) && sharpnessDemo(clip))),
				);
			return {
				clip,
				matches,
				score: matches.length / Math.max(1, terms.length),
			};
		})
		.sort(
			(a, b) =>
				b.score - a.score ||
				Number(b.clip.sourceOut - b.clip.sourceIn >= 2) -
					Number(a.clip.sourceOut - a.clip.sourceIn >= 2) ||
				a.clip.id.localeCompare(b.clip.id),
		);
}
