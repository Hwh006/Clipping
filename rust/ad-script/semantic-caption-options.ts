import {
	countSubtitleCharacters,
	type CopyRange,
	type SemanticSegment,
} from "./semantic-cut";
import { SemanticTimelineError } from "./semantic-timeline";

const glyphs = new Intl.Segmenter("zh", { granularity: "grapheme" });
const words = new Intl.Segmenter("zh", { granularity: "word" });

export function semanticCaptionOptions(segment: SemanticSegment) {
	const { text, range } = segment;
	const wordStarts = new Set(
		Array.from(words.segment(text), ({ index }) => index),
	);
	const boundaries = [{ offset: 0, count: 0, breakCost: 0, lineBreak: false }];
	let count = 0;
	let previousGlyphEnd = 0;
	for (const { segment: glyph, index } of glyphs.segment(text)) {
		const size = countSubtitleCharacters(glyph);
		if (!size) continue;
		if (count > 0) {
			const preceding = text[index - 1];
			const lineBreak = /[\r\n]/.test(text.slice(previousGlyphEnd, index));
			const pause = /[，、。；：！？,.!?;:\s]/u.test(preceding);
			const following = text.slice(index, index + 3);
			const startsClause = /^(?:就|才|所以|因此|但是|然后|于是)/u.test(following);
			const breakCost = wordStarts.has(index) ? (startsClause ? 0 : 5) : 30;
			const connectsToNext = /[和与或把被给就才都也不的]/u.test(preceding);
			const connectsToPrevious = /^(?:的|地|得|了|着|多了|一点|一下|一些)/u.test(following);
			boundaries.push({
				offset: index,
				count,
				breakCost: lineBreak || pause ? 0
					: breakCost + (connectsToNext || connectsToPrevious ? 28 : 0),
				lineBreak,
			});
		}
		count += size;
		previousGlyphEnd = index + glyph.length;
	}
	boundaries.push({ offset: text.length, count, breakCost: 0, lineBreak: false });
	const lineCounts = [0, ...boundaries.filter(({ lineBreak }) => lineBreak).map(({ count }) => count), count];
	const keepLineBreaks = lineCounts.slice(1).every((end, index) => end - lineCounts[index] >= 4);

	const options = new Map<string, { cards: string[]; ranges: CopyRange[] }>();
	for (const preferred of [6, 8, 10, 12, 15, 18]) {
		// Score complete paths from the end so each option covers the entire segment.
		const best = boundaries.map(() => ({ cost: Infinity, next: -1 }));
		const last = boundaries.length - 1;
		best[last].cost = 0;
		let latestEnd = last;
		for (let start = last - 1; start >= 0; start--) {
			for (let end = start + 1; end <= latestEnd; end++) {
				const length = boundaries[end].count - boundaries[start].count;
				if (length > 18) break;
				if (length < 4) continue;
				const cost =
					(length - preferred) ** 2 +
					boundaries[end].breakCost +
					best[end].cost;
				if (cost < best[start].cost) best[start] = { cost, next: end };
			}
			if (keepLineBreaks && boundaries[start].lineBreak) latestEnd = start;
		}
		if (best[0].next < 0) break;
		const ranges: CopyRange[] = [];
		for (let start = 0; start < last; start = best[start].next) {
			ranges.push({
				start: range.start + boundaries[start].offset,
				end: range.start + boundaries[best[start].next].offset,
			});
		}
		const key = ranges.map(({ end }) => end).join(",");
		if (options.has(key)) continue;
		options.set(key, {
			ranges,
			cards: ranges.map(({ start, end }) =>
				text.slice(start - range.start, end - range.start),
			),
		});
	}
	if (!options.size)
		throw new SemanticTimelineError(
			"CAPTION_RANGE",
			`文案段 ${segment.id} 无法分成每卡 4–18 个计数字符，请核对采用稿分段。`,
		);
	return [...options.values()];
}
