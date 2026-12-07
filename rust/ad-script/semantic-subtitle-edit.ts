import {
	semanticSubtitleText,
	type CopyRange,
	type SemanticArrangement,
	type SubtitlePlacement,
} from "./semantic-cut";
import type { SemanticEditRequest } from "./semantic-edit-request";

type SubtitleRequest = Extract<SemanticEditRequest, { kind: "subtitle" }>;

export function arrangeSubtitleEdit({
	baseline, request, segmentId, range,
}: {
	baseline: SemanticArrangement;
	request: SubtitleRequest;
	segmentId: string;
	range?: CopyRange;
}): SemanticArrangement {
	const segment = baseline.segments.find(({ id }) => id === segmentId);
	if (!segment?.subtitles.length) throw new Error("所选文案段没有可修改的字幕。");
	const { target, replacement } = request;
	const cards = segment.subtitles;
	let subtitles: SubtitlePlacement[] = [{
		range: segment.range,
		text: replacement,
		timeline: { startSec: cards[0].timeline.startSec, endSec: cards.at(-1)!.timeline.endSec },
	}];
	if ("original" in target) {
		const card = range && cards.find((item) => item.range.start === range.start && item.range.end === range.end);
		if (!card) throw new Error("所选字幕已变化，请重新定位。");
		const text = semanticSubtitleText(baseline.copy, card);
		const start = text.indexOf(target.original);
		if (start < 0 || start !== text.lastIndexOf(target.original))
			throw new Error("所选字幕中的文字已变化或有重复，请重新定位。");
		const updated = text.slice(0, start) + replacement + text.slice(start + target.original.length);
		subtitles = cards.map((item) => item === card ? { ...item, text: updated } : item);
	}
	return {
		...baseline,
		revision: baseline.revision + 1,
		segments: baseline.segments.map((row) => row.id === segmentId ? { ...row, subtitles } : row),
	};
}
