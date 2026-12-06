import { toast } from "sonner";
import { Command } from "@/commands/base-command";
import type { EditorCore } from "@/core";
import { describeScene } from "./receipt";
import type { TScene, TimelineElement, TimelineTrack } from "@/timeline/types";
import { roundMediaTime, TICKS_PER_SECOND } from "@/wasm";
import type { AdTimelineReceipt } from "./types";

interface Slot {
	id: string;
	start: number;
	end: number;
	delta: number;
}

export function reorderAdTracks({
	scene,
	receipt,
	order,
}: {
	scene: TScene;
	receipt: AdTimelineReceipt;
	order: string[];
}) {
	const slots: Slot[] = receipt.shots.map(({ id, start, duration }) => ({
		id,
		start: Math.round(start * TICKS_PER_SECOND),
		end: Math.round((start + duration) * TICKS_PER_SECOND),
		delta: 0,
	}));
	const byId = new Map(slots.map((slot) => [slot.id, slot]));
	if (
		order.length !== slots.length ||
		new Set(order).size !== order.length ||
		order.some((id) => !byId.has(id))
	)
		throw new Error(
			"分镜集合已变化或顺序中有重复镜头，请重新预览当前全部分镜。",
		);
	if (slots.every((slot, index) => slot.id === order[index]))
		return scene.tracks;

	const next = order.map((id) => byId.get(id)!);
	let cursor = slots[0].start;
	for (let index = 0; index < next.length; index++) {
		const gap = index === 0 ? 0 : slots[index].start - slots[index - 1].end;
		if (
			gap < 0 &&
			(next[index - 1] !== slots[index - 1] || next[index] !== slots[index])
		)
			throw new Error(
				`原第 ${index}、${index + 1} 镜在时间线上重叠，请先分开两镜的画面再改序。`,
			);
		cursor += gap;
		const slot = next[index];
		slot.delta = cursor - slot.start;
		cursor += slot.end - slot.start;
	}
	const moved = slots.filter((s) => s.delta !== 0);
	const touched = ({ start, end }: { start: number; end: number }) =>
		moved.some(
			(s) =>
				(start < s.end && end > s.start) ||
				(start < s.end + s.delta && end > s.start + s.delta),
		);
	const bookmark = scene.bookmarks.find((mark) =>
		touched({ start: mark.time, end: mark.time + (mark.duration || 1) }),
	);
	if (bookmark)
		throw new Error(
			`拟移动区间内有时间标记「${bookmark.note || (bookmark.time / TICKS_PER_SECOND).toFixed(2) + " 秒"}」，请先确认或移开标记。`,
		);

	function shiftElement({
		el,
		track,
	}: {
		el: TimelineElement;
		track: TimelineTrack;
	}) {
		if (el.type === "audio" && el.sourceType === "upload" && el.sourceVideoElementId) return el;
		const rowId =
			el.ad?.rowId ??
			(el.type === "video" || el.type === "image"
				? `manual-${el.id}`
				: undefined);
		const slot = rowId ? byId.get(rowId) : undefined;
		const start = el.startTime;
		const end = start + el.duration;
		if (!slot) {
			if (touched({ start, end }))
				throw new Error(
					`轨道「${track.name}」的「${el.name}」位于拟移动区间，但尚未关联分镜。请先在时间线调整它的位置。`,
				);
			return el;
		}
		if (
			(start < slot.start || end > slot.end) &&
			(slot.delta || touched({ start, end }))
		)
			throw new Error(
				`轨道「${track.name}」的「${el.name}」跨出了所属分镜，请先对齐该元素再改序。`,
			);
		return slot.delta
			? { ...el, startTime: roundMediaTime({ time: start + slot.delta }) }
			: el;
	}
	function shiftTrack<T extends TimelineTrack>(track: T): T {
		const elements = track.elements.map((el) => shiftElement({ el, track }));
		if (elements.every((el, index) => el === track.elements[index]))
			return track;
		return {
			...track,
			elements: elements.sort((a, b) => a.startTime - b.startTime),
		};
	}
	return {
		main: shiftTrack(scene.tracks.main),
		overlay: scene.tracks.overlay.map(shiftTrack),
		audio: scene.tracks.audio.map(shiftTrack),
	};
}

// Recompute positions from the live scene on undo/redo. This preserves edits
// made to colours, trims and unrelated tracks after the reorder was saved.
export class AdOrderCommand extends Command {
	private readonly editor: EditorCore;
	private readonly sceneId: string;
	private readonly before: string[];
	private readonly after: string[];
	constructor({
		editor,
		sceneId,
		before,
		after,
	}: {
		editor: EditorCore;
		sceneId: string;
		before: string[];
		after: string[];
	}) {
		super();
		this.editor = editor;
		this.sceneId = sceneId;
		this.before = before;
		this.after = after;
	}
	execute() {
		this.apply(this.after);
		return { skipRipple: true };
	}
	undo() {
		this.apply(this.before);
	}

	private apply(order: string[]) {
		const scenes = this.editor.scenes.getScenes();
		const scene = scenes.find((s) => s.id === this.sceneId);
		if (!scene) return;
		try {
			const tracks = reorderAdTracks({
				scene,
				receipt: describeScene({
					scene,
					assets: this.editor.media.getAssets(),
				}),
				order,
			});
			if (tracks === scene.tracks) return;
			if (this.editor.scenes.getActiveSceneOrNull()?.id === scene.id)
				this.editor.timeline.updateTracks(tracks);
			else
				this.editor.scenes.setScenes({
					scenes: scenes.map((s) =>
						s.id === scene.id ? { ...scene, tracks, updatedAt: new Date() } : s,
					),
				});
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		}
	}
}
