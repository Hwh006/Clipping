import type {
	AdClip,
	AdFocus,
	AdShot,
	AmendInput,
	DraftInput,
	DraftResult,
} from "./types";
import {
	contentTags,
	sharpnessDemo,
	requestsSharpness,
	leaf,
	rankedByIntent,
	groundShotTags,
	refreshShot,
	skuClips,
	words,
} from "./search";

const timeRange =
	/(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-~～—–至到]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)(?!\d)/gi;
export const requiredView = (value: string) =>
	value
		.match(/侧拍|俯拍|正拍|仰拍|特写|近景|全景|远景|中景/g)
		?.filter((v, i, all) => all.indexOf(v) === i)
		.join("、");
const keywordsOf = (value: string) =>
	value
		.split(/[,，、/|\s]+/)
		.map((s) => s.trim())
		.filter(Boolean);
function caption(value: string) {
	const chars = Array.from(value.trim().replace(/[，。；;！]+$/, ""));
	return [chars.slice(0, 12).join(""), chars.slice(12, 24).join("")]
		.filter(Boolean)
		.join("\n");
}
export function getFocus(input: DraftInput): {
	focus: AdFocus;
	focusSuggested: boolean;
} {
	const explicit =
		input.focus ||
		(/(?:偏|以|主要|侧重|重在)?外观展示/.test(input.query)
			? "外观展示"
			: /使用演示|操作演示/.test(input.query)
				? "使用演示"
				: undefined);
	return { focus: explicit || "使用演示", focusSuggested: !explicit };
}
function published(input: DraftInput) {
	return skuClips(input.catalog, input.productId, input.skuId);
}
export function parseShotLines(raw: string) {
	const matches = Array.from(raw.matchAll(timeRange));
	if (matches.length) {
		let previousEnd = 0;
		return matches.map((match, index) => {
			const start = Number(match[1]),
				end = Number(match[2]);
			if (Math.abs(start - previousEnd) > 0.001 || end <= start)
				throw new Error(
					"请从 0 秒起连续填写镜头区间，每镜结束时间须晚于开始时间。",
				);
			previousEnd = end;
			let body = raw
				.slice(match.index! + match[0].length, matches[index + 1]?.index)
				.trim()
				.replace(/^[|｜:：，,\s]+|[；;，,\s|｜]+$/g, "");
			body = body
				.replace(
					/(?:第[\d一二三四五六七八九十]+镜|镜头\s*\d+)\s*[:：]?\s*$/,
					"",
				)
				.trim();
			return { body, duration: end - start };
		});
	}
	const markers = Array.from(
		raw.matchAll(
			/(?:^|\n)\s*(?:第?[\d一二三四五六七八九十]+[.、．)）镜]|镜头\s*[\d一二三四五六七八九十]+)\s*[:：]?\s*/g,
		),
	);
	if (markers.length)
		return markers.map((mark, i) => ({
			body: raw
				.slice(mark.index! + mark[0].length, markers[i + 1]?.index)
				.trim(),
			duration: undefined as number | undefined,
		}));
	const lines: string[] = [];
	for (const line of raw
		.split(/\n+/)
		.map((s) => s.trim())
		.filter(Boolean)) {
		if (
			lines.length &&
			/^(主体|动作|景别|运镜|字幕|口播|标签|关键词|转场|时长)\s*[：:]/.test(
				line,
			)
		)
			lines[lines.length - 1] += " " + line;
		else lines.push(line);
	}
	return lines.map((body) => ({
		body,
		duration: undefined as number | undefined,
	}));
}
export function existingText(input: DraftInput) {
	if (input.existingScript?.trim()) return input.existingScript.trim();
	if (
		new RegExp(timeRange.source, "i").test(input.query) ||
		/(?:第[一二三\d]+镜|镜头\s*\d+)[\s:：]/.test(input.query)
	)
		return input.query;
	return "";
}
export function goalDuration(query: string) {
	return (
		Number(
			query.match(
				/(?:总时长|总长|整体|全片|时长|共计|总共|制作|剪一条|做一条|做一个|做个|生成)\s*(?:约|为)?\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/i,
			)?.[1] ||
				query.match(
					/(\d+(?:\.\d+)?)\s*(?:秒|s)(?:钟)?(?:的)?(?:短视频|广告|视频|成片)/i,
				)?.[1],
		) || undefined
	);
}
export function requestedSellingPoint(query: string) {
	const request = query.replace(
		/(?:不要|不用|无需|不必|别|不)\s*(?:主推|主打|突出|强调)[^，,。；;\n]*/g,
		"",
	);
	const primary = request.match(/(?:主推|主打)(?:卖点)?\s*(?:是|为)?\s*[：:]?\s*([^，,。；;\n]+)/)?.[1];
	const emphasis = request.match(/(?:突出|强调|卖点\s*(?=[是为：:]))\s*(?:是|为)?\s*[：:]?\s*([^，,。；;\n]+)/)?.[1];
	return (primary || emphasis)?.trim().replace(/^[「『“"]|[」』”"]$/g, "") || undefined;
}
export function requestedGoal(query: string) {
	const topic = query.match(/关于([^，,。；;\n]+?)(?:展示)?(?:的)?\s*\d+(?:\.\d+)?\s*(?:秒|s)(?:钟)?(?:的)?(?:短视频|广告|视频|成片)/i)?.[1];
	const stated = query.match(/(?:主旨|主题|展示)(?:是|为|[：:])?\s*([^，,。；;\n]+)/)?.[1];
	return requestedSellingPoint(query) || topic?.trim() || stated?.trim();
}
export function goalsFrom(input: DraftInput) {
	const product = input.catalog.products.find((p) => p.id === input.productId);
	let text = input.query
		.replace(product?.name ?? "\u0000", "")
		.replace(
			product?.skus.find((s) => s.id === input.skuId)?.name ?? "\u0000",
			"",
		);
	if (input.adoptedCopy) {
		const primary = text.match(/(?:主推(?:卖点)?|主旨|主题|主打|突出|卖点)[：:为是]?\s*([^，,。；;\n]+)/);
		if (primary) text = primary[1];
	}
	const marked = text.match(
		/(?:展示(?:卖点)?|侧重于|突出|主打|卖点(?:是|为|[：:])|内容(?:为|是|[：:]))\s*[：:]?\s*(.+)/,
	);
	if (marked) text = marked[1];
	const goals = text
		.replace(
			/(?:品牌(?:名)?(?:为|是|[：:])|效果(?:词|文案)?(?:为|是|[：:])|价格(?:为|是|[：:])|售价)\s*[^，,。；;、\s]+/g,
			"",
		)
		.replace(/\d+(?:\.\d+)?\s*(?:秒|s)(?:钟)?/gi, "")
		.split(/[，,。；;、\n]|以及|然后|最后/)
		.map((value) =>
			value
				.replace(
					/(?:做一条|做个|做一版|剪一条|请帮我|给我|制作|剪辑|短视频|广告片?|视频|开场用|使用演示|外观展示|优先|突出|主打|展示|强调|主要|结尾|用于|的效果)/g,
					"",
				)
				.replace(/^[用和的以做为\s]+|[的\s]+$/g, ""),
		)
		.filter(
			(value) => words(value).length > 0 && !/^\d+(?:\.\d+)?元$/.test(value),
		);
	if (
		!goals.length &&
		product?.sellingPoints &&
		!/待.*补充|待核对/.test(product.sellingPoints)
	)
		return product.sellingPoints
			.split(/[，,。；;、\n]/)
			.map((s) => s.trim())
			.filter(Boolean);
	return goals;
}
export function sellingPointCoverage(input: DraftInput) {
	const clips = published(input);
	const raw = existingText(input);
	const goals = raw
		? parseShotLines(raw).map((row) => {
				const { fields, free } = parseFields(row.body);
				return fields["画面"] || free || fields["动作"] || row.body;
			})
		: goalsFrom(input);
	return goals.map((goal) => ({
		goal,
		candidateCount: rankedByIntent(goal, clips).filter(
			(item) => item.score >= 0.999,
		).length,
	}));
}
export function statedClaims(query: string) {
	const brand = query.match(
		/品牌(?:名)?(?:为|是|[：:])\s*[「“"]?([^「」“”"，,。；;、\s]{1,24})/,
	)?.[1];
	const price = query.match(
		/(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*元)/,
	)?.[0];
	const effect = query.match(
		/效果(?:词|文案)?(?:为|是|[：:])\s*[「“"]?([^「」“”"，,。；;、\s]{1,30})/,
	)?.[1];
	return [brand, price, effect].filter((s): s is string => Boolean(s));
}
function noteFlags(clip: AdClip) {
	return clip.tags.filter((tag) => /未见|无可见|未确认|不明确|无法/.test(tag));
}
function focusWeight(clip: AdClip, focus: AdFocus) {
	const tag = clip.tags.join(" ");
	const action =
		focus === "使用演示"
			? /操作演示|动作开场|动作\//
			: /外观|部件|包装|细节|整体/;
	return (
		Number(action.test(tag)) * 3 +
		Number(/结果展示|操作结果/.test(tag)) +
		Number(clip.sourceOut - clip.sourceIn >= 2) * 2 -
		noteFlags(clip).length
	);
}
function fromEvidence(
	input: DraftInput,
	clip: AdClip | undefined,
	goal: string,
	index: number,
): AdShot {
	const product = input.catalog.products.find((p) => p.id === input.productId);
	const sections = ["开场", "卖点演示", "效果展示"];
	const tags = clip?.tags || [];
	const firstTag = (group: RegExp) =>
		leaf(tags.find((tag) => group.test(tag)) || "");
	const subject = firstTag(/^展示对象\//) || product?.name || "商品";
	const action =
		firstTag(/^操作演示\//) ||
		firstTag(/^动作\//) ||
		firstTag(/^操作阶段\//) ||
		goal ||
		"展示整体";
	const result = firstTag(/^(结果展示|操作结果)\//);
	const shotSize = firstTag(/^景别\//) || "近景";
	const evidenceLine = clip?.label
		.split(/[；;。]/)
		.find((line) => line && !/未能|无法|未见|未确认|不能确认/.test(line));
	const visual =
		evidenceLine?.replace(
			/，完整(?:呈现|展示|记录)(?:了)?(?:操作|动作|剪切)(?:的)?(?:过程|步骤)(?:及结果|和结果)?$/,
			"",
		) ||
		goal ||
		subject + " " + action;
	const subtitle = caption(
		result || (action !== "展示整体" ? action : subject),
	);
	// Search for the demonstrated action and object. Requiring every incidental label hides interchangeable takes.
	const actionTag = clip
		? contentTags(clip).find((t) => leaf(t) === action)
		: undefined;
	const objectTag = tags.find(
		(t) =>
			t.startsWith("展示对象/") && !(product?.name || "").includes(leaf(t)),
	);
	const resultTag = tags.find(
		(t) => /^(结果展示|操作结果)\//.test(t) && !noteFlags(clip!).includes(t),
	);
	const criteria = clip
		? [
				...new Set(
					[actionTag || contentTags(clip)[0], objectTag, resultTag].filter(
						(t): t is string => Boolean(t),
					),
				),
			]
		: [goal].filter(Boolean);
	if (goal && !criteria.includes(goal)) criteria.push(goal);
	const playable = clip
		? Math.floor((clip.sourceOut - clip.sourceIn + 0.00001) * 10) / 10
		: 3;
	const rounded = playable >= 1 ? Math.floor(playable) : playable;
	const duration = Math.max(0.1, Math.min(index === 0 ? 3 : 4, rounded));
	const displayName = product?.name || subject;
	const voiceover =
		index === 0 &&
		displayName.length <= Math.floor((duration - 0.5) * 5) &&
		displayName !== subtitle
			? displayName
			: "";
	return {
		id: crypto.randomUUID(),
		productId: input.productId,
		skuId: input.skuId,
		section: sections[Math.min(2, index)],
		duration,
		transition: duration >= 2 ? 0.5 : 0,
		visual,
		subject,
		action,
		shotSize,
		camera: "固定机位",
		subtitle,
		voiceover,
		keywords: subtitle.split("\n").slice(0, 1),
		tags: criteria,
		candidateIds: [],
		selectedIds: null,
		gap: "",
		evidenceVisual: clip ? visual : undefined,
	};
}
export function parseFields(line: string) {
	const fields: Record<string, string> = {};
	const re =
		/(画面|主体|动作|景别|运镜|字幕|口播|标签|关键词|转场|段落|时长)\s*[：:]/g;
	const marks = Array.from(line.matchAll(re));
	for (let i = 0; i < marks.length; i++) {
		const mark = marks[i];
		fields[mark[1]] = line
			.slice(mark.index! + mark[0].length, marks[i + 1]?.index)
			.replace(/^[\s|｜，,]+|[\s，,；;|｜]+$/g, "");
	}
	return {
		fields,
		free: line
			.slice(0, marks[0]?.index ?? line.length)
			.trim()
			.replace(/[，,；;|｜]+$/, ""),
	};
}
function bestForGoal(goal: string, clips: AdClip[]) {
	const ranked = rankedByIntent(goal, clips);
	return ranked[0]?.score >= 0.999 ? ranked[0].clip : undefined;
}
function existingShots(input: DraftInput, text: string, clips: AdClip[]) {
	return parseShotLines(text).map(({ body, duration }, i) => {
		const { fields, free } = parseFields(body);
		const visual = (
			fields["画面"] ||
			free ||
			[fields["主体"], fields["动作"]].filter(Boolean).join(" ")
		).trim();
		if (!visual) throw new Error("第 " + (i + 1) + " 镜缺少画面要求。");
		const shot = fromEvidence(input, bestForGoal(visual, clips), visual, i);
		const goalTags = fields["标签"]
			? fields["标签"].split(/[,，、|｜\s]+/).filter(Boolean)
			: [visual];
		const row: AdShot = {
			...shot,
			section: fields["段落"] || shot.section,
			visual,
			subject: fields["主体"] || shot.subject,
			action: fields["动作"] || visual,
			shotSize:
				fields["景别"] ||
				requiredView(visual)
					?.split("、")
					.find((v) => v.includes("景") || v === "特写") ||
				shot.shotSize,
			camera: fields["运镜"] || shot.camera,
			subtitle: fields["字幕"] ?? caption(visual),
			voiceover: fields["口播"] || "",
			tags: goalTags,
			keywords: fields["关键词"] ? keywordsOf(fields["关键词"]) : [],
			duration:
				duration ??
				(fields["时长"] ? Number.parseFloat(fields["时长"]) : shot.duration),
			transition: fields["转场"] ? Number.parseFloat(fields["转场"]) : 0,
			requiredView: requiredView(
				[visual, fields["景别"], fields["运镜"], fields["标签"]]
					.filter(Boolean)
					.join(" "),
			),
			evidenceVisual: visual,
		};
		return groundShotTags(row, input.catalog);
	});
}
export function draftLocal(input: DraftInput): DraftResult {
	if (!input.query.trim() && !input.existingScript?.trim())
		throw new Error("请输入广告需求或已有逐镜脚本。");
	if (
		!input.catalog.products.some(
			(p) =>
				p.id === input.productId && p.skus.some((s) => s.id === input.skuId),
		)
	)
		throw new Error("请先选定有效商品和规格。");
	const clips = published(input);
	const scope = getFocus(input);
	const existing = existingText(input);
	if (existing)
		return {
			...scope,
			method: "已有脚本整理（本地）",
			shots: existingShots(input, existing, clips),
			coverage: sellingPointCoverage(input),
		};
	const total = goalDuration(input.query);
	if (total && total > 600)
		throw new Error("本地分镜支持 10 分钟以内的广告，请缩短总时长。");
	const goals = goalsFrom(input);
	const productName =
		input.catalog.products.find((p) => p.id === input.productId)?.name || "";
	const productTerms = words(productName).filter((w) => w.length >= 2);
	const rank = (clip: AdClip) =>
		focusWeight(clip, scope.focus) +
		Number(
			clip.tags.some(
				(t) =>
					/^(展示对象|产品展示)\//.test(t) &&
					productTerms.some((word) => leaf(t).includes(word)),
			),
		) *
			5;
	const sharpness = scope.focus === "使用演示" && requestsSharpness(input.query);
	const ordered = clips
		.slice()
		.sort(
			(a, b) =>
				Number(sharpness && sharpnessDemo(b)) - Number(sharpness && sharpnessDemo(a)) ||
				rank(b) - rank(a) ||
				b.sourceOut - b.sourceIn - (a.sourceOut - a.sourceIn) ||
				a.id.localeCompare(b.id),
		);
	const shots = goals.map((goal, i) =>
		fromEvidence(input, bestForGoal(goal, ordered), goal, i),
	);
	const used = new Set(shots.map((s) => s.action));
	const target = Math.max(goals.length, total ? Math.ceil(total / 3.6) : 3);
	for (const clip of ordered) {
		if (
			shots.length >= target &&
			(!total || shots.reduce((sum, s) => sum + s.duration, 0) >= total)
		)
			break;
		if (sharpness && !sharpnessDemo(clip)) continue;
		const row = fromEvidence(input, clip, "", shots.length);
		const key = row.action;
		if (used.has(key)) continue;
		used.add(key);
		shots.push(row);
	}
	if (!shots.length) shots.push(fromEvidence(input, undefined, input.query, 0));
	if (total) {
		// Slot boundaries prefer whole seconds. Preserve a short observed source and a user-supplied fractional total.
		let remaining = total;
		for (const [i, shot] of shots.entries()) {
			const last = i === shots.length - 1;
			const count = shots.length - i - 1;
			const reserve =
				Math.min(
					1,
					Math.floor((total / shots.length) * 10) / 10 || total / shots.length,
				) * count;
			const usable = Math.max(0, remaining - reserve);
			shot.duration = last ? remaining : Math.min(shot.duration, usable);
			remaining = Math.round((remaining - shot.duration) * 1000) / 1000;
			if (shot.transition >= shot.duration) shot.transition = 0;
			if (
				Array.from(shot.voiceover).length >
				Math.floor((shot.duration - shot.transition) * 5)
			)
				shot.voiceover = "";
		}
	}
	shots[shots.length - 1].transition = 0;
	const claims = statedClaims(input.query);
	if (claims.length) {
		const last = shots[shots.length - 1],
			prior = shots[Math.max(0, shots.length - 2)];
		const price = claims.find((claim) => /[¥￥元]/.test(claim));
		const effectAndBrand = claims.filter((claim) => claim !== price);
		last.subtitle = [...effectAndBrand.slice(0, 1), price || effectAndBrand[1]]
			.filter(Boolean)
			.join("\n");
		last.keywords = last.subtitle.split("\n");
		if (price && effectAndBrand.length === 2) {
			if (prior === last) last.subtitle = claims.join("\n");
			else {
				prior.subtitle = effectAndBrand[1];
				prior.keywords = [effectAndBrand[1]];
			}
		}
	} else if (shots.length > 1) {
		const name = input.catalog.products.find(
			(p) => p.id === input.productId,
		)?.name;
		const last = shots[shots.length - 1];
		if (
			name &&
			Array.from(name).length <= 12 &&
			Array.from(last.subtitle.replace(/\n/g, "")).length <= 12 &&
			!shots.some((s) => s.subtitle.includes(name))
		)
			last.subtitle = name + "\n" + last.subtitle.replace(/\n/g, "");
	}
	return {
		...scope,
		method: "素材规则起草（本地）",
		coverage: sellingPointCoverage(input),
		shots: shots.map((row) => groundShotTags(row, input.catalog)),
	};
}
function numeric(value: string) {
	if (/^\d+$/.test(value)) return Number(value);
	const characters = "零一二三四五六七八九";
	if (value.includes("十")) {
		const [tens, ones] = value.split("十");
		return (
			(tens ? characters.indexOf(tens) : 1) * 10 +
			(ones ? characters.indexOf(ones) : 0)
		);
	}
	return characters.indexOf(value);
}
export function targetIndex(query: string, shots: AdShot[]) {
	const source = query.split(/移到|移至|放到|调到|挪到/)[0];
	const ord = source.match(
		/(?:第\s*([\d一二三四五六七八九十]+)\s*(?:个)?镜|镜头\s*([\d一二三四五六七八九十]+))/,
	);
	if (ord) return numeric(ord[1] || ord[2]) - 1;
	const seconds = source.match(/(?:第|在)?\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/i);
	if (seconds) {
		let end = 0;
		const t = Number(seconds[1]);
		return shots.findIndex((s) => {
			end += s.duration;
			return t < end;
		});
	}
	const prefix = query.split(/那一?镜|这(?:一)?镜|那(?:个)?镜头/)[0];
	if (prefix !== query) {
		const found = shots
			.map((s, i) => ({
				i,
				text: s.visual + s.tags.join(" ") + s.subject + s.action,
			}))
			.filter((s) => words(prefix).some((w) => s.text.includes(w)));
		if (found.length === 1) return found[0].i;
	}
	return -1;
}
export function amendLocal(input: AmendInput): {
	shots: AdShot[];
	method: string;
} {
	const { query, catalog } = input;
	const i = targetIndex(query, input.shots);
	if (i < 0 || i >= input.shots.length)
		throw new Error("请指出唯一镜头，例如「第 2 镜字幕改成 一剪成段」。");
	const shots = input.shots.slice();
	let row = { ...shots[i] };
	const move = query.match(
		/(?:移到|移至|放到|调到|挪到)\s*(?:第)?\s*([\d一二三四五六七八九十]+)\s*镜/,
	);
	if (move) {
		const to = numeric(move[1]) - 1;
		if (to < 0 || to >= shots.length) throw new Error("目标位置超出分镜范围。");
		shots.splice(i, 1);
		shots.splice(to, 0, row);
	} else {
		// A shot followed directly by “换成…” refers to its picture.
		const matchingSkus = catalog.products.find((product) => product.id === row.productId)?.skus.filter((sku) => query.includes(sku.name)) ?? [];
		const namesSku = matchingSkus.length > 0;
		if (namesSku && /改用|换成|换为|改成|改为|用.{0,10}规格/.test(query)) {
			if (matchingSkus.length !== 1) throw new Error("请明确该镜要采用的唯一规格。");
			row = { ...row, skuId: matchingSkus[0].id, chosenRange: undefined, selectedIds: null, candidateIds: [], search: undefined, tagRequirements: undefined, catalogTags: false };
			shots[i] = groundShotTags(row, catalog);
			return { shots, method: "更新指定镜头的规格" };
		}
		const instructionText = namesSku
			? query
			: query.replace(
					/(第\s*[\d一二三四五六七八九十]+\s*镜)(?:后半段|前半段|最后一段|第一段)?\s*(换成|换为)/,
					"$1画面换成",
				);
		const instruction = instructionText.match(
			/(字幕|口播|画面|主体|动作|景别|运镜|标签|关键词|时长|转场)\s*(?:请)?(?:改成|改为|换成|设为|替换为|调整为|设置为|[：:])\s*([\s\S]+)$/,
		);
		const view = query.match(
			/(?:改成|改为|换成)\s*(俯拍|侧拍|正拍|仰拍|特写|近景|全景)[。！]?$/,
		);
		if (instruction) {
			const [, field, raw] = instruction;
			const value = raw.trim().replace(/^[「『“"]|[」』”"]$/g, "");
			switch (field) {
				case "字幕":
					row.subtitle = value;
					row.keywords = row.keywords.filter((w) => value.includes(w));
					break;
				case "口播":
					row.voiceover = value;
					break;
				case "标签":
					row.tags = value.split(/[,，、|｜\s]+/).filter(Boolean);
					break;
				case "关键词":
					row.keywords = keywordsOf(value);
					break;
				case "时长":
					row.duration = Number.parseFloat(value);
					break;
				case "转场":
					row.transition = Number.parseFloat(value);
					break;
				case "景别":
					row.shotSize = value;
					row.requiredView = value;
					break;
				case "运镜":
					row.camera = value;
					row.requiredView = requiredView(value);
					break;
				case "主体":
					row.subject = value;
					row.visual = [value, row.action].join(" ");
					row.tags = [value];
					break;
				case "动作":
					row.action = value;
					row.visual = [row.subject, value].join(" ");
					row.tags = words(value);
					break;
				case "画面":
					row.visual = value;
					row.action = value;
					row.tags = words(value);
					row.requiredView = requiredView(value);
					break;
			}
		} else if (view) {
			row.camera = view[1];
			row.requiredView = view[1];
		} else
			throw new Error(
				"本地改稿支持指定镜头的字幕、口播、画面、标签、时长和顺序。复杂改稿可选 Codex Agent。",
			);
		if (row.tags !== shots[i].tags) {
			row.chosenRange = undefined;
			row.catalogTags = undefined;
			row.tagRequirements = undefined;
		}
		const copyOnly = instruction && ["字幕", "口播", "关键词", "转场"].includes(instruction[1]);
		shots[i] = copyOnly ? row : groundShotTags(row, catalog);
	}
	return { shots, method: "逐镜修改（本地）" };
}

/** Re-rank the operator's current rows, retaining identities and all explicit copy/choices. */
export function refocusStoryboard(input: {
	shots: AdShot[];
	catalog: DraftInput["catalog"];
	focus: AdFocus;
	existingScript?: string;
}): AdShot[] {
	const rows = input.shots.map((shot) => refreshShot(shot, input.catalog));
	if (input.existingScript?.trim()) return rows;
	const weight = (shot: AdShot) => {
		const descriptive = [shot.visual, shot.action, ...shot.tags].join(" ");
		const demo =
			/操作演示|剪切|剪开|切段|冲洗|擦拭|吸附|演示|回弹|动作开场|操作结果|结果展示/.test(
				descriptive,
			);
		const appearance =
			/外观|包装|整体|刀头|部件|细节|静态|陈列|外形|正面展示/.test(descriptive);
		const focusBias =
			input.focus === "使用演示"
				? Number(demo) * 3 - Number(appearance)
				: Number(appearance) * 3 - Number(demo);
		return focusBias + Number(shot.candidateIds.length > 0) * 0.2;
	};
	return rows.sort((a, b) => weight(b) - weight(a));
}
