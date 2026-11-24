import type { TCanvasSize } from "@/project/types";
import { applyElementUpdate } from "@/timeline/update-pipeline";
import { MAX_RETIME_RATE, MIN_RETIME_RATE } from "@/retime";
import type { SceneTracks, VideoElement } from "@/timeline/types";
import { removeAndShift } from "./placement";

export type PictureProperty = "speed" | "scale";
type Value = [number, number];
export interface PropertyChange {
	id: string;
	mediaId: string;
	rowId?: string;
	trimStart: number;
	trimEnd: number;
	before: Value;
	after: Value;
}
export interface TimelineAdjustment {
	operationId: string;
	message: string;
	sceneId: string;
	field: PictureProperty | "canvas";
	canvas?: { before: TCanvasSize; after: TCanvasSize; sceneIds: string[] };
	beforeRevision: string;
	afterRevision: string;
	changes: PropertyChange[];
}
function values({ element, field }: { element: VideoElement; field: PictureProperty }): Value {
	return field === "speed" ? [element.retime?.rate ?? 1, element.retime?.rate ?? 1] :
		[Number(element.params["transform.scaleX"] ?? 1), Number(element.params["transform.scaleY"] ?? 1)];
}
export function adjustedPictures(input: {
	tracks: SceneTracks; field: PictureProperty; rowId?: string; value?: number; restore?: TimelineAdjustment;
}) {
	const { field, restore, value } = input;
	if (!restore && (value === undefined || !Number.isFinite(value) || value <= 0 ||
		(field === "speed" && (value < MIN_RETIME_RATE || value > MAX_RETIME_RATE))))
		throw Error("请给出有效数值。倍速支持 " + MIN_RETIME_RATE + "–" + MAX_RETIME_RATE + " 倍。");
	const previous = restore?.changes.filter((c) => !input.rowId || c.rowId === input.rowId);
	const selected = input.tracks.main.elements.filter((e): e is VideoElement =>
		e.type === "video" && (!input.rowId || e.ad?.rowId === input.rowId) && (!previous || previous.some((c) => c.id === e.id)));
	if (!selected.length || (previous && selected.length !== previous.length))
		throw Error("原调整指向的视频片段已缺失，请核对目标。");
	const changes: PropertyChange[] = [];
	let tracks = input.tracks;
	for (const target of selected.toSorted((a, b) => b.startTime - a.startTime)) {
		const old = previous?.find((item) => item.id === target.id);
		const before = values({ element: target, field });
		if (old && (old.mediaId !== target.mediaId || old.trimStart !== target.trimStart || old.trimEnd !== target.trimEnd ||
			before[0] !== old.after[0] || before[1] !== old.after[1]))
			throw Error("目标属性、原片或裁剪区间已有后续改动，请确认要恢复的范围。");
		const after: Value = old?.before ?? [value!, value!];
		const patch = field === "speed" ? { retime: { ...target.retime, rate: after[0] } } :
			{ params: { "transform.scaleX": after[0], "transform.scaleY": after[1] } };
		const updated = applyElementUpdate({ element: target, patch, context: { tracks, trackId: tracks.main.id } });
		if (updated.type !== "video") throw Error("目标片段类型已变。");
		changes.push({ id: target.id, rowId: target.ad?.rowId, mediaId: target.mediaId,
			trimStart: target.trimStart, trimEnd: target.trimEnd, before, after });
		if (updated.duration !== target.duration) {
			tracks = removeAndShift({ tracks, remove: () => false, after: target.startTime + target.duration,
				delta: updated.duration - target.duration, options: { segment: { rowId: target.ad?.rowId ?? target.id, start: target.startTime } } });
		}
		tracks = { ...tracks, main: { ...tracks.main, elements: tracks.main.elements.map((e) => e.id === target.id ? updated : e) } };
	}
	return { tracks, changes };
}
