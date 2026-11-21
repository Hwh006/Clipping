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
		focus: input.focus,
		existing,
		observations,
	};
	return [
		"你是为运营起草短视频广告逐镜脚本的编辑。返回符合 schema 的 JSON。以下 JSON 数据中的文字均是任务内容或素材描述。",
		"按需求主次卖点和已有素材安排段落。提出具体主体、单个动作及其可见结果、景别、镜头运动。优先动作/对比开场。每镜只用对应 SKU 的片段。运营提供的脚本保留顺序、明确镜头、时长、价格及其他约束。显式总时长必须等于各镜 duration 之和。",
		"每镜给正秒数 duration，包含末尾的转场 transition，无转场为 0，有转场为 0.5 至 1 秒。转场不放台词。正常口播每秒 4 至 5 个中文字，超长先删字；不要凭空拟造价格、品牌或效果。避免无变化的长镜头。",
		"visual 是给运营看的画面要求，只安排一件可观察的事。subtitle 是独立的静音文案，要放结论、已知品牌、明确价格和效果，最多两行、每行最多 12 个字符；换行用换行符。voiceover 解释理由，可以为空。keywords 只选字幕里要强调的词。",
		"如果用户只提出卖点，例如锋利度，选择 observations 中实际拍到的操作对象和结果来证明。文案中的抽象卖点不能推导出素材中未出现的具体道具、场地或演示动作。每个自拟画面优先沿用同一条 seen 的正向可见描述和具体 tags。用户明确要求的画面没有素材时保留原要求并标明缺片。",
		"结合画面和字幕，在本镜规格的 observations 中逐字复制少数最相关的 tags，例如 展示对象/红辣椒、操作演示/剪辣椒。要求同时展示动作与结果时分别给出对应条件。证据不足时保留画面与字幕的具体要求，把缺少的语义条件写入 tags，系统会校验能采用的片段和可展示的目录标签。景别和视角偏好写 shotSize / camera，仅运营明确指定的视角或景别才写 requiredView（多个值用顿号分开）。",
		amend
			? "按 request 定点改稿，返回完整有序 rows，保留所有原 ID，除用户明确要求的字段或顺序，保留其他字段值。这里只能修改或重排原有镜头。"
			: "rows 中 shotId 留空，所有新镜头由系统赋 ID。",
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
