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
	const boundaries = [{ offset: 0, count: 0, breakCost: 0 }];
	let count = 0;
	for (const { segment: glyph, index } of glyphs.segment(text)) {
		const size = countSubtitleCharacters(glyph);
		if (!size) continue;
		if (count > 0) {
			const pause = /[，、。；：！？,.!?;:\s]/u.test(text[index - 1]);
			const breakCost = wordStarts.has(index) ? 5 : 30;
			boundaries.push({
				offset: index,
				count,
				breakCost: pause ? 0 : breakCost,
			});
		}
		count += size;
	}
	boundaries.push({ offset: text.length, count, breakCost: 0 });

	const options = new Map<string, { cards: string[]; ranges: CopyRange[] }>();
	for (const preferred of [6, 8, 10, 12, 15, 18]) {
		// Score complete paths from the end so each option covers the entire segment.
		const best = boundaries.map(() => ({ cost: Infinity, next: -1 }));
		const last = boundaries.length - 1;
		best[last].cost = 0;
		for (let start = last - 1; start >= 0; start--) {
			for (let end = start + 1; end <= last; end++) {
				const length = boundaries[end].count - boundaries[start].count;
				if (length > 18) break;
				if (length < 4) continue;
				const cost =
					(length - preferred) ** 2 +
					boundaries[end].breakCost +
					best[end].cost;
				if (cost < best[start].cost) best[start] = { cost, next: end };
			}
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
