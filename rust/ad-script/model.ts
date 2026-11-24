import {
	existingText,
	getFocus,
	goalDuration,
	parseShotLines,
	parseFields,
	sellingPointCoverage,
	statedClaims,
	targetIndex,
} from "./draft";
import { groundShotTags, rankedByIntent, requestsSharpness, sharpnessDemo, shotIssues, skuClips, words } from "./search";
import type { AdShot, AmendInput, DraftInput } from "./types";

const editableText = [
	"section",
	"subject",
	"action",
	"shotSize",
	"camera",
	"visual",
	"subtitle",
	"voiceover",
	"requiredView",
] as const;
const projection = {
	shotId: {
		type: "string",
		description: "新镜头为空串；改稿须给出当前镜头的原 ID",
	},
	...Object.fromEntries(editableText.map((key) => [key, { type: "string" }])),
	duration: { type: "number" },
	transition: { type: "number" },
	tags: { type: "array", items: { type: "string" } },
	keywords: { type: "array", items: { type: "string" } },
};
export const storyboardSchema = {
	type: "object",
	additionalProperties: false,
	required: ["focus", "rows"],
	properties: {
		focus: { type: "string", enum: ["使用演示", "外观展示"] },
		rows: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: Object.keys(projection),
				properties: projection,
			},
		},
	},
};
export function buildPrompt(input: DraftInput | AmendInput, amend: boolean) {
	const product = input.catalog.products.find((p) => p.id === input.productId)!;
	const sku = product.skus.find((s) => s.id === input.skuId)!;
	const scopes =
		amend && "shots" in input
			? [...new Set(input.shots.map((shot) => shot.skuId))]
			: [sku.id];
	const clips = scopes.flatMap((scope) =>
		skuClips(input.catalog, product.id, scope),
	);
	const ordered = rankedByIntent([input.query, input.adoptedCopy?.text, input.existingScript].filter(Boolean).join(" "), clips);
	// The model only sees text observations and tag labels, never local paths or media URLs.
	const seen = new Set<string>();
	const observations = ordered
		.flatMap(({ clip }) => {
			const key = clip.skuId + clip.tags.join("|") + clip.label;
			if (seen.has(key)) return [];
			seen.add(key);
			return [
				{
					规格: product.skus.find((option) => option.id === clip.skuId)?.name,
					tags: clip.tags,
					seen: clip.label,
					seconds: Math.round((clip.sourceOut - clip.sourceIn) * 1000) / 1000,
				},
			];
		})
		.slice(0, 64);
	const existing =
		amend && "shots" in input
			? input.shots.map((shot) => ({
					shotId: shot.id,
					规格: product.skus.find((option) => option.id === shot.skuId)?.name,
					...Object.fromEntries(
						editableText.map((key) => [key, shot[key] || ""]),
					),
					duration: shot.duration,
					transition: shot.transition,
					keywords: shot.keywords,
					tags: shot.tags,
				}))
			: undefined;
	const metadata = {
		product: product.name,
		sku: sku.name,
		sellingPoints: /待.*补充|待核对/.test(product.sellingPoints || "")
			? ""
			: product.sellingPoints,
		request: input.query,
		suppliedScript: input.existingScript,
		adoptedCopy: input.adoptedCopy?.text,
		copyVisualNeeds: input.adoptedCopy?.visualNeeds,
		focus: input.focus,
		existing,
		observations,
	};
	return [
		amend ? "本次模式：amend。" : "本次模式：draft。",
		"以下 JSON 是本次分镜任务的数据。request 是本次需求，素材记录是画面证据。",
		...(metadata.copyVisualNeeds?.length ? ["copyVisualNeeds 是口播中待画面印证的要求与查片线索，片段 ID 不代表已经采用。"] : []),
		JSON.stringify(metadata),
	].join("\n");
}
// Give the model a repair when it invents every demonstration despite available footage.
function verifySharpnessDemo(input: DraftInput, shots: AdShot[]) {
	const clips = skuClips(input.catalog, input.productId, input.skuId);
	const demonstrations = new Set(clips.filter(sharpnessDemo).map((clip) => clip.id));
	if (!demonstrations.size || shots.some((row) => row.candidateIds.some((id) => demonstrations.has(id)))) return;

	const product = input.catalog.products.find((item) => item.id === input.productId)!;
	const sku = product.skus.find((s) => s.id === input.skuId)!;
	const productTerms = new Set(words(product.name + " " + sku.name));
	const userCopy = input.adoptedCopy?.source === "compose" ? "" : input.adoptedCopy?.text ?? "";
	const explicit = words(input.query + " " + userCopy).filter((word) =>
		word.length > 1 && !productTerms.has(word) && !requestsSharpness(word)
		&& !/^(一条|一下|一个|项目|新建|关于|然后|帮我|演示|操作|使用|要求|希望|制作|视频)$/.test(word),
	);
	// Explicitly requested pictures can legitimately be missing, e.g. “剪纸” vs “沿纸面裁剪”.
	const requestedGap = shots.some((row) => {
		const picture = [row.visual, row.action, row.subject, ...(row.tagRequirements ?? [])].join(" ");
		return explicit.some((word) => picture.includes(word) ||
			(/^[剪切裁].+/.test(word) && picture.includes(word.slice(1))));
	});
	if (!requestedGap)
		throw new Error("当前规格有实际剪切片段。请从 observations 中选择可见的操作及对象，沿用原片段的正向描述及标签重写自拟演示。");
}

type UnknownRow = Record<string, unknown>;
function strings(value: unknown, max: number) {
	if (
		!Array.isArray(value) ||
		value.length > 30 ||
		!value.every((s) => typeof s === "string" && s.length <= max)
	)
		throw new Error("模型给出的标签或关键词无效。");
	return value as string[];
}
export function materializeModel(
	raw: unknown,
	input: DraftInput | AmendInput,
	amend: boolean,
) {
	const data = raw as { focus?: unknown; rows?: unknown };
	if (
		!data ||
		!Array.isArray(data.rows) ||
		!data.rows.length ||
		data.rows.length > 150 ||
		!["使用演示", "外观展示"].includes(String(data.focus))
	)
		throw new Error("模型未返回有效的分镜结构。");
	const old = new Map(
		("shots" in input ? input.shots : []).map((s) => [s.id, s]),
	);
	const used = new Set<string>();
	const shots: AdShot[] = data.rows.map((value, index) => {
		if (!value || typeof value !== "object")
			throw new Error("模型返回了无效的分镜。");
		const row = value as UnknownRow;
		if (
			editableText.some(
				(key) =>
					typeof row[key] !== "string" || (row[key] as string).length > 1500,
			) ||
			typeof row.duration !== "number" ||
			typeof row.transition !== "number"
		)
			throw new Error("第 " + (index + 1) + " 镜字段不完整。");
		const prior = old.get(String(row.shotId));
		if (amend && (!prior || used.has(prior.id)))
			throw new Error("模型改稿引用了无效或重复的镜头。");
		const id = prior?.id || crypto.randomUUID();
		used.add(id);
		const text = Object.fromEntries(
			editableText.map((key) => [key, (row[key] as string).trim()]),
		) as Pick<AdShot, (typeof editableText)[number]>;
		const tags = strings(row.tags, 120);
		const proposed: AdShot = {
			...text,
			id,
			productId: prior?.productId ?? input.productId,
			skuId: prior?.skuId ?? input.skuId,
			duration: row.duration,
			transition: row.transition,
			tags,
			requiredView: text.requiredView || undefined,
			keywords: strings(row.keywords, 30),
			candidateIds: [],
			selectedIds: prior?.selectedIds ?? null,
			chosenRange: prior && prior.visual === text.visual && prior.subject === text.subject &&
				prior.action === text.action && prior.camera === text.camera && prior.shotSize === text.shotSize &&
				(prior.requiredView ?? "") === text.requiredView && JSON.stringify(tags) === JSON.stringify(prior.tags)
				? prior.chosenRange : undefined,
			gap: "",
			evidenceVisual: text.visual,
			catalogTags:
				prior?.catalogTags &&
				JSON.stringify(tags) === JSON.stringify(prior.tags)
					? true
					: undefined,
			tagRequirements:
				JSON.stringify(tags) === JSON.stringify(prior?.tags)
					? prior?.tagRequirements
					: undefined,
		};
		if (!amend && existingText(input)) {
			const supplied = parseShotLines(existingText(input))[index];
			if (!supplied) throw new Error("模型增加了未要求的镜头。");
			const { fields, free } = parseFields(supplied.body);
			const keys = {
				画面: "visual",
				主体: "subject",
				动作: "action",
				景别: "shotSize",
				运镜: "camera",
				段落: "section",
				字幕: "subtitle",
				口播: "voiceover",
			} as const;
			for (const [name, key] of Object.entries(keys))
				if (fields[name] !== undefined) proposed[key] = fields[name];
			if (fields["标签"])
				proposed.tags = fields["标签"].split(/[,，、|｜\s]+/).filter(Boolean);
			if (fields["关键词"])
				proposed.keywords = fields["关键词"]
					.split(/[,，、|｜\s]+/)
					.filter(Boolean);
			if (fields["转场"])
				proposed.transition = Number.parseFloat(fields["转场"]);
			const explicitViews = [
				fields["景别"],
				...((fields["画面"] || free).match(
					/侧拍|俯拍|正拍|仰拍|特写|近景|全景|远景|中景/g,
				) || []),
			].filter(Boolean);
			if (explicitViews.length)
				proposed.requiredView = [...new Set(explicitViews)].join("、");
			proposed.evidenceVisual = proposed.visual;
		}
		const prices = (value: string): string[] =>
			value.match(/(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*元)/g) || [];
		const groundedPrices = prices(
			[
				input.query,
				input.existingScript,
				input.adoptedCopy?.text,
				input.catalog.products.find((p) => p.id === input.productId)
					?.sellingPoints,
				prior?.subtitle,
				prior?.voiceover,
			]
				.filter(Boolean)
				.join(" "),
		);
		if (
			prices(proposed.subtitle + " " + proposed.voiceover).some(
				(price) => !groundedPrices.includes(price),
			)
		)
			throw new Error("模型加入了需求和商品资料中未提供的价格。");
		const errors = shotIssues(proposed, { editableOnly: amend });
		if (errors.length)
			throw new Error("第 " + (index + 1) + " 镜：" + errors.join(" "));
		return groundShotTags(proposed, input.catalog);
	});
	if (amend && used.size !== old.size)
		throw new Error("模型改稿遗漏了现有镜头。");
	if (!amend) {
		const source = existingText(input);
		if (source) {
			const plan = parseShotLines(source);
			if (
				shots.length !== plan.length ||
				plan.some(
					(row, i) =>
						row.duration !== undefined &&
						Math.abs(shots[i].duration - row.duration) > 0.001,
				)
			)
				throw new Error("模型没有保留已有脚本的镜头数或指定时长。");
		}
		const goal = goalDuration(input.query);
		if (
			!input.adoptedCopy && goal &&
			Math.abs(shots.reduce((sum, s) => sum + s.duration, 0) - goal) > 0.01
		)
			throw new Error("模型分镜总时长与指定时长不一致。");
	}
	if (!amend && !existingText(input) && getFocus(input).focus === "使用演示" && requestsSharpness(input.query)) {
		verifySharpnessDemo(input, shots);
	}

	if (!amend) {
		const missing = statedClaims(input.query).filter(
			(claim) =>
				!shots.some((s) => s.subtitle.replace(/\n/g, "").includes(claim)),
		);
		if (missing.length)
			throw new Error(
				"模型未将明确要求的广告信息写入字幕：" + missing.join("、"),
			);
	}
	if (
		amend &&
		"shots" in input &&
		!/移到|调到|移至|放到|挪到|重排|顺序/.test(input.query)
	) {
		const target = targetIndex(input.query, input.shots);
		if (target >= 0 && target < input.shots.length) {
			if (shots.some((s, i) => s.id !== input.shots[i].id))
				throw new Error("定点修改改变了其他镜头顺序，请重试。");
			// Keep untouched rows byte-for-byte, even when the model rephrases their descriptions.
			for (let i = 0; i < shots.length; i++)
				if (i !== target) shots[i] = input.shots[i];
		}
	}
	const focus = getFocus(input);
	return {
		shots,
		focus: focus.focusSuggested
			? (data.focus as "使用演示" | "外观展示")
			: focus.focus,
		focusSuggested: focus.focusSuggested,
		method: "Codex Agent",
		coverage: amend ? undefined : sellingPointCoverage(input),
	};
}
