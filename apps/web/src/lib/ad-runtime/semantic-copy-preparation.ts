import { z } from "zod";
import {
	checkedCopy,
	copyPrompt,
	copySchema,
	type CopyRequest,
} from "../../../../../rust/ad-script/copy";
import {
	visualNeedRanges,
	type SemanticCopyInput,
} from "../../../../../rust/ad-script/semantic-copy";
import {
	validCopyRange,
	type CopyRange,

	type SemanticCopy,
} from "../../../../../rust/ad-script/semantic-cut";
import {
	applySemanticCopyReplacement,
	type CopyReviewBaseline,
	finalizeSemanticCopyRevision,
	scopeSemanticCopyEdit,
} from "../../../../../rust/ad-script/semantic-copy-edit";
import { rankedByIntent } from "../../../../../rust/ad-script/search";
import type { AdCatalog, AdClip } from "../../../../../rust/ad-script/types";
import { analyzeSemanticCopy, type SemanticCopyModel } from "./semantic-copy-analysis";
import { skillRegistry } from "./skills-server";

export type SemanticManuscriptRequest =
	| { mode: "adopt"; copy: Omit<SemanticCopy, "skuId" | "revision"> }
	| (CopyRequest & {
			range?: CopyRange;
			priorVisualNeeds?: SemanticCopy["visualNeeds"];
	  });

type Registry = ReturnType<typeof skillRegistry>;

const copyResponse = z.strictObject({
	text: z.string().max(20_000),
	evidenceGap: z.string().max(2_000),
	visualNeeds: z
		.array(
			z.strictObject({
				line: z
					.string()
					.max(1_500)
					.refine((value) => Boolean(value.trim())),
				requirement: z
					.string()
					.max(1_500)
					.refine((value) => Boolean(value.trim())),
				clipId: z.string().max(160),
			}),
		)
		.max(100),
});

function scopedPublishedClips({
	catalog,
	productId,
	skuId,
	excludedAssetIds,
}: {
	catalog: AdCatalog;
	productId: string;
	skuId: string;
	excludedAssetIds?: readonly string[];
}) {
	const excluded = new Set(excludedAssetIds);
	return catalog.clips.filter(
		(clip) =>
			clip.productId === productId &&
			clip.skuId === skuId &&
			clip.outputKind === "clip_index" &&
			clip.publishRevision &&
			clip.sourceAssetId &&
			!excluded.has(clip.sourceAssetId),
	);
}

type PrepareCopyInput = {
	request: SemanticManuscriptRequest;
	catalog: AdCatalog;
	productId: string;
	skuId: string;
	copyRevision: number;
	criteriaRevision: number;
	trialClipIds?: readonly string[];
	excludedAssetIds?: readonly string[];
	productionRequest?: SemanticCopyInput["productionRequest"];
	visualMemory?: SemanticCopyInput["visualMemory"];
	shotRequests?: SemanticCopyInput["shotRequests"];
	signal: AbortSignal;
	model: SemanticCopyModel;
	registry?: Registry;
	edit?: { baseline: CopyReviewBaseline; range: CopyRange };
};

function resolveManuscriptScope({
	catalog, productId, skuId, excludedAssetIds,
}: Pick<PrepareCopyInput, "catalog" | "productId" | "skuId" | "excludedAssetIds">) {
	const product = catalog.products.find(
		(item) => item.id === productId && (!item.status || item.status === "active"),
	);
	const sku = product?.skus.find((item) => item.id === skuId);
	if (!product || !sku) throw new Error("商品或规格已不可用，请重新选择。");
	const scopedClips = scopedPublishedClips({ catalog, productId, skuId, excludedAssetIds });
	const sellingPoints = /待.*补充|待核对/.test(product.sellingPoints ?? "")
		? "" : (product.sellingPoints ?? "");
	return { product, sku, scopedClips, sellingPoints };
}

export async function prepareSemanticManuscript({
	request, catalog, productId, skuId, copyRevision, trialClipIds,
	excludedAssetIds, signal, model, registry = skillRegistry(),
}: Omit<PrepareCopyInput, "criteriaRevision" | "edit" | "shotRequests">) {
	signal.throwIfAborted();
	if (!Number.isSafeInteger(copyRevision) || copyRevision < 0)
		throw new Error("采用稿需要有效修订。");
	const { product, sku, scopedClips, sellingPoints } = resolveManuscriptScope({
		catalog, productId, skuId, excludedAssetIds,
	});
	const skills: { name: string; version: string }[] = [];
	let adopted: Omit<SemanticCopy, "skuId" | "revision">;
	if (request.mode === "adopt") {
		adopted = request.copy;
		if (
			!adopted.text.trim() ||
			adopted.text.length > 20_000 ||
			adopted.retain.some((line) => !adopted.text.includes(line))
		)
			throw new Error("请提供有效的采用稿，并保留指定原句。");
	} else {
		const trial = trialClipIds ? new Set(trialClipIds) : undefined;
		const packaged = registry.activateDialogueSkill("ad-copy", "v3.2");
		adopted = await generateSemanticManuscript({
			request,
			model,
			signal,
			prompt: registry.modelSkillPrompt(packaged),
			clips: trial
				? scopedClips.filter(({ id }) => trial.has(id))
				: scopedClips,
			product: {
				name: product.name,
				sku: sku.name,
				sellingPoints,
				skuDescription: sku.description,
			},
		});
		skills.push({ name: packaged.name, version: packaged.version });
	}
	const permittedClips = new Set(scopedClips.map(({ id }) => id));
	const copy: SemanticCopy = {
		...adopted,
		skuId,
		revision: copyRevision,
		...(adopted.visualNeeds && {
			visualNeeds: adopted.visualNeeds.map((need) => ({
				...need,
				clipId: permittedClips.has(need.clipId) ? need.clipId : "",
			})),
		}),
	};
	return { copy, skills };
}

export async function analyzeAdoptedManuscript({
	copy, catalog, productId, skuId, criteriaRevision, excludedAssetIds,
	productionRequest, visualMemory, shotRequests = [], signal, model, registry = skillRegistry(), edit,
	repairInvalidOutput,
}: Omit<PrepareCopyInput, "request" | "copyRevision" | "trialClipIds"> & { copy: SemanticCopy; repairInvalidOutput?: boolean }) {
	signal.throwIfAborted();
	if (copy.skuId !== skuId || !Number.isSafeInteger(criteriaRevision) || criteriaRevision < 0 ||
		!Number.isSafeInteger(copy.revision) || copy.revision < 0 ||
		!copy.text.trim() || copy.retain.some((line) => !copy.text.includes(line)))
		throw new Error("采用稿、商品规格或查片条件修订不符。");
	const { product, sku, scopedClips, sellingPoints } = resolveManuscriptScope({
		catalog, productId, skuId, excludedAssetIds,
	});
	const catalogTags = [
		...new Set(scopedClips.flatMap((clip) => [...clip.tags, ...(clip.assetTags ?? [])])),
	];
	const reviewScope = edit && scopeSemanticCopyEdit({ ...edit, copy });
	const reusedTags = edit
		? edit.baseline.segments.flatMap(({ targets }) =>
				targets.flatMap(({ tags }) => tags),
			)
		: [];
	const explicitRequirements =
		reviewScope?.shifted.flatMap((segment) =>
			segment.targets.flatMap(({ description, level, visualNeedIndices }) =>
				level === "must" && !visualNeedIndices?.length
					? [{ description, range: segment.range }]
					: [],
			),
		) ?? [];
	const packaged = registry.activateDialogueSkill("storyboard", "v3.2");
	const { segments, skill } = await analyzeSemanticCopy({
		input: {
			copy,
			criteriaRevision,
			catalogTags: [...new Set([...catalogTags, ...reusedTags])],
			productionRequest,
			visualMemory,
			shotRequests: [...shotRequests, ...explicitRequirements],
		},
		product: {
			name: product.name,
			skuId,
			skuName: sku.name,
			description: sku.description,
			sellingPoints,
		},
		skill: { ...packaged, name: "storyboard" },
		repairInvalidOutput,
		signal,
		model,
		...(edit &&
			reviewScope && {
				review: {
					priorManuscript: edit.baseline.copy.text,
					priorSegments: edit.baseline.segments.map(
						({ id, text, range, meaning, targets, contextSegmentIds }) => ({
							id,
							text,
							range,
							meaning,
							targets,
							contextSegmentIds,
						}),
					),
					adjustedSegments: reviewScope.shifted.map(({ id, text, range }) => ({
						id,
						text,
						range,
					})),
					reviewSegmentIds: reviewScope.reviewSegmentIds,
				},
			}),
	});
	return { copy, segments, skills: [skill] };
}

export async function prepareSemanticCopy(input: PrepareCopyInput) {
	const adopted = await prepareSemanticManuscript(input);
	const analyzed = await analyzeAdoptedManuscript({ ...input, copy: adopted.copy });
	return { ...analyzed, skills: [...adopted.skills, ...analyzed.skills] };
}

export async function prepareSemanticCopyRevision({
	baseline: stored,
	range,
	replacement,
	instruction,
	...args
}: Omit<Parameters<typeof prepareSemanticCopy>[0], "request" | "edit"> & {
	baseline: CopyReviewBaseline;
	range: CopyRange;
	replacement?: string;
	instruction?: string;
}) {
	// N3 reviews the adopted text, including skipped rows. Mounted rows contribute their actual narration locks.
	const liveRows = new Map(stored.segments.map((segment) => [segment.id, segment]));
	const baseline: CopyReviewBaseline = stored.sourceSegments ? {
		copy: stored.copy, segments: stored.sourceSegments.map((source) => liveRows.get(source.id) ?? source),
	} : stored;
	const prior = baseline.copy;
	if (
		prior.skuId !== args.skuId ||
		args.copyRevision <= prior.revision ||
		!validCopyRange(prior.text, range)
	)
		throw new Error("修改范围或采用稿版本已改变，请重新定位。");
	if (
		args.criteriaRevision <=
		Math.max(
			...baseline.segments.map(({ criteriaRevision }) => criteriaRevision),
		)
	)
		throw new Error("查片条件修订已过期。");
	const touched = baseline.segments.find(
		(segment) =>
			segment.range.start <= range.start && segment.range.end >= range.end,
	);
	if (!touched || touched.timeline?.basis === "audio-aligned")
		throw new Error(
			touched
				? "这段已有配音对齐，改稿前需取得新的可靠时码。"
				: "请逐个指定文案段的改稿范围。",
		);
	let request: SemanticManuscriptRequest;
	if (replacement !== undefined) {
		request = {
			mode: "adopt",
			copy: applySemanticCopyReplacement({
				baseline,
				range,
				replacement,
				copyRevision: args.copyRevision,
			}),
		};
	} else {
		if (!instruction?.trim())
			throw new Error("请提供要替换的文案或精确的改稿要求。");
		request = {
			mode: "optimize",
			original: prior.text,
			retain: prior.retain,
			goal: instruction,
			request: instruction,
			range,
			priorVisualNeeds: prior.visualNeeds,
		};
	}
	const prepared = await prepareSemanticCopy({
		...args,
		request,
		edit: { baseline, range },
	});
	const revision = finalizeSemanticCopyRevision({
		baseline,
		range,
		copy: prepared.copy,
		segments: prepared.segments,
		criteriaRevision: args.criteriaRevision,
	});
	const previousIds = new Set(
		baseline.segments.flatMap(({ targets }) => targets.map(({ id }) => id)),
	);
	const currentTags = new Set(
		scopedPublishedClips(args).flatMap(({ tags, assetTags }) => [
			...tags,
			...(assetTags ?? []),
		]),
	);
	if (
		revision.segments.some(({ targets }) =>
			targets.some(
				({ id, tags }) =>
					!previousIds.has(id) && tags.some((tag) => !currentTags.has(tag)),
			),
		)
	)
		throw new Error("新画面目标引用了当前规格目录之外的标签。");
	return { ...revision, skills: prepared.skills };
}

export async function generateSemanticManuscript({
	request,
	model,
	signal,
	clips,
	prompt,
	product,
}: {
	request: CopyRequest & {
		range?: CopyRange;
		priorVisualNeeds?: SemanticCopy["visualNeeds"];
	};
	model: SemanticCopyModel;
	signal: AbortSignal;
	clips: AdClip[];
	prompt: string;
	product?: Parameters<typeof copyPrompt>[1]["product"];
}) {
	const { range, priorVisualNeeds, ...input } = request;
	if (input.mode === "optimize" && !input.original.trim())
		throw new Error("请提供要优化的原文。");
	if (
		range &&
		(input.mode !== "optimize" || !validCopyRange(input.original, range))
	)
		throw new Error("授权改稿范围无效。");
	const priorRanges = range
		? visualNeedRanges({ text: input.original, visualNeeds: priorVisualNeeds })
		: [];
	const observations = rankedByIntent(
		input.primarySellingPoint ?? input.goal,
		clips,
	)
		.slice(0, 16)
		.map(({ clip }) => ({
			clipId: clip.id,
			sourceName: clip.sourceName,
			fromSec: clip.sourceIn,
			toSec: clip.sourceOut,
			description: clip.label,
		}));
	const promptInput = range
		? {
				...input,
				range,
				originalSlice: input.original.slice(range.start, range.end),
			}
		: input;
	const raw = await model({
		prompt:
			`${prompt}\n${(product ? copyPrompt(promptInput, { product, observations }) :
				"本次为独立主题稿。只依据下列用户要求起稿，不添加商品、价格或实拍事实。若实际需要商品或主题不明确，用 evidenceGap 提出具体缺项。\n" + JSON.stringify({ ...promptInput, observations }))}` +
			(range
				? "\nrange 是授权范围，使用 JavaScript 字符索引和左闭右开。返回完整改后正文，范围外逐字保留。"
				: ""),
		outputSchema: copySchema,
		signal,
	}, "N2 广告文案");
	// Validate without transforming the quoted text. Leading spaces and line breaks belong to the manuscript.
	const parsed = copyResponse.safeParse(raw);
	if (!parsed.success)
		throw new Error("口播回包需要正文、依据缺口和画面要求三项，请重试。");
	const reply = parsed.data;
	if (reply.visualNeeds.some(({ line }) => !reply.text.includes(line)))
		throw new Error("实拍要求引用了采用稿之外的内容。");
	const adopted = checkedCopy(reply, input, {
		sellingPoints: product?.sellingPoints ?? "",
		clipIds: observations.map(({ clipId }) => clipId),
	});
	let retainedEnd = 0;
	for (const line of input.retain) {
		const start = adopted.text.indexOf(line, retainedEnd);
		if (start < 0) throw new Error("采用稿改变了指定保留句的顺序。");
		retainedEnd = start + line.length;
	}
	if (!range) return adopted;
	const prefix = input.original.slice(0, range.start);
	const suffix = input.original.slice(range.end);
	if (
		adopted.text.length < prefix.length + suffix.length ||
		!adopted.text.startsWith(prefix) ||
		!adopted.text.endsWith(suffix)
	)
		throw new Error("改稿超出了本次授权的原文范围。");
	const delta = adopted.text.length - input.original.length;
	const unchanged = (priorVisualNeeds ?? []).flatMap((need, index) => {
		const prior = priorRanges[index];
		if (prior.end <= range.start) return [{ ...need, range: prior }];
		if (prior.start >= range.end)
			return [
				{
					...need,
					range: { start: prior.start + delta, end: prior.end + delta },
				},
			];
		return [];
	});
	const changedText = adopted.text.slice(
		prefix.length,
		adopted.text.length - suffix.length,
	);
	const nextNeeds = (adopted.visualNeeds ?? []).flatMap((need) => {
		const start = changedText.indexOf(need.line);
		if (start < 0) return [];
		if (changedText.indexOf(need.line, start + 1) >= 0) return [need];
		return [
			{
				...need,
				range: {
					start: range.start + start,
					end: range.start + start + need.line.length,
				},
			},
		];
	});
	return { ...adopted, visualNeeds: [...unchanged, ...nextNeeds] };
}
