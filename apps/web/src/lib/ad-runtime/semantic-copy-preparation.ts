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
import { rankedByIntent } from "../../../../../rust/ad-script/search";
import type { AdCatalog, AdClip } from "../../../../../rust/ad-script/types";
import type { runModel } from "./model-server";
import { analyzeSemanticCopy } from "./semantic-copy-analysis";
import { skillRegistry } from "./skills-server";

export type SemanticManuscriptRequest =
	| { mode: "adopt"; copy: Omit<SemanticCopy, "skuId" | "revision"> }
	| (CopyRequest & {
			range?: CopyRange;
			priorVisualNeeds?: SemanticCopy["visualNeeds"];
	  });

type Model = (request: Parameters<typeof runModel>[0]) => Promise<unknown>;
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

export async function prepareSemanticCopy({
	request,
	catalog,
	productId,
	skuId,
	copyRevision,
	criteriaRevision,
	trialClipIds,
	excludedAssetIds,
	shotRequests = [],
	signal,
	model,
	registry = skillRegistry(),
}: {
	request: SemanticManuscriptRequest;
	catalog: AdCatalog;
	productId: string;
	skuId: string;
	copyRevision: number;
	criteriaRevision: number;
	trialClipIds?: readonly string[];
	excludedAssetIds?: readonly string[];
	shotRequests?: SemanticCopyInput["shotRequests"];
	signal: AbortSignal;
	model: Model;
	registry?: Registry;
}) {
	signal.throwIfAborted();
	const product = catalog.products.find(
		(item) =>
			item.id === productId && (!item.status || item.status === "active"),
	);
	const sku = product?.skus.find((item) => item.id === skuId);
	if (!product || !sku) throw new Error("商品或规格已不可用，请重新选择。");
	if (
		!Number.isSafeInteger(copyRevision) ||
		copyRevision < 0 ||
		!Number.isSafeInteger(criteriaRevision) ||
		criteriaRevision < 0
	)
		throw new Error("采用稿及查片条件需要有效修订。");
	const excluded = new Set(excludedAssetIds);
	const scopedClips = catalog.clips.filter(
		(clip) =>
			clip.productId === productId &&
			clip.skuId === sku.id &&
			clip.outputKind === "clip_index" &&
			clip.publishRevision &&
			clip.sourceAssetId &&
			!excluded.has(clip.sourceAssetId),
	);
	const catalogTags = [
		...new Set(
			scopedClips.flatMap((clip) => [...clip.tags, ...(clip.assetTags ?? [])]),
		),
	];
	const sellingPoints = /待.*补充|待核对/.test(product.sellingPoints ?? "")
		? ""
		: (product.sellingPoints ?? "");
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
	const packaged = registry.activateDialogueSkill("storyboard", "v3.2");
	const { segments, skill } = await analyzeSemanticCopy({
		input: { copy, criteriaRevision, catalogTags, shotRequests },
		product: {
			name: product.name,
			skuId,
			skuName: sku.name,
			description: sku.description,
			sellingPoints,
		},
		skill: { ...packaged, name: "storyboard" },
		signal,
		model,
	});
	return { copy, segments, skills: [...skills, skill] };
}

async function generateSemanticManuscript({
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
	model: Model;
	signal: AbortSignal;
	clips: AdClip[];
	prompt: string;
	product: Parameters<typeof copyPrompt>[1]["product"];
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
			`${prompt}\n${copyPrompt(promptInput, { product, observations })}` +
			(range
				? "\nrange 是授权范围，使用 JavaScript 字符索引和左闭右开。返回完整改后正文，范围外逐字保留。"
				: ""),
		outputSchema: copySchema,
		signal,
	});
	// Validate without transforming the quoted text. Leading spaces and line breaks belong to the manuscript.
	const parsed = copyResponse.safeParse(raw);
	if (!parsed.success)
		throw new Error("口播回包需要正文、依据缺口和画面要求三项，请重试。");
	const reply = parsed.data;
	if (reply.visualNeeds.some(({ line }) => !reply.text.includes(line)))
		throw new Error("实拍要求引用了采用稿之外的内容。");
	const adopted = checkedCopy(reply, input, {
		sellingPoints: product.sellingPoints,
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
