export type SpeechWord = { text: string; startSec: number; endSec: number };
type TextRange = { start: number; end: number };
type TimelineRange = { startSec: number; endSec: number };

export type NarrationCaptionPlacement = {
	range: TextRange;
	timing: "aligned" | "temporary" | "pending";
	timeline?: TimelineRange;
};

type Unit = { character: string; start: number; end: number };
type SpokenUnit = Unit & { wordIndex: number; first: boolean; last: boolean };
const lettersAndNumbers = /[\p{L}\p{N}]/u;
const han = /\p{Script=Han}/u;
const digits = "零一二三四五六七八九";

function cardinal(value: string) {
	if (value.startsWith("0") || value.length > 4) return "";
	const placeNames = ["千", "百", "十", ""].slice(-value.length);
	let pendingZero = false;
	let spoken = "";
	for (let index = 0; index < value.length; index++) {
		const digit = Number(value[index]);
		if (digit === 0) {
			pendingZero = true;
			continue;
		}
		if (pendingZero) spoken += "零";
		pendingZero = false;
		if (!(index === 0 && placeNames[index] === "十" && digit === 1)) spoken += digits[digit];
		spoken += placeNames[index];
	}
	return spoken;
}

function units(text: string, readNumbersAsCardinal = false): Unit[] {
	const result: Unit[] = [];
	const tokens = text.matchAll(/[0-9０-９]+|[^]/gu);
	for (const token of tokens) {
		const start = token.index;
		const end = start + token[0].length;
		let value = token[0].normalize("NFKC").toLowerCase();
		if (/^\d+$/.test(value)) {
			const numeric = readNumbersAsCardinal ? cardinal(value) : "";
			if (numeric) {
				for (const character of numeric) result.push({ character, start, end });
				continue;
			}
			for (let index = 0; index < value.length; index++) {
				result.push({ character: digits[Number(value[index])], start: start + index, end: start + index + 1 });
			}
			continue;
		}
		if (value === "." && /[0-9０-９]/.test(text[start - 1] ?? "") && /[0-9０-９]/.test(text[end] ?? "")) {
			value = "点";
		}
		for (const character of value) {
			if (lettersAndNumbers.test(character)) {
				result.push({ character: character === "两" ? "二" : character === "〇" ? "零" : character, start, end });
			}
		}
	}
	return result;
}

// Match only letters that use the same recognition index in every best monotonic alignment.
function unambiguousMatches(original: Unit[], spoken: SpokenUnit[]) {
	const matches = Array<number>(original.length).fill(-1);
	const n = original.length;
	const m = spoken.length;
	if (!n || !m) return matches;
	const band = Math.max(32, Math.abs(n - m) + 16);
	if (band > 128) return matches;
	const stride = 2 * band + 1;
	const infinity = 60_000;
	const forward = new Uint16Array((n + 1) * stride).fill(infinity);
	const backward = new Uint16Array(forward.length).fill(infinity);
	const offset = (i: number, j: number) => i * stride + j - i + band;
	function get(table: Uint16Array, i: number, j: number) {
		if (i < 0 || i > n || j < 0 || j > m || Math.abs(j - i) > band) return infinity;
		return table[offset(i, j)];
	}
	const equal = (i: number, j: number) => original[i]?.character === spoken[j]?.character;
	for (let i = 0; i <= n; i++) {
		for (let j = Math.max(0, i - band); j <= Math.min(m, i + band); j++) {
			forward[offset(i, j)] = i === 0 && j === 0 ? 0 : Math.min(
				get(forward, i - 1, j) + 1,
				get(forward, i, j - 1) + 1,
				equal(i - 1, j - 1) ? get(forward, i - 1, j - 1) : infinity,
			);
		}
	}
	for (let i = n; i >= 0; i--) {
		for (let j = Math.min(m, i + band); j >= Math.max(0, i - band); j--) {
			backward[offset(i, j)] = i === n && j === m ? 0 : Math.min(
				get(backward, i + 1, j) + 1,
				get(backward, i, j + 1) + 1,
				equal(i, j) ? get(backward, i + 1, j + 1) : infinity,
			);
		}
	}
	const distance = get(forward, n, m);
	// An optimum that reaches the band edge can hide extra alternatives outside the band.
	if (distance >= band) return matches;
	for (let i = 0; i < n; i++) {
		let candidate = -1;
		for (let j = Math.max(0, i - band); j <= Math.min(m, i + band); j++) {
			const before = get(forward, i, j);
			if (before + 1 + get(backward, i + 1, j) === distance) {
				candidate = -1;
				break;
			}
			if (!equal(i, j) || before + get(backward, i + 1, j + 1) !== distance) continue;
			if (candidate !== -1) {
				candidate = -1;
				break;
			}
			candidate = j;
		}
		matches[i] = candidate;
	}

	const exact = [...matches];
	for (let i = 2; i < exact.length - 2; i++) {
		const before = exact[i - 1];
		if (exact[i] !== -1 || before < 1 || exact[i - 2] !== before - 1 ||
			exact[i + 1] !== before + 2 || exact[i + 2] !== before + 3) continue;
		const recognized = spoken[before + 1];
		if (recognized.first && recognized.last && han.test(original[i].character) &&
			han.test(recognized.character) && recognized.character !== original[i].character) {
			// One isolated Chinese substitution bounded by four unique adjacent exact matches.
			matches[i] = before + 1;
		}
	}
	return matches;
}

function usableWords(words: SpeechWord[], durationSec: number) {
	const valid = words.map((word) => Number.isFinite(word.startSec) && Number.isFinite(word.endSec) &&
		word.startSec >= 0 && word.endSec >= word.startSec && word.endSec <= durationSec + 0.001);
	for (let i = 1; i < words.length; i++) {
		if (words[i].startSec < words[i - 1].endSec || words[i].startSec < words[i - 1].startSec) {
			valid[i - 1] = false;
			valid[i] = false;
		}
	}
	return valid;
}

function alignCards(
	original: Unit[], spoken: SpokenUnit[], words: SpeechWord[], ranges: TextRange[],
	valid: boolean[], durationSec: number,
) {
	const matches = unambiguousMatches(original, spoken);
	let cursor = 0;
	return ranges.map((range): NarrationCaptionPlacement => {
		const pending: NarrationCaptionPlacement = { range, timing: "pending" };
		while (cursor < original.length && original[cursor].start < range.start) cursor++;
		const firstIndex = cursor;
		while (cursor < original.length && original[cursor].end <= range.end) cursor++;
		if (cursor === firstIndex) return pending;
		const first = matches[firstIndex];
		const last = matches[cursor - 1];
		if (first === -1 || last - first !== cursor - firstIndex - 1 || !spoken[first].first || !spoken[last].last) {
			return pending;
		}
		for (let index = firstIndex; index < cursor; index++) {
			const match = matches[index];
			if (match !== first + index - firstIndex || !valid[spoken[match].wordIndex]) return pending;
		}
		const firstWord = words[spoken[first].wordIndex];
		const lastWord = words[spoken[last].wordIndex];
		// A collapsed interior timestamp does not supply either displayed boundary.
		if (firstWord.endSec === firstWord.startSec || lastWord.endSec === lastWord.startSec) return pending;
		const startSec = firstWord.startSec;
		const endSec = Math.min(durationSec, lastWord.endSec);
		return { range, timing: "aligned", timeline: { startSec, endSec } };
	});
}

export function alignNarrationCaptions({
	text, ranges, words, durationSec, priorAligned = [],
}: {
	text: string;
	ranges: TextRange[];
	words: SpeechWord[];
	durationSec: number;
	priorAligned?: NarrationCaptionPlacement[];
}) {
	const spoken = words.flatMap((word, wordIndex) => {
		const spokenUnits = units(word.text);
		return spokenUnits.map((unit, index): SpokenUnit => ({
			...unit, wordIndex, first: index === 0, last: index === spokenUnits.length - 1,
		}));
	});
	const valid = usableWords(words, durationSec);
	const placements = alignCards(units(text), spoken, words, ranges, valid, durationSec);
	if (/[0-9０-９]{2}/.test(text) && placements.some((placement) => placement.timing === "pending")) {
		const cardinalPlacements = alignCards(units(text, true), spoken, words, ranges, valid, durationSec);
		const cardinalCount = cardinalPlacements.filter((placement) => placement.timing === "aligned").length;
		const individualCount = placements.filter((placement) => placement.timing === "aligned").length;
		if (cardinalCount > individualCount) {
			placements.splice(0, placements.length, ...cardinalPlacements);
		}
	}

	const fixed = new Map(
		priorAligned.filter(({ timing }) => timing === "aligned").map((card) => [
			`${card.range.start}:${card.range.end}`, card,
		]),
	);
	let nextStart = durationSec;
	const rightLimits = placements.map(() => durationSec);
	for (let position = placements.length - 1; position >= 0; position--) {
		rightLimits[position] = nextStart;
		const { range } = placements[position];
		const prior = fixed.get(`${range.start}:${range.end}`);
		if (prior?.timeline) nextStart = prior.timeline.startSec;
	}
	let lastEnd = 0;
	for (const [position, card] of placements.entries()) {
		const prior = fixed.get(`${card.range.start}:${card.range.end}`);
		if (prior?.timeline) {
			placements[position] = prior;
			lastEnd = prior.timeline.endSec;
		} else if (card.timeline) {
			if (card.timeline.startSec < lastEnd || card.timeline.endSec > rightLimits[position]) {
				placements[position] = { range: card.range, timing: "pending" };
			} else lastEnd = card.timeline.endSec;
		}
	}

	let index = 0;
	while (index < placements.length) {
		if (placements[index].timeline) {
			index++;
			continue;
		}
		const startIndex = index;
		const startSec = placements[startIndex - 1]?.timeline?.endSec ?? 0;
		while (index < placements.length && !placements[index].timeline) index++;
		const limit = placements[index]?.timeline?.startSec ?? durationSec;
		const pending = placements.slice(startIndex, index);
		const lengths = pending.map(({ range }) => Math.max(1, units(text.slice(range.start, range.end)).length));
		const total = lengths.reduce((sum, length) => sum + length, 0);
		const duration = Math.min(limit - startSec, total / 6);
		const minCardDuration = 1 / 30;
		if (!Number.isFinite(duration) || lengths.some((length) => length / total * duration < minCardDuration)) continue;
		let used = 0;
		for (const [offset, placement] of pending.entries()) {
			const start = startSec + used / total * duration;
			used += lengths[offset];
			placement.timeline = { startSec: start, endSec: startSec + used / total * duration };
			placement.timing = "temporary";
		}
	}
	return placements;
}
