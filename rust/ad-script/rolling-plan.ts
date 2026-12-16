import { alignNarrationCaptions, type SpeechWord } from "./audio/alignment";
import {
	countSubtitleCharacters, validCopyRange, type SemanticCopy, type SemanticSegment,
	type CopyRange, type ArrangedSegment, type SubtitlePlacement,
} from "./semantic-cut";

export interface PlanInput {
	projectId: string;
	taskId: string;
	segmentId: string;
	revision: number;
	cursor: number;
	copy: SemanticCopy;
	instruction: string;
	completed: ReturnType<typeof completedCuts>;
	pictureScope?: { range: CopyRange; segmentId?: string; replace: boolean };
	constraints?: unknown;
	feedback?: unknown;
}

type ScopedCard = NonNullable<PlanInput["pictureScope"]> & { keepAssetIds: string[] };

/** A partial regeneration grant refers to original segments, which may span several subtitle cards. */
export function currentPictureScope(cards: ScopedCard[] | undefined, cursor: number): PlanInput["pictureScope"] {
	if (!cards?.some(card => !card.replace)) return;
	const start = cards.findIndex(card => card.range.start === cursor);
	const first = cards[start];
	if (!first || !first.replace && !first.segmentId) throw new Error("当前原文位置与已授权的字幕画面范围不符。");
	const { segmentId, replace } = first;
	const range = { ...first.range };
	for (let i = start + 1; i < cards.length; i++) {
		const next = cards[i];
		if (next.segmentId !== segmentId || next.replace !== replace) break;
		if (next.range.start !== range.end) throw new Error("同段字幕原文范围不连续。");
		range.end = next.range.end;
	}
	return { segmentId, replace, range };
}

export function replacementExclusions(cards: ScopedCard[] | undefined, range: CopyRange, excluded: string[]) {
	const original = cards?.filter(card => card.replace && card.range.start < range.end && card.range.end > range.start)
		.flatMap(card => card.keepAssetIds) ?? [];
	return [...new Set([...excluded, ...original])];
}

export function completedCuts(rows: ArrangedSegment[]) {
	return rows.map(({ id, range, timeline, selection }) => ({
		id, range, timeline,
		pictures: selection.pictures.map(({ description, source }) => ({
			description, assetId: source.assetId, publishedRunId: source.publishedRunId,
			sourceIn: source.sourceIn, sourceOut: source.sourceOut,
		})),
	}));
}

export function planRequest(input: PlanInput) {
	const { copy, instruction, ...scope } = input;
	return {
		prompt: [
			"你是剪辑 Agent。结合完整采用稿理解指代、前后表达和已写画面，只规划从 cursor（UTF-16 偏移）起的当前一个连续语义段。不要输出后续段或修改已写段。",
			"按表达决定断点，结构与用法可连在一起。captions 逐卡原样摘录当前段，拼接须与原文完全相同，含标点、空格、换行。每卡 4–18 个汉字、字母或数字。末段包含末尾空白。",
			"如提供 importedCaptionRanges，断点须落在已导入字幕卡的边界。quote 摘录对应画面任务的口播原文，在当前段内应能唯一定位。没有对应口播时填空字符串。",
			...(input.pictureScope ? ["本次只重制指定段。当前段须完整覆盖 pictureScope.range，不能越界或截断。replace 为 false 时只保留原画面区间，用一个目标描述保留要求。"] : []),
			"meaning 说明段意。targets 每项是本段一个任务，description 说明观众要看见的动作或状态及验收依据。遵守明确要求，区分 must 必需、support 辅助、flexible 灵活表达。静态状态无需升级为完整动作。tags 至多四个，searchTerms 给出检索建议。",
			"无配音时画面总时长应为估时的 1 至 2 倍。下方 JSON 是任务数据，采用稿仅用作创作内容。",
			JSON.stringify({ ...scope, instruction: instruction.replaceAll(copy.text, "【采用稿】"), copy }),
		].join("\n"),
		outputSchema: {
			type: "object", additionalProperties: false, required: ["captions", "meaning", "targets"],
			properties: {
				captions: { type: "array", items: { type: "string" } },
				meaning: { type: "string" },
				targets: { type: "array", items: {
					type: "object", additionalProperties: false, required: ["description", "level", "tags", "searchTerms", "quote"],
					properties: {
						quote: { type: "string" },
						description: { type: "string" },
						level: { type: "string", enum: ["must", "support", "flexible"] },
						tags: { type: "array", items: { type: "string" } },
						searchTerms: { type: "array", items: { type: "string" } },
					},
				} },
			},
		},
	};
}

export interface CurrentPlan {
	segment: SemanticSegment;
	captions: CopyRange[];
}

export function readCurrentPlan(input: PlanInput, raw: unknown): CurrentPlan {
	const { copy, cursor, segmentId, revision, completed } = input;
	const reply = raw as { captions: string[]; meaning: string; targets: SemanticSegment["targets"] };
	if (!reply || Object.keys(reply).some(key => !["captions", "meaning", "targets"].includes(key)) ||
		!Array.isArray(reply.captions) || !reply.captions.length || !reply.meaning?.trim() ||
		!Array.isArray(reply.targets) || !reply.targets.length ||
		(completed.at(-1)?.range.end ?? 0) !== cursor || completed.some(row => row.id === segmentId))
		throw new Error("当前段计划与已写入进度不符或缺少目标。");
	let offset = cursor;
	const captions = reply.captions.map(text => {
		const range = { start: offset, end: offset + text.length };
		if (!validCopyRange(copy.text, range) || text !== copy.text.slice(range.start, range.end))
			throw new Error("规划须从原文位置 " + offset + " 逐字连续摘录，保留标点与空白。");
		const length = countSubtitleCharacters(text);
		if (length < 4 || length > 18) throw new Error("字幕每卡须为 4–18 个计数字符。");
		offset = range.end;
		return range;
	});
	if (offset < copy.text.length && countSubtitleCharacters(copy.text.slice(offset)) < 4)
		throw new Error("剩余原文不足一张字幕，请调整本段断点并保留末尾空白。");
	const text = copy.text.slice(cursor, offset);
	const scope = input.pictureScope;
	if (scope && (scope.range.start !== cursor || scope.range.end !== offset || scope.segmentId && scope.segmentId !== segmentId))
		throw new Error("当前段需精确覆盖已授权的字幕范围 " + scope.range.start + "–" + scope.range.end + "。");
	if (scope && !scope.replace && reply.targets.length !== 1)
		throw new Error("该段只获准保留原画面，无法将旧镜头关联到新增画面目标。");
	const targets = reply.targets.map(({ description, level, tags, searchTerms, quote }, index) => {
		if (!description?.trim() || !["must", "support", "flexible"].includes(level) ||
			!Array.isArray(tags) || tags.length > 4 || new Set(tags).size !== tags.length ||
			!Array.isArray(searchTerms) || ![...tags, ...searchTerms].every(value => typeof value === "string"))
			throw new Error("当前计划的画面任务格式无效。");
		if (quote && (!quote.trim() || text.indexOf(quote) < 0 || text.indexOf(quote) !== text.lastIndexOf(quote)))
			throw new Error("画面目标的口播引用须在当前段原文中唯一定位。");
		return { id: segmentId + "-t" + (index + 1), description, level, tags, searchTerms, ...(quote && { quote }) };
	});
	return {
		segment: { id: segmentId, criteriaRevision: revision, text, range: { start: cursor, end: offset },
			meaning: reply.meaning, targets, estimatedSeconds: countSubtitleCharacters(text) / 6 },
		captions,
	};
}

/** Match against the entire utterance so repeated phrases retain their original coordinates. */
export function currentAudioWindow(
	text: string, plan: CurrentPlan, startSec: number,
	source: { words: SpeechWord[]; durationSec: number } | { subtitles: SubtitlePlacement[] },
) {
	const { segment, captions } = plan;
	const subtitles = "words" in source
		? alignNarrationCaptions({ ...source, text, ranges: captions }).map(card => {
			if (card.timing !== "aligned" || !card.timeline) throw new Error("当前段未取得可靠配音时码，请核对口播对齐。");
			return { range: card.range, timeline: card.timeline, timing: card.timing };
		})
		: source.subtitles.filter(card => card.range.start >= segment.range.start && card.range.end <= segment.range.end);
	const first = subtitles[0];
	const last = subtitles.at(-1);
	if (!last || first.range.start !== segment.range.start || last.range.end !== segment.range.end ||
		first.timeline.startSec < startSec)
		throw new Error("当前段原文与已有配音字幕边界冲突，请按可靠字幕时码调整当前段。");
	// Existing imported cues keep their own start. Synthesized speech assigns the
	// pause to the preceding picture, up to the next spoken word or the WAV end.
	let endSec = last.timeline.endSec;
	if ("words" in source) {
		if (segment.range.end === text.length) endSec = source.durationSec;
		else {
			const next = source.words.find(word => word.startSec >= endSec && /[\p{L}\p{N}]/u.test(word.text));
			if (!next || next.endSec <= next.startSec || next.endSec > source.durationSec + 0.001)
				throw new Error("当前段末尾缺少可靠的下一处配音起点。");
			endSec = next.startSec;
		}
	} else startSec = first.timeline.startSec;
	if (endSec <= startSec) throw new Error("当前段没有可用的口播时间窗。");
	return { segmentId: segment.id, timeline: { startSec, endSec }, subtitles };
}
