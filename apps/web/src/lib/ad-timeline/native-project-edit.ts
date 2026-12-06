import { placeAutoSourceAudio } from "@/timeline/audio-separation/automatic";
import { getSourceSpanAtClipTime } from "@/retime";
import type { SceneTracks, TextElement, TScene, UploadAudioElement } from "@/timeline/types";
import { TICKS_PER_SECOND } from "@/wasm";
import type { SemanticArrangement, SemanticVideoVersion, TimelineWindow } from "../../../../../rust/ad-script/semantic-cut";
import { canonical } from "../../../../../rust/ad-script/tool-registry";

type Element = SceneTracks["main"]["elements"][number] | TextElement;
type NativeRow = { trackId: string; element: Element };

export type NativeEditTarget = {
	kind: "picture" | "subtitle";
	segmentId: string;
	elementId?: string;
	window: TimelineWindow;
	before: NativeRow[];
	relatedElementIds?: string[];
};

export type NativeEditPatch = { before: NativeRow[]; after: NativeRow[]; sourceAudio?: UploadAudioElement[] };

export class NativeEditConflict extends Error {
	constructor(readonly segmentId: string, readonly candidates: { trackId: string; elementId: string; timeline: TimelineWindow }[], message: string) {
		super(message);
	}
}

export function nativeWindow({ startTime, duration }: Element): TimelineWindow {
	return { startSec: startTime / TICKS_PER_SECOND, endSec: (startTime + duration) / TICKS_PER_SECOND };
}

const overlaps = (a: TimelineWindow, b: TimelineWindow) => a.startSec < b.endSec && a.endSec > b.startSec;
const inside = (a: TimelineWindow, b: TimelineWindow) => a.startSec >= b.startSec - 1 / TICKS_PER_SECOND && a.endSec <= b.endSec + 1 / TICKS_PER_SECOND;

function rows(scene: TScene): NativeRow[] {
	return [scene.tracks.main, ...scene.tracks.overlay].flatMap(track =>
		track.type === "video" || track.type === "text" ? track.elements.map(element => ({ trackId: track.id, element })) : []);
}

export function nativeEditTarget(scene: TScene, kind: NativeEditTarget["kind"], segmentId: string, window: TimelineWindow, elementId?: string): NativeEditTarget {
	const available = rows(scene);
	const candidates = available.filter(({ trackId, element }) => {
		const typeMatches = kind === "picture" ? element.type !== "text" : element.type === "text";
		if (!typeMatches) return false;
		if (elementId && element.id !== elementId) return false;
		if (kind === "picture" && !elementId && trackId !== scene.tracks.main.id) return false;
		return element.ad?.rowId === segmentId || (!element.ad?.rowId && inside(nativeWindow(element), window));
	}).sort((left, right) => left.element.startTime - right.element.startTime);
	if (!candidates.length || (elementId && candidates.length !== 1)) {
		const alternatives = available.filter(({element}) => element.ad?.rowId === segmentId &&
			(kind === "subtitle" ? element.type === "text" : element.type !== "text"));
		throw new NativeEditConflict(segmentId, alternatives.map(({ trackId, element }) =>
			({ trackId, elementId: element.id, timeline: nativeWindow(element) })), "当前工作轨找不到唯一匹配的目标，请重新定位实际元素。");
	}
	const selected = candidates[0].element.ad;
	// A split can retain one original element ID and assign a new ID to the second half.
	const relatedElementIds = elementId && selected ? available.flatMap(({ element }) => {
		const related = kind === "picture" ? selected.pictureId && element.ad?.pictureId === selected.pictureId :
			selected.copyRange && canonical(element.ad?.copyRange) === canonical(selected.copyRange);
		return related && element.ad?.rowId === segmentId ? [element.id] : [];
	}).sort() : undefined;
	return { kind, segmentId, elementId, window, before: candidates, relatedElementIds };
}

export function verifyNativeEditTarget(scene: TScene, expected: NativeEditTarget) {
	const current = nativeEditTarget(scene, expected.kind, expected.segmentId, expected.window, expected.elementId);
	if (canonical(expected.before) !== canonical(current.before) || canonical(expected.relatedElementIds) !== canonical(current.relatedElementIds)) {
		const candidates = current.relatedElementIds?.length ? rows(scene).filter(({ element }) => current.relatedElementIds!.includes(element.id)) : current.before;
		throw new NativeEditConflict(expected.segmentId, candidates.map(({ trackId, element }) =>
			({ trackId, elementId: element.id, timeline: nativeWindow(element) })), "目标文字、原片、时窗或成员已变化，请以实际工作轨重新核对这次调整。");
	}
	return current;
}

/** Apply only the specified elements, retaining all other tracks and element properties from the latest snapshot. */
export function applyNativeEditPatch(scene: TScene, patch: NativeEditPatch, segmentId: string): SceneTracks {
	const restore = new Map(patch.before.map(row => [row.element.id, row]));
	const actual = rows(scene).filter(({ element }) => restore.has(element.id));
	if (actual.length !== patch.before.length || actual.some(row => canonical(row) !== canonical(restore.get(row.element.id))))
		throw new NativeEditConflict(segmentId, actual.map(({ trackId, element }) => ({ trackId, elementId: element.id, timeline: nativeWindow(element) })),
			"同一元素已被调整或移除，请核对这次写入会影响的对象。");
	const trackIds = new Set([scene.tracks.main.id, ...scene.tracks.overlay.map(({ id }) => id)]);
	if (patch.after.some(({ trackId }) => !trackIds.has(trackId)))
		throw new NativeEditConflict(segmentId, [], "原编辑轨道已移除，请重新定位目标。");
	const trackElements = (trackId: string) => patch.after.filter(row => row.trackId === trackId).map(({ element }) => element);
	const media = (track: SceneTracks["main"]) => {
		const added = trackElements(track.id).filter((element): element is SceneTracks["main"]["elements"][number] => element.type !== "text");
		const kept = track.elements.filter(({ id }) => !restore.has(id));
		if (added.some(next => kept.some(other => overlaps(nativeWindow(other), nativeWindow(next)))))
			throw new NativeEditConflict(segmentId, [], "替换区间与当前轨道中的其他画面重叠，请重新核对范围。");
		return { ...track, elements: [...kept, ...added].sort((a, b) => a.startTime - b.startTime) };
	};
	const affected = new Set([...patch.before, ...patch.after].map(({ trackId }) => trackId));
	const overlay = scene.tracks.overlay.map(track => {
		if (!affected.has(track.id)) return track;
		if (track.type === "video") return media(track);
		if (track.type !== "text") return track;
		const added = trackElements(track.id).filter((element): element is TextElement => element.type === "text");
		return { ...track, elements: [...track.elements.filter(({ id }) => !restore.has(id)), ...added].sort((a, b) => a.startTime - b.startTime) };
	});
	const tracks = { ...scene.tracks, overlay, main: affected.has(scene.tracks.main.id) ? media(scene.tracks.main) : scene.tracks.main };
	return patch.sourceAudio?.reduce(placeAutoSourceAudio, tracks) ?? tracks;
}

/** Read actual adopted captions and attributable source intervals. Manual media still lives in the full native snapshot. */
export function nativeSegmentElements(scene: TScene, arrangement: SemanticArrangement): SemanticVideoVersion<unknown>["segmentElements"] {
	const trackRows = rows(scene);
	return arrangement.segments.map(segment => ({
		segmentId: segment.id,
		pictures: trackRows.flatMap(({ element }) => {
			if (element.type !== "video" || element.ad?.role !== "picture" || element.ad.rowId !== segment.id) return [];
			const picture = segment.selection.pictures.find(({ id, source }) => id === element.ad?.pictureId && source.clipId === element.ad.clipId);
			if (!picture) return [];
			const { trimStart, duration, retime, id } = element;
			const sourceIn = trimStart / TICKS_PER_SECOND;
			const sourceOut = sourceIn + getSourceSpanAtClipTime({ clipTime: duration, retime }) / TICKS_PER_SECOND;
			return [{ pictureId: picture.id, elementId: id, source: { ...picture.source, sourceIn, sourceOut }, timeline: nativeWindow(element) }];
		}).sort((a, b) => a.timeline.startSec - b.timeline.startSec),
		subtitles: trackRows.flatMap(({ element }) => element.type === "text" && element.ad?.role === "subtitle" && element.ad.rowId === segment.id && element.ad.copyRange
			? [{ elementId: element.id, range: element.ad.copyRange, text: String(element.params.content ?? ""), timeline: nativeWindow(element) }] : [])
			.sort((a, b) => a.timeline.startSec - b.timeline.startSec),
	}));
}
