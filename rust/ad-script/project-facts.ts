import { playbackTick, samePlaybackInterval } from "./semantic-window.mjs";
import type { ArrangedSegment, SegmentSelection, SemanticSegment, SemanticVideoVersion, TimelineWindow, VerifiedPicture } from "./semantic-cut";
import type { ChosenRange } from "./types";

type Version = SemanticVideoVersion<unknown>;
type Placement = Version["segmentElements"][number]["pictures"][number];

export interface ProjectObjectRef {
	projectId: string;
	taskId: string;
	version: number;
	sceneId: string;
	revision: string;
	segmentId?: string;
}

export function projectVersionRef(version: Version, segmentId?: string): ProjectObjectRef {
	const { projectId, taskId } = version.arrangement;
	return { projectId, taskId, version: version.number, sceneId: version.sceneId, revision: version.revision,
		...(segmentId && { segmentId }) };
}

export function isProjectObjectRef(value: unknown): value is ProjectObjectRef {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const ref = value as Record<string, unknown>;
	const validId = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 512;
	return [ref.projectId, ref.taskId, ref.revision, ref.sceneId].every(validId) &&
		Number.isSafeInteger(ref.version) && Number(ref.version) > 0 &&
		(ref.segmentId === undefined || validId(ref.segmentId));
}

export function matchesProjectRef(version: Version, ref: ProjectObjectRef) {
	const saved = projectVersionRef(version);
	return saved.projectId === ref.projectId && saved.taskId === ref.taskId && saved.version === ref.version &&
		saved.sceneId === ref.sceneId && saved.revision === ref.revision &&
		(ref.segmentId === undefined || version.arrangement.segments.some(({ id }) => id === ref.segmentId));
}

/** Only manuscript ranges of the previously offered segments are eligible for renewed confirmation. */
export function rebindSegmentCandidates(before: Version, current: Version, candidates: readonly ProjectObjectRef[]) {
	const sameCopy = before.arrangement.projectId === current.arrangement.projectId &&
		before.arrangement.taskId === current.arrangement.taskId &&
		before.arrangement.copy.text === current.arrangement.copy.text;
	if (!sameCopy) return [];
	const ids = new Set(candidates.filter(ref => matchesProjectRef(before, ref)).map(ref => ref.segmentId));
	const offered = before.arrangement.segments.filter(s => ids.has(s.id));
	return current.arrangement.segments.flatMap((s, i) =>
		offered.some(prior => prior.range.start === s.range.start && prior.range.end === s.range.end && prior.text === s.text)
			? [{ref:projectVersionRef(current, s.id), segmentId:s.id, ordinal:i+1, text:s.text}] : []);
}

type SegmentClues = Pick<SemanticSegment, "text" | "meaning" | "targets"> & { timeline?: TimelineWindow };
const words = new Intl.Segmenter(undefined, { granularity: "word" });

export function matchingSegmentTerms(segment: SegmentClues, query: string): string[] {
	const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
	const phrase = normalize(query);
	if (!phrase) return [];
	const corpus = normalize([segment.text, segment.meaning, ...segment.targets.flatMap(t => [t.description, t.quote, ...t.tags])].join(" "));
	if (corpus.includes(phrase)) return [phrase];
	const terms = new Set([...words.segment(phrase)].filter(w => w.isWordLike && w.segment.length > 1).map(w => w.segment));
	return [...terms].filter(term => corpus.includes(term));
}

export function matchesSegmentClues(segment: SegmentClues, ordinal: number, filter: { ordinal?: number; atSec?: number; query?: string }) {
	if (filter.ordinal !== undefined && ordinal !== filter.ordinal) return false;
	if (filter.atSec !== undefined && (!segment.timeline || filter.atSec < segment.timeline.startSec || filter.atSec >= segment.timeline.endSec)) return false;
	if (!filter.query?.trim()) return true;
	return matchingSegmentTerms(segment, filter.query).length > 0;
}

export function sameProjectSource(a: ChosenRange, b: ChosenRange) {
	return a.skuId === b.skuId && a.clipId === b.clipId && samePlaybackInterval(a, b);
}

function playback(rows: Placement[]) {
	return rows.map(({ source, timeline }) => ({
		assetId: source.assetId, sourceFingerprint: source.sourceFingerprint, sourceIn: source.sourceIn,
		sourceOut: source.sourceOut, startSec: timeline.startSec, endSec: timeline.endSec,
	})).sort((a, b) => a.startSec - b.startSec);
}

function completePlacements(version: Version, segmentId: string) {
	const matches = version.segmentElements.filter(row => row.segmentId === segmentId);
	if (matches.length !== 1) return;
	const pictures = matches[0].pictures;
	if (pictures.some(({ source, timeline }) => !source.assetId || !source.sourceFingerprint ||
		![source.sourceIn, source.sourceOut, timeline.startSec, timeline.endSec].every(Number.isFinite) ||
		source.sourceOut <= source.sourceIn || timeline.endSec <= timeline.startSec)) return;
	return playback(pictures);
}

function playbackDiffers(before: ReturnType<typeof playback>, after: ReturnType<typeof playback>) {
	return before.length !== after.length || before.some((row, index) => {
		const next = after[index];
		return row.assetId !== next.assetId || row.sourceFingerprint !== next.sourceFingerprint ||
			(["sourceIn", "sourceOut", "startSec", "endSec"] as const).some(key => playbackTick(row[key]) !== playbackTick(next[key]));
	});
}

/** Compare the published source and placement at editor precision. Reallocated element IDs are expected between saves. */
export function compareProjectPictures(left: Version, right: Version) {
	if (left.arrangement.projectId !== right.arrangement.projectId || left.arrangement.taskId !== right.arrangement.taskId)
		throw new Error("只能在同一项目和任务下比较两个已保存的版本。");
	const sameCopy = left.arrangement.copy.revision === right.arrangement.copy.revision &&
		left.arrangement.copy.text === right.arrangement.copy.text && left.arrangement.copy.skuId === right.arrangement.copy.skuId;
	const ids = [...new Set([left, right].flatMap(version => [
		...version.arrangement.segments.map(row => row.id), ...version.segmentElements.map(row => row.segmentId),
	]))];
	const changes = [];
	const comparedSegmentIds: string[] = [];
	const unknownSegmentIds: string[] = [];
	for (const id of ids) {
		const oldSegments = left.arrangement.segments.filter(row => row.id === id);
		const newSegments = right.arrangement.segments.filter(row => row.id === id);
		const before = completePlacements(left, id), after = completePlacements(right, id);
		const a = oldSegments[0], b = newSegments[0];
		if (!sameCopy || oldSegments.length !== 1 || newSegments.length !== 1 || a.text !== b.text ||
			a.range.start !== b.range.start || a.range.end !== b.range.end || !before || !after) {
			unknownSegmentIds.push(id);
			continue;
		}
		comparedSegmentIds.push(id);
		if (playbackDiffers(before, after)) changes.push({ segmentId: id, leftRef: projectVersionRef(left, id),
			rightRef: projectVersionRef(right, id), before, after });
	}
	return { left: projectVersionRef(left), right: projectVersionRef(right), complete: !!ids.length && !unknownSegmentIds.length,
		coverage: { kind: "all-pictures" as const, comparedSegmentIds, totalSegments: ids.length },
		changedSegmentIds: changes.map(row => row.segmentId), unknownSegmentIds, changes };
}

/** Independently made cuts can reuse segment IDs. Their comparison is evidence for a read-only delivery query. */
export function compareDeliveredPictures(left: Version, right: Version) {
	const sameManuscript = left.arrangement.copy.text === right.arrangement.copy.text;
	const unmatched = [], changes = [], aligned = [];
	const rightIds = new Set(right.arrangement.segments.map(s => s.id));
	for (const s of left.arrangement.segments) {
		const leftRef = projectVersionRef(left, s.id);
		const candidates = sameManuscript ? right.arrangement.segments.filter(t => t.text === s.text &&
			t.range.start === s.range.start && t.range.end === s.range.end) : [];
		const t = candidates.length === 1 ? candidates[0] : undefined;
		const before = completePlacements(left, s.id), after = t && completePlacements(right, t.id);
		if (!before || !after || !t || !rightIds.delete(t.id)) {
			unmatched.push(leftRef);
			continue;
		}
		const rightRef = projectVersionRef(right, t.id);
		aligned.push({ leftRef, rightRef });
		if (playbackDiffers(before, after)) changes.push({ leftRef, rightRef, before, after });
	}
	for (const id of rightIds) unmatched.push(projectVersionRef(right, id));
	return { basis: "cross-task-deliveries", readOnly: true, left: projectVersionRef(left), right: projectVersionRef(right),
		alignment: "same-manuscript-range", complete: !!aligned.length && !unmatched.length, aligned, changes, unmatched };
}

export type ExecutionField = "searches" | "frames" | "decisions";
export function selectionMatches(selection: SegmentSelection, version: Version, segmentId: string) {
	return selection.projectId === version.arrangement.projectId && selection.taskId === version.arrangement.taskId &&
		selection.copyRevision === version.arrangement.copy.revision && selection.segmentId === segmentId;
}

export function targetExecutionRows(field: "searches" | "frames", selection: SegmentSelection, targetIds: string[]): unknown[] {
	if (field === "frames") return (selection.frameReads ?? []).filter(read => targetIds.includes(read.targetId));
	const headers: unknown[] = [], hits: unknown[] = [];
	for (const search of selection.searches ?? []) {
		if (!targetIds.includes(search.targetId)) continue;
		const { targetId, queryId, terms, tags, publishRevision, n3Revision } = search;
		headers.push({ tool: "clip_search", targetId, queryId, terms, tags, publishRevision, n3Revision,
			...(selection.mode && { selectionMode: selection.mode }),
			candidateCount: search.candidates.length, excludedCount: search.excluded?.length ?? 0 });
		for (const { assetId, publishedRunId, ranges } of search.candidates) {
			for (const { rangeId, sourceIn, sourceOut, description } of ranges)
				hits.push({ type: "hit", targetId, queryId, assetId, publishedRunId, rangeId, sourceIn, sourceOut, description });
		}
		for (const excluded of search.excluded ?? []) hits.push({ type: "excluded", queryId, targetId, ...excluded });
	}
	return [...headers, ...hits];
}

export function executionRows(field: ExecutionField, selection: SegmentSelection, picture: VerifiedPicture, targetId?: string): unknown[] {
	const targetIds = picture.targetIds.filter(id => !targetId || id === targetId);
	if (field === "frames") {
		const reads = targetExecutionRows("frames", selection, targetIds);
		if (reads.length) return reads;
		// Older N4 receipts kept frames supporting adoption without the original get_frames request.
		const specific = picture.targetEvidence?.filter(row => targetIds.includes(row.targetId));
		const frames = specific?.length ? specific.flatMap(row => row.evidence) : picture.evidence;
		return targetIds.length ? frames.map(frame => ({ basis: "adopted-frame", ...frame, missing: "get_frames request" })) : [];
	}
	if (field === "searches") return targetExecutionRows(field, selection, targetIds);
	const evidence = picture.targetEvidence?.filter(row => targetIds.includes(row.targetId));
	if (evidence?.length) return evidence.map(({ targetId, description, reason, evidence }) => ({
		targetId, description, reason, frameIds: evidence.map(frame => frame.id),
	}));
	return targetIds.length ? [{ targetIds, description: picture.description, reason: picture.reason, frameIds: picture.evidence.map(frame => frame.id) }] : [];
}

export function segmentTargetRows(segment: Pick<ArrangedSegment, "id" | "meaning" | "targets" | "criteriaRevision">, targetId?: string) {
	return segment.targets.filter(t => !targetId || t.id === targetId).map(target =>
		({ segmentId: segment.id, criteriaRevision: segment.criteriaRevision, meaning: segment.meaning, target }));
}
