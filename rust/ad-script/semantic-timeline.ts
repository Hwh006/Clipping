import { exceedsEstimatedSeconds, playbackTick, roughCutDurationIssue } from "./semantic-window.mjs";
import {
	durationConflict,
	type DurationConstraint,
} from "./duration-constraint";
import {
	countSubtitleCharacters,
	SEMANTIC_CUT_FORMAT,
	validCopyRange,
	validateDistinctSemanticSources,
	validateSegmentSelection,
	validateSemanticArrangement,
	validateArrangementSegments,
	type ArrangedSegment,
	type CopyRange,
	type SegmentSelection,
	type SemanticArrangement,
	type SemanticSegment,
	type SubtitlePlacement,
	type TimelineWindow,
} from "./semantic-cut";

export interface SemanticTimelineInput extends Pick<
	SemanticArrangement,
	"projectId" | "taskId" | "revision" | "copy" | "sourceSegments"
> {
	segments: SemanticSegment[];
	selections: SegmentSelection[];
	durationConstraint?: DurationConstraint;
	hasNarration?: boolean;
	narrationEndSec?: number;
	audioAlignment?: {
		segmentId: string;
		timeline: TimelineWindow;
		subtitles: SubtitlePlacement[];
		pendingSubtitles?: CopyRange[];
	}[];
}

export interface SemanticCaptionPlan {
	segmentId: string;
	ranges: CopyRange[];
}

export function estimateSemanticSegmentSeconds(segment: SemanticSegment) {
	return segment.estimatedSeconds ?? countSubtitleCharacters(segment.text) / 6;
}

export class SemanticTimelineError extends Error {
	constructor(
		readonly code:
			| "SEARCH_INCOMPLETE"
			| "NO_USABLE_FOOTAGE"
			| "CAPTION_RANGE"
			| "NARRATION_ALIGNMENT_REQUIRED"
			| "DUPLICATE_PLAYBACK"
			| "WINDOW_CONFLICT"
			| "CUE_MISMATCH"
			| "FOOTAGE_GAP"
			| "DURATION_CONFLICT",
		message: string,
		readonly targetIds: string[] = [],
	) {
		super(message);
	}
}

export function semanticCaptionPlacements(
	segment: SemanticSegment, text: string, ranges: CopyRange[], segmentStart: number,
	outputWindow?: number, audioSubtitles?: SubtitlePlacement[],
): SubtitlePlacement[] {
	let offset = segment.range.start;
	let characters = 0;
	const count = countSubtitleCharacters(segment.text);
	const captionOffset = (position: number) => outputWindow === undefined ? position / 6 :
		(position === count ? outputWindow : position / count * outputWindow);
	const subtitles: SubtitlePlacement[] = ranges.map(
		(range, cardIndex) => {
			const length = countSubtitleCharacters(
				text.slice(range.start, range.end),
			);
			const timing = audioSubtitles?.[cardIndex];
			if (
				range.start !== offset ||
				range.end > segment.range.end ||
				!validCopyRange(text, range) ||
				length < 4 ||
				length > 18
			)
				throw new SemanticTimelineError(
					"CAPTION_RANGE",
					`文案段 ${segment.id} 的字幕须按顺序逐字覆盖，每卡 4–18 个计数字符。`,
				);
			if (
				audioSubtitles &&
				(timing?.range.start !== range.start ||
					timing.range.end !== range.end)
			)
				throw new SemanticTimelineError(
					"NARRATION_ALIGNMENT_REQUIRED",
					`文案段 ${segment.id} 的字幕与配音范围不匹配。`,
				);
			const startSec = segmentStart + captionOffset(characters);
			characters += length;
			offset = range.end;
			return {
				range,
				...(timing?.timing && { timing: timing.timing }),
				timeline: timing?.timeline ?? {
					startSec,
					endSec: segmentStart + captionOffset(characters),
				},
			};
		},
	);
	if (
		offset !== segment.range.end ||
		(audioSubtitles && audioSubtitles.length !== subtitles.length)
	)
		throw new SemanticTimelineError(
			"CAPTION_RANGE",
			`文案段 ${segment.id} 的字幕未连续覆盖原文。`,
		);
	return subtitles;
}

export function semanticTargetCueWindows(
	segment: SemanticSegment,
	subtitles: SubtitlePlacement[],
): ({ targetId: string } & TimelineWindow)[] {
	return segment.targets.flatMap(({ id, quote }) => {
		if (!quote) return [];
		const relative = segment.text.indexOf(quote);
		if (relative < 0 || segment.text.indexOf(quote, relative + 1) >= 0) return [];
		const start = segment.range.start + relative;
		const matching = subtitles.filter(({ range }) =>
			range.start < start + quote.length && range.end > start,
		);
		return matching.length ? [{
			targetId: id,
			startSec: matching[0].timeline.startSec,
			endSec: matching.at(-1)!.timeline.endSec,
		}] : [];
	});
}

export function validateSemanticCuePlacement(arrangement: SemanticArrangement) {
	for (const segment of arrangement.segments) {
		if (segment.selection.protocol === "v3.6.2" && segment.timeline.basis !== "audio-aligned") continue;
		for (const cue of semanticTargetCueWindows(segment, segment.subtitles)) {
			const covered = segment.selection.coverage.find(
				(item) => item.targetId === cue.targetId && item.status === "covered",
			);
			if (covered?.status !== "covered") continue;
			if (segment.pictures.some(({ pictureId, timeline }) =>
				covered.pictureIds.includes(pictureId) &&
				Math.min(timeline.endSec, cue.endSec) - Math.max(timeline.startSec, cue.startSec) > 1e-8,
			)) continue;
			throw new SemanticTimelineError(
				"CUE_MISMATCH",
				`文案段 ${segment.id} 声明已覆盖的画面未放到对应字幕 ${+cue.startSec.toFixed(3)}–${+cue.endSec.toFixed(3)} 秒，请重排或重查。`,
				[cue.targetId],
			);
		}
	}
}

export function validateContinuousSemanticFootage(arrangement: SemanticArrangement) {
	let previousEnd = 0;
	for (const segment of arrangement.segments) {
		if (segment.selection.protocol === "v3.6.2" && segment.selection.outputWindowSec === undefined) {
			previousEnd = segment.timeline.endSec;
			continue;
		}
		const aligned = segment.timeline.basis === "audio-aligned";
		if (aligned && segment.selection.outputWindowSec === undefined) {
			previousEnd = segment.timeline.endSec;
			continue;
		}
		const fail = (start: number, end: number) => {
			throw new SemanticTimelineError(
				"FOOTAGE_GAP",
				`文案段 ${segment.id} 在 ${+start.toFixed(3)}–${+end.toFixed(3)} 秒缺少连续画面，请补镜或重查。`,
				segment.targets.map(({ id }) => id),
			);
		};
		let cursor = aligned ? segment.timeline.startSec : previousEnd;
		for (const { timeline } of segment.pictures) {
			if (playbackTick(timeline.startSec) > playbackTick(cursor)) fail(cursor, timeline.startSec);
			cursor = timeline.endSec;
		}
		const estimate = segment.selection.outputWindowSec ?? estimateSemanticSegmentSeconds(segment);
		if (segment.selection.protocol === "v3.3" && segment.selection.mode === "generate") {
			if (playbackTick(cursor) < playbackTick(segment.timeline.endSec)) fail(cursor, segment.timeline.endSec);
			const adoptedSec = segment.selection.pictures.reduce((sum, { source }) => sum + (source.sourceOut - source.sourceIn), 0);
			if (segment.selection.outputWindowSec !== undefined && Math.abs(adoptedSec - estimate) > 1 / 120000)
				throw new SemanticTimelineError("WINDOW_CONFLICT", "采用画面与分配的交付时长不符，请重新核对原片区间。");
			const issue = roughCutDurationIssue(adoptedSec, estimate);
			if (issue) throw new SemanticTimelineError(issue.underBySec ? "FOOTAGE_GAP" : "WINDOW_CONFLICT",
				issue.detail, segment.targets.map(({ id }) => id));
		} else {
			const requiredEnd = Math.max(segment.timeline.endSec, segment.timeline.startSec + estimate);
			if (playbackTick(cursor) < playbackTick(requiredEnd)) fail(cursor, requiredEnd);
		}
		previousEnd = segment.timeline.endSec;
	}
}

export function validateSemanticReady(input: SemanticTimelineInput) {
	validateArrangementSegments(input.copy, input.segments, input.sourceSegments);
	if (input.selections.length !== input.segments.length)
		throw new SemanticTimelineError(
			"SEARCH_INCOMPLETE",
			"查片尚未覆盖全部文案段，请继续核对未完成段落。",
		);
	if (input.hasNarration && !input.audioAlignment)
		throw new SemanticTimelineError(
			"NARRATION_ALIGNMENT_REQUIRED",
			"已有配音缺少可靠的文案段和字幕对齐时码。",
		);
	const missing: { id: string; reason: string }[] = [];
	const incomplete: { id: string; reason: string }[] = [];
	let hasPictures = false;
	for (const [index, segment] of input.segments.entries()) {
		const selection = input.selections[index];
		validateSegmentSelection(selection, input, segment);
		hasPictures ||= selection.pictures.length > 0;
		for (const item of selection.coverage) {
			if (item.status === "pending" || item.status === "blocked")
				incomplete.push({
					id: item.targetId,
					reason: item.status === "blocked" ? item.detail : "尚未核对",
				});
			if (item.status === "missing")
				missing.push({ id: item.targetId, reason: item.detail });
		}
	}
	if (incomplete.length)
		throw new SemanticTimelineError(
			"SEARCH_INCOMPLETE",
			`素材查证尚未完成。${incomplete.map(({ reason }) => reason).join("；")}`,
			incomplete.map(({ id }) => id),
		);
	if (!hasPictures)
		throw new SemanticTimelineError(
			"NO_USABLE_FOOTAGE",
			`授权素材中没有可用画面。${missing.map(({ reason }) => reason).join("；")}`,
			missing.map(({ id }) => id),
		);
}

export function assembleSemanticTimeline(
	input: SemanticTimelineInput & { captions: SemanticCaptionPlan[] },
): SemanticArrangement {
	validateSemanticReady(input);
	validateDistinctSemanticSources(input.selections);
	const {
		projectId,
		taskId,
		revision,
		copy,
		captions,
		audioAlignment,
		durationConstraint,
	} = input;
	if (audioAlignment && audioAlignment.length !== input.segments.length)
		throw new SemanticTimelineError(
			"NARRATION_ALIGNMENT_REQUIRED",
			"文案段和配音时码数量不一致。",
		);
	if (captions.length !== input.segments.length)
		throw new SemanticTimelineError(
			"CAPTION_RANGE",
			"字幕分卡结果未覆盖全部文案段。",
		);
	let previousEnd = 0;
	const segments: ArrangedSegment[] = input.segments.map((segment, index) => {
		const selection = input.selections[index];
		const caption = captions[index];
		const aligned = audioAlignment?.[index];
		if (
			caption.segmentId !== segment.id ||
			(aligned && aligned.segmentId !== segment.id)
		)
			throw new SemanticTimelineError(
				"CAPTION_RANGE",
				`文案段 ${segment.id} 的字幕顺序或音轨归属不匹配。`,
			);
		const segmentStart = aligned?.timeline.startSec ?? previousEnd;
		const outputWindow = aligned ? undefined : selection.outputWindowSec ??
			(selection.protocol === "v3.6.2" ? selection.pictures.reduce((end, picture, i) =>
				(selection.pictureOffsets?.[i]?.startSec ?? end) + (picture.source.sourceOut - picture.source.sourceIn), 0) : undefined);
		const subtitles = aligned?.pendingSubtitles?.length
			? aligned.subtitles
			: semanticCaptionPlacements(segment, copy.text, caption.ranges,
				segmentStart, outputWindow, aligned?.subtitles);
		const estimatedSeconds = outputWindow ?? estimateSemanticSegmentSeconds(segment);
		const timeline: ArrangedSegment["timeline"] = aligned
			? { ...aligned.timeline, basis: "audio-aligned" }
			: {
					startSec: segmentStart,
					endSec: segmentStart + estimatedSeconds,
					basis: "estimated",
				};
		const latestPictureEnd = aligned?.timeline.endSec ?? Infinity;
		const proposed = selection.pictureOffsets;
		if (proposed && proposed.length !== selection.pictures.length)
			throw new SemanticTimelineError(
				"WINDOW_CONFLICT",
				`文案段 ${segment.id} 的画面位置未覆盖全部采用片段。`,
			);
		let pictureEnd = segmentStart;
		const pictures = selection.pictures.map((picture, pictureIndex) => {
			const placement = proposed?.[pictureIndex];
			const startSec = placement
				? segmentStart + placement.startSec
				: pictureEnd;
			const end =
				startSec + (picture.source.sourceOut - picture.source.sourceIn);
			if (
				(placement &&
					(placement.pictureId !== picture.id || !Number.isFinite(startSec))) ||
				startSec < pictureEnd - 1e-8 ||
				end > latestPictureEnd + 1e-8
			)
				throw new SemanticTimelineError(
					"WINDOW_CONFLICT",
					end > latestPictureEnd + 1e-8
						? `文案段 ${segment.id} 的画面超出${aligned ? "配音" : "估算"}时间窗 ${+(end - timeline.endSec).toFixed(3)} 秒，需放至 ${+end.toFixed(3)} 秒，当前窗结束于 ${+timeline.endSec.toFixed(3)} 秒。请核对选段后继续。`
						: `文案段 ${segment.id} 的画面位置无效或重叠。请核对选段后继续。`,
					picture.targetIds,
				);
			const actualStart = Math.max(pictureEnd, startSec);
			pictureEnd = Math.min(end, latestPictureEnd);
			return {
				pictureId: picture.id,
				timeline: { startSec: actualStart, endSec: pictureEnd },
			};
		});
		const estimatedRoughCut = !aligned && selection.protocol === "v3.3" && selection.mode === "generate";
		if (estimatedRoughCut && pictureEnd < timeline.endSec && !exceedsEstimatedSeconds(timeline.endSec, pictureEnd)) {
			// End on actual footage. Subsequent segments start at this same endpoint.
			timeline.endSec = pictureEnd;
		}
		const lastCaption = subtitles.at(-1);
		if (estimatedRoughCut && lastCaption && lastCaption.timeline.endSec > timeline.endSec &&
			!exceedsEstimatedSeconds(lastCaption.timeline.endSec, timeline.endSec)) {
			lastCaption.timeline.endSec = timeline.endSec;
		}
		if (subtitles.some((card) => card.timeline.endSec > timeline.endSec))
			throw new SemanticTimelineError(
				"WINDOW_CONFLICT",
				`文案段 ${segment.id} 的字幕无法放入提供的时间窗。`,
			);
		timeline.endSec = Math.max(timeline.endSec, pictureEnd);
		previousEnd = timeline.endSec;
		return { ...segment, timeline, selection, subtitles, pictures,
			...(aligned?.pendingSubtitles?.length && { pendingSubtitles: aligned.pendingSubtitles }) };
	});
	const conflict = durationConflict(
		[{ duration: Math.max(previousEnd, input.narrationEndSec ?? 0) }],
		durationConstraint,
	);
	if (conflict)
		throw new SemanticTimelineError(
			"DURATION_CONFLICT",
			conflict,
			segments.flatMap((segment) =>
				segment.targets
					.filter(({ level }) => level === "must")
					.map(({ id }) => id),
			),
		);
	const arrangement = {
		format: SEMANTIC_CUT_FORMAT,
		projectId,
		taskId,
		revision,
		copy,
		segments,
		continuousFootage: true,
		...(input.sourceSegments && { sourceSegments: input.sourceSegments }),
	} as const;
	validateSemanticArrangement(arrangement);
	validateContinuousSemanticFootage(arrangement);
	validateSemanticCuePlacement(arrangement);
	return arrangement;
}
