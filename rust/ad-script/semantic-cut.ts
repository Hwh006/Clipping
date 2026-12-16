import type { AdoptedCopy, CopyVisualNeed } from "./copy";
import type { ChosenRange, SelectionFrame } from "./types";
import { frameMatchesSourceWindow, framePlaybackRole, roughCutDurationIssue, samePlaybackInterval, sameOriginalSource, sourceWindowsOverlap } from "./semantic-window.mjs";

export const SEMANTIC_CUT_FORMAT = "semantic-cut-v1";

/** Left-closed, right-open UTF-16 offsets into the exact adopted manuscript. */
export interface CopyRange {
	start: number;
	end: number;
}

export interface SemanticCopy extends Omit<
	AdoptedCopy,
	"layout" | "visualNeeds"
> {
	skuId: string;
	revision: number;
	visualNeeds?: (CopyVisualNeed & { range?: CopyRange })[];
}

export interface PictureTarget {
	id: string;
	description: string;
	level: "must" | "support" | "flexible";
	tags: string[];
	searchTerms?: string[];
	userCriteriaRevision?: number;
	/** Verbatim, uniquely located text inside its semantic segment. */
	quote?: string;
	visualNeedIndices?: number[];
}

export interface SemanticSegment {
	id: string;
	criteriaRevision: number;
	text: string;
	range: CopyRange;
	meaning: string;
	targets: PictureTarget[];
	searchClues?: import("./task-continuation").SearchClue[];
	contextSegmentIds?: string[];
	estimatedSeconds?: number;
}

/** Times in seconds relative to the edited timeline. Source ranges stay relative to the original. */
export interface TimelineWindow {
	startSec: number;
	endSec: number;
}

export interface VerifiedPicture {
	/** Pre-versioned proof retained unchanged beside a newly reviewed replacement. */
	retainedLegacyProof?: true;
	sourceDurationSec?: number;
	id: string;
	source: ChosenRange & { sourceName: string };
	description: string;
	reason: string;
	targetIds: string[];
	evidence: SelectionFrame[];
	/** Each target keeps its own observation even when the timeline plays this cut once. */
	targetEvidence?: { targetId: string; description: string; reason: string; evidence: SelectionFrame[] }[];
}

export type TargetCoverage = { targetId: string } & (
	| { status: "covered"; pictureIds: string[] }
	| { status: "missing"; detail: string }
	| { status: "omitted"; detail: string }
	| { status: "partial"; pictureIds: string[]; detail: string }
	| { status: "blocked"; code: string; detail: string }
	| { status: "pending" }
);

interface N3QueryRevision {
	skill: "storyboard"; version: string; priorQueryId: string; priorTerms: string[]; proposedTerms: string[];
	projectId: string; taskId: string; copyRevision: number; segmentId: string; targetId: string;
	criteriaRevision: number; skuId: string; publishRevision: string; tags: string[];
}

export interface SegmentSelection {
	/** Exact production window assigned by the host before this selection. */
	outputWindowSec?: number;
	protocol?: "v3.3" | "v3.6.2";
	productFactsKey?: string;
	skuId?: string;
	mode?: "generate" | "adjust";
	searches?: {
		targetId: string; queryId: string; publishRevision: string; terms: string[];
		tags?: string[];
		n3Revision?: N3QueryRevision;
		excluded?: { assetId: string; segmentId: string; code: string }[];
		candidates: { assetId: string; publishedRunId: string; ranges: { rangeId: string; ranking?: unknown;
			sourceIn?: number; sourceOut?: number; description?: string }[] }[];
	}[];
	frameReads?: ({
		targetId: string; queryId: string; assetId: string; publishedRunId: string; rangeId: string;
		sourceIn: number; sourceOut: number; description: string;
		requestedTimes: number[]; frames: Pick<SelectionFrame, "id" | "requestedAtSec" | "frameAtSec">[]; missingTimes: number[]; error?: string;
	} & ({ selectionReason: string } | { direction: "before" | "after"; reason: string }))[];
	frameRefs?: (SelectionFrame & { supplement?: boolean })[];
	placementIssue?: NonNullable<ReturnType<typeof roughCutDurationIssue>>;
	/** Last completely checked cut retained while a timing correction is still in progress. */
	placementBaseline?: Pick<SegmentSelection, "pictures" | "coverage" | "pictureOffsets">;
	projectId: string;
	taskId: string;
	copyRevision: number;
	segmentId: string;
	criteriaRevision: number;
	/** Search-wide publication identity, including searches without an accepted picture. */
	publishRevision?: string;
	pictures: VerifiedPicture[];
	/** Proposed start times relative to the semantic segment, in picture order. */
	pictureOffsets?: { pictureId: string; startSec: number }[];
	coverage: TargetCoverage[];
	/** Positions from unfinished checks. Evidence must be read again before adoption. */
	resume?: { targetId: string; n3Review?: N3QueryRevision; queryId?: string; assetId?: string; times?: number[]; framesRead?: boolean; nextCheck?: string;
		placement?: NonNullable<ReturnType<typeof roughCutDurationIssue>> & { priorStatus: "covered" | "partial";
			ranges: { assetId: string; sourceIn: number; sourceOut: number; evidenceIds: number[]; description: string;
				publishedRunId?: string; reason?: string; startOffsetSec?: number | null; queryId?: string }[] };
	}[];
}

export type UsedSemanticSource = Pick<
	ChosenRange,
	"assetId" | "sourceFingerprint" | "sourceIn" | "sourceOut"
> & { segmentId: string };

export function usedSemanticSources(
	selections: readonly SegmentSelection[],
	exceptSegmentId?: string,
): UsedSemanticSource[] {
	return selections
		.filter(({ segmentId }) => segmentId !== exceptSegmentId)
		.flatMap(({ segmentId, pictures }) =>
			pictures.map(({ source: { assetId, sourceFingerprint, sourceIn, sourceOut } }) => ({
				segmentId, assetId, sourceFingerprint, sourceIn, sourceOut,
			})),
		);
}

export function validateDistinctSemanticSources(selections: readonly SegmentSelection[]) {
	// Cross-segment reuse in rolling work is assessed against the real timeline by the main agent.
	selections = selections.filter(item => item.protocol !== "v3.6.2");
	const inspected: UsedSemanticSource[] = [];
	const wholeSource = selections.some((item) => item.protocol === "v3.3" && item.mode === "generate");
	for (const source of usedSemanticSources(selections)) {
		const conflict = inspected.find(
			(prior) => prior.segmentId !== source.segmentId && (wholeSource ? sameOriginalSource(prior, source) : sourceWindowsOverlap(prior, source)),
		);
		if (conflict)
			throw new Error(`文案段 ${source.segmentId} 与 ${conflict.segmentId} 重用了同一原片，请另选片段。`);
		inspected.push(source);
	}
}

export interface SubtitlePlacement {
	/** Explicit editor text. Omit to render the original manuscript range. */
	text?: string;
	timing?: "aligned" | "temporary";
	range: CopyRange;
	timeline: TimelineWindow;
}

export function semanticSubtitleText(copy: SemanticCopy, card: SubtitlePlacement) {
	return card.text ?? copy.text.slice(card.range.start, card.range.end);
}

export function countSubtitleCharacters(text: string): number {
	return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

export interface ArrangedSegment extends SemanticSegment {
	timeline: TimelineWindow & { basis: "estimated" | "audio-aligned" };
	subtitles: SubtitlePlacement[];
	pendingSubtitles?: CopyRange[];
	selection: SegmentSelection;
	pictures: { pictureId: string; timeline: TimelineWindow }[];
}

export interface SemanticArrangement {
	mediaTaskId?: string;
	format: typeof SEMANTIC_CUT_FORMAT;
	projectId: string;
	taskId: string;
	revision: number;
	copy: SemanticCopy;
	segments: ArrangedSegment[];
	/** Full adopted manuscript map for a partial work track or a user-authorized omission. */
	sourceSegments?: SemanticSegment[];
	continuousFootage?: true;
}

export interface SemanticVideoVersion<Snapshot> {
	format: typeof SEMANTIC_CUT_FORMAT;
	number: number;
	operationId: string;
	sceneId: string;
	revision: string;
	createdAt: number;
	arrangement: SemanticArrangement;
	snapshot: Snapshot;
	segmentElements: {
		segmentId: string;
		pictures: {
			pictureId: string;
			elementId: string;
			source: ChosenRange;
			timeline: TimelineWindow;
		}[];
		subtitles: (SubtitlePlacement & { elementId: string })[];
	}[];
	sourceVersionNumber?: number;
}

export function validCopyRange(
	text: string,
	{ start, end }: CopyRange,
): boolean {
	return (
		Number.isSafeInteger(start) &&
		Number.isSafeInteger(end) &&
		start >= 0 &&
		end > start &&
		end <= text.length &&
		!splitsSurrogate(text, start) &&
		!splitsSurrogate(text, end)
	);
}

function splitsSurrogate(text: string, offset: number): boolean {
	const a = text.charCodeAt(offset - 1);
	const b = text.charCodeAt(offset);
	return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff;
}

export function validateSemanticSegments(
	copy: SemanticCopy,
	segments: SemanticSegment[],
) {
	if (
		!copy.skuId ||
		!Number.isSafeInteger(copy.revision) ||
		copy.revision < 0 ||
		!copy.text.trim() ||
		!segments.length
	)
		throw new Error("缺少有效采用稿、修订或文案段。");
	const earlier = new Set<string>();
	let end = 0;
	for (const segment of segments) {
		if (
			!segment.id ||
			earlier.has(segment.id) ||
			!Number.isSafeInteger(segment.criteriaRevision) ||
			segment.criteriaRevision < 0 ||
			segment.range.start !== end ||
			!validCopyRange(copy.text, segment.range) ||
			copy.text.slice(segment.range.start, segment.range.end) !==
				segment.text ||
			!segment.text.trim() ||
			!segment.meaning.trim() ||
			!segment.targets.length ||
			segment.contextSegmentIds?.some((id) => !earlier.has(id))
		)
			throw new Error(`文案段 ${segment.id} 的原文范围、段意或指代关系无效。`);
		const targets = new Set<string>();
		for (const target of segment.targets) {
			if (
				!target.id ||
				targets.has(target.id) ||
				!target.description.trim() ||
				!["must", "support", "flexible"].includes(target.level) ||
				target.tags.length > 4 ||
				new Set(target.tags).size !== target.tags.length
			)
				throw new Error(`文案段 ${segment.id} 的画面要求无效。`);
			targets.add(target.id);
		}
		earlier.add(segment.id);
		end = segment.range.end;
	}
	if (end !== copy.text.length)
		throw new Error("文案段未按顺序完整覆盖采用稿。");
}

export function validateSegmentSelection(
	selection: SegmentSelection,
	context: Pick<SemanticArrangement, "projectId" | "taskId" | "copy">,
	segment: SemanticSegment,
) {
	if (
		(selection.outputWindowSec !== undefined && (selection.mode !== "generate" || !Number.isFinite(selection.outputWindowSec) || selection.outputWindowSec <= 0)) ||
		selection.projectId !== context.projectId ||
		selection.taskId !== context.taskId ||
		selection.copyRevision !== context.copy.revision ||
		selection.segmentId !== segment.id ||
		selection.criteriaRevision !== segment.criteriaRevision ||
		(selection.protocol && selection.skuId !== context.copy.skuId)
	)
		throw new Error(
			"查片回执与当前项目、任务、采用稿修订、文案段或查片条件修订不符。",
		);
	const targets = new Map(segment.targets.map((target) => [target.id, target]));
	const pictures = new Map<string, VerifiedPicture>();
	for (const picture of selection.pictures) {
		const { source } = picture;
		const rolling = selection.protocol === "v3.6.2";
		const classified = (rolling && !picture.retainedLegacyProof) || selection.protocol === "v3.3" || picture.sourceDurationSec !== undefined;
		if (
			!picture.id ||
			pictures.has(picture.id) ||
			!picture.description.trim() ||
			!picture.reason.trim() ||
			!source.assetId ||
			!source.clipId ||
			!source.sourceName ||
			!source.sourceFingerprint ||
			!source.publishedRunId ||
			source.skuId !== context.copy.skuId ||
			!validWindow({ startSec: source.sourceIn, endSec: source.sourceOut }) ||
			!picture.targetIds.length ||
			new Set(picture.targetIds).size !== picture.targetIds.length ||
			picture.targetIds.some((id) => !targets.has(id)) ||
			((!rolling || !classified) && !picture.evidence.length) ||
			(classified && (
				!Number.isFinite(picture.sourceDurationSec) ||
				source.sourceOut > (picture.sourceDurationSec ?? 0) ||
				(!rolling && (new Set(picture.evidence.map((frame) => frame.frameAtSec)).size < 2 ||
					!picture.evidence.some((frame) => frame.playbackRole === "playback")))
			)) ||
			picture.evidence.some(
				(frame) =>
					frame.assetId !== source.assetId ||
					frame.publishedRunId !== source.publishedRunId ||
					!frame.frameRef ||
					(classified
						? !frame.playbackRole || frame.playbackRole !== framePlaybackRole(frame, source, picture.sourceDurationSec)
						: !frameMatchesSourceWindow(frame, source)),
			)
		)
			throw new Error(
				`文案段 ${segment.id} 的采用片段 ${picture.id} 或实帧证据无效。`,
			);
		pictures.set(picture.id, picture);
	}
	const seen = new Set<string>();
	for (const item of selection.coverage) {
		if (!targets.has(item.targetId) || seen.has(item.targetId))
			throw new Error("查片回执的目标不匹配或重复。");
		const linked = selection.pictures.filter((picture) =>
			picture.targetIds.includes(item.targetId),
		);
		const coverageIds = "pictureIds" in item ? item.pictureIds : [];
		const hasPictures = item.status === "covered" || item.status === "partial";
		const completedSearch = hasPictures || item.status === "missing";
		if (
			(item.status === "omitted" && (selection.mode !== "generate" || targets.get(item.targetId)?.level !== "support")) ||
			(!completedSearch &&
				item.status !== "omitted" &&
				item.status !== "blocked" &&
				item.status !== "pending") ||
			(completedSearch && !selection.publishRevision?.trim()) ||
			!Array.isArray(coverageIds) ||
			hasPictures !== coverageIds.length > 0 ||
			linked.length !== coverageIds.length ||
			new Set(coverageIds).size !== coverageIds.length ||
			coverageIds.some(
				(id) => !pictures.get(id)?.targetIds.includes(item.targetId),
			) ||
			((item.status === "blocked" ||
				item.status === "missing" ||
				item.status === "omitted" ||
				item.status === "partial") &&
				!item.detail?.trim()) ||
			(item.status === "blocked" && !item.code?.trim())
		)
			throw new Error(`画面要求 ${item.targetId} 的覆盖结果与采用片段不符。`);
		seen.add(item.targetId);
	}
	if (seen.size !== targets.size) throw new Error("查片回执缺少目标状态。");
}

/** Compare only uncommitted segment writes. Saved versions keep their actual historical playback. */
export function repeatedSegmentPicture(selection: SegmentSelection) {
	if (selection.protocol !== "v3.3") return;
	return selection.pictures.find((picture, index, all) =>
		all.slice(0, index).some((prior) => samePlaybackInterval(prior.source, picture.source)));
}

/** Admission for a new rough cut, after validateSegmentSelection checks the receipt identity. */
export function verifyRoughCutSegment(
	segment: SemanticSegment, selection: SegmentSelection,
	estimatedSeconds: number | null = segment.estimatedSeconds ?? countSubtitleCharacters(segment.text) / 6,
): { kind: "ready" | "paused" | "waiting-user" | "repair-duration"; targetIds: string[]; detail: string } {
	const unfinished = selection.coverage.filter((item) => item.status === "pending" || item.status === "blocked");
	if (unfinished.length) return { kind: "paused", targetIds: unfinished.map((item) => item.targetId),
		detail: unfinished.map((item) => item.status === "blocked" ? item.detail : "尚未完成查证").join("；") };
	const duplicate = repeatedSegmentPicture(selection);
	if (duplicate) return { kind: "repair-duration", targetIds: duplicate.targetIds,
		detail: `本段原片 ${duplicate.source.assetId} 的 [${duplicate.source.sourceIn}, ${duplicate.source.sourceOut}) 重复出现，请从目标检查点合并后核对时长。` };
	const gaps = selection.coverage.filter((item) => item.status !== "covered" &&
		segment.targets.some((target) => target.id === item.targetId && target.level === "must"));
	const duration = selection.pictures.reduce((sum, p) => sum + (p.source.sourceOut - p.source.sourceIn), 0);
	const issue = estimatedSeconds !== null && roughCutDurationIssue(duration, estimatedSeconds);
	if (gaps.length || !selection.pictures.length) return { kind: "waiting-user",
		targetIds: gaps.length ? gaps.map((item) => item.targetId) : segment.targets.map((target) => target.id),
		detail: [gaps.map((item) => "detail" in item ? item.detail : item.targetId).join("；") || "该段没有可采用的画面。",
			issue && issue.detail].filter(Boolean).join(" ") };
	if (issue) return { kind: "repair-duration", targetIds: [...new Set(selection.pictures.flatMap(p => p.targetIds))], detail: issue.detail };
	return { kind: "ready", targetIds: [], detail: "" };
}

function validWindow({ startSec, endSec }: TimelineWindow): boolean {
	return (
		Number.isFinite(startSec) &&
		Number.isFinite(endSec) &&
		startSec >= 0 &&
		endSec > startSec
	);
}

function inside(inner: TimelineWindow, outer: TimelineWindow): boolean {
	return (
		validWindow(inner) &&
		inner.startSec >= outer.startSec &&
		inner.endSec <= outer.endSec
	);
}

export function validateArrangementSegments(copy: SemanticCopy, segments: SemanticSegment[], sourceSegments?: SemanticSegment[]) {
	validateSemanticSegments(copy, sourceSegments ?? segments);
	if (!sourceSegments) return;
	let previous = -1;
	for (const segment of segments) {
		const index = sourceSegments.findIndex(({ id }) => id === segment.id);
		const original = sourceSegments[index];
		if (!original || index <= previous || segment.range.start !== original.range.start ||
			segment.range.end !== original.range.end || segment.text !== original.text ||
			segment.criteriaRevision !== original.criteriaRevision || segment.meaning !== original.meaning ||
			JSON.stringify(segment.targets) !== JSON.stringify(original.targets) ||
			JSON.stringify(segment.contextSegmentIds) !== JSON.stringify(original.contextSegmentIds) ||
			segment.estimatedSeconds !== original.estimatedSeconds)
			throw new Error("工作轨的段落、目标或修订与采用稿不符。");
		previous = index;
	}
	if (!segments.length) throw new Error("当前工作轨尚无可用段落。");
}

export function validateSemanticArrangement(arrangement: SemanticArrangement) {
	if (
		arrangement.format !== SEMANTIC_CUT_FORMAT ||
		!arrangement.projectId ||
		!arrangement.taskId ||
		!Number.isSafeInteger(arrangement.revision) ||
		arrangement.revision < 0
	)
		throw new Error("编排缺少有效项目、任务或修订。");
	validateArrangementSegments(arrangement.copy, arrangement.segments, arrangement.sourceSegments);
	let endSec = 0;
	for (const segment of arrangement.segments) {
		validateSegmentSelection(segment.selection, arrangement, segment);
		if (
			!validWindow(segment.timeline) ||
			segment.timeline.startSec < endSec ||
			!["estimated", "audio-aligned"].includes(segment.timeline.basis)
		)
			throw new Error(`文案段 ${segment.id} 的成片时间窗无效或重叠。`);
		endSec = segment.timeline.endSec;
		let cursor = segment.range.start;
		let subtitleEnd = segment.timeline.startSec;
		const cards = segment.pendingSubtitles?.length
			? [...segment.subtitles, ...segment.pendingSubtitles.map(range => ({ range, pending: true as const }))]
				.sort((a, b) => a.range.start - b.range.start)
			: segment.subtitles;
		for (const card of cards) {
			const { range } = card;
			const placed = "pending" in card ? undefined : card;
			if (
				range.start !== cursor ||
				!validCopyRange(arrangement.copy.text, range) ||
				range.end > segment.range.end ||
				(placed && ((placed.text !== undefined && typeof placed.text !== "string") || !placed.timeline ||
					!inside(placed.timeline, segment.timeline) || placed.timeline.startSec < subtitleEnd))
			)
				throw new Error(
					`文案段 ${segment.id} 的字幕内容、原文范围或时间窗无效。`,
				);
			cursor = range.end;
			if (placed) subtitleEnd = placed.timeline.endSec;
		}
		if (cursor !== segment.range.end)
			throw new Error(`字幕未完整覆盖文案段 ${segment.id} 的原文。`);
		let pictureEnd = segment.timeline.startSec;
		if (segment.pictures.length !== segment.selection.pictures.length)
			throw new Error(`文案段 ${segment.id} 的已采用片段与放置记录不一致。`);
		segment.pictures.forEach(({ pictureId, timeline }, index) => {
			const picture = segment.selection.pictures[index];
			const duration = picture.source.sourceOut - picture.source.sourceIn;
			if (
				picture.id !== pictureId ||
				!inside(timeline, segment.timeline) ||
				timeline.startSec < pictureEnd ||
				Math.abs(timeline.endSec - timeline.startSec - duration) > 0.000001
			)
				throw new Error(`片段 ${pictureId} 的播放顺序、时码或时长无效。`);
			pictureEnd = timeline.endSec;
		});
	}
}
