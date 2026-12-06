import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import { getSourceSpanAtClipTime } from "@/retime";
import type { SceneTracks, TScene } from "@/timeline/types";
import { TICKS_PER_SECOND } from "@/wasm";
import type { AdTimelineReceipt, AdTimelineShot } from "./types";

const revisions = new WeakMap<SceneTracks, string>();
export function timelineRevision(tracks: SceneTracks): string {
	const cached = revisions.get(tracks);
	if (cached) return cached;
	// Native commands replace tracks immutably. The fingerprint survives reopening the project.
	const data = JSON.stringify(tracks, (key, value) =>
		key === "buffer" || key === "adGeneration" || key === "adSemanticGeneration" || key === "adAdjustment" || key === "adRollback" ? undefined : value,
	);
	let hash = 2166136261;
	for (let i = 0; i < data.length; i++)
		hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
	const revision = (hash >>> 0).toString(16).padStart(8, "0");
	revisions.set(tracks, revision);
	return revision;
}

export function readSceneElements(scene: TScene, assets: MediaAsset[]) {
	const shots = new Map<string, AdTimelineShot>();
	const byId = new Map(assets.map((asset) => [asset.id, asset]));
	for (const track of [scene.tracks.main, ...scene.tracks.overlay]) {
		for (const el of track.elements) {
			const isGap = el.ad?.role === "gap";
			if (!isGap && el.type !== "video" && el.type !== "image") continue;
			const id = el.ad?.rowId ?? `manual-${el.id}`;
			const start = el.startTime / TICKS_PER_SECOND;
			const duration = el.duration / TICKS_PER_SECOND;
			const shot: AdTimelineShot = shots.get(id) ?? {
				id,
				start,
				duration,
				segments: [],
				gap: isGap,
				queryFailed: false,
			};
			const end = Math.max(shot.start + shot.duration, start + duration);
			shot.start = Math.min(shot.start, start);
			shot.duration = end - shot.start;
			shot.queryFailed ||= !!el.ad?.queryFailed;
			if (isGap) {
				shot.gapReason = el.ad?.reason;
			} else if (el.type === "video" || el.type === "image") {
				const asset = byId.get(el.mediaId);
				const sourceIn =
					(asset?.adSource?.offset ?? 0) + el.trimStart / TICKS_PER_SECOND;
				const sourceSpan =
					getSourceSpanAtClipTime({
						clipTime: el.duration,
						retime: el.type === "video" ? el.retime : undefined,
					}) / TICKS_PER_SECOND;
				shot.gap = false;
				shot.segments.push({
					elementId: el.id,
					mediaId: el.mediaId,
					clipId: el.ad?.clipId,
					sourceName: asset?.adSource?.sourceName ?? asset?.name ?? el.name,
					sourceUrl: asset?.adSource?.sourceUrl,
					sourceIn,
					sourceOut: sourceIn + sourceSpan,
					start,
					duration,
					tags: el.ad?.tags ?? [],
				});
			}
			shots.set(id, shot);
		}
	}
	const subtitles = scene.tracks.overlay.flatMap(track => track.type !== "text" ? [] :
		track.elements.flatMap(element => element.ad?.role !== "subtitle" ? [] : [{
			segmentId: element.ad.rowId,
			elementId: element.id,
			text: String(element.params.content ?? ""),
			start: element.startTime / TICKS_PER_SECOND,
			duration: element.duration / TICKS_PER_SECOND,
		}]));
	return { shots, subtitles };
}

export function describeScene({
	scene,
	assets,
}: {
	scene: TScene;
	assets: MediaAsset[];
}): AdTimelineReceipt {
	const { shots, subtitles } = readSceneElements(scene, assets);
	const sourceAudioWarnings = [scene.tracks.main, ...scene.tracks.overlay].flatMap(track =>
		track.elements.flatMap(element => element.type === "video" && element.sourceAudioStatus === "unavailable"
			? [element.name] : []));
	for (const { segmentId, ...subtitle } of subtitles) {
		const shot = shots.get(segmentId);
		if (shot) (shot.subtitles ??= []).push(subtitle);
	}
	const sorted = [...shots.values()].sort((a, b) => a.start - b.start);
	for (const shot of sorted) shot.segments.sort((a, b) => a.start - b.start);
	return {
		sceneId: scene.id,
		...(scene.tracks.main.adGeneration && {
			generation: scene.tracks.main.adGeneration,
		}),
		revision: timelineRevision(scene.tracks),
		shots: sorted,
		...(sourceAudioWarnings.length && { sourceAudioWarnings: [...new Set(sourceAudioWarnings)] }),
	};
}

export function readAdTimeline({
	editor,
	sceneId,
}: {
	editor: EditorCore;
	sceneId: string;
}): AdTimelineReceipt | null {
	const scene = editor.scenes.getScenes().find((item) => item.id === sceneId);
	return scene?.tracks.main.adSkuId
		? describeScene({ scene, assets: editor.media.getAssets() })
		: null;
}
