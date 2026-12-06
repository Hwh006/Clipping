import { addAutoSourceAudio } from "@/timeline/audio-separation/automatic";
import type {
	SceneTracks,
	TimelineElement,
	TimelineTrack,
	VideoElement,
	ImageElement,
} from "@/timeline/types";
import { roundMediaTime, mediaTimeFromSeconds, ZERO_MEDIA_TIME } from "@/wasm";

// Agent-approved duration changes move following elements together. The native
// drag-to-fill workflow only ripples picture/gap positions; voice and titles stay editable.
export function removeAndShift({
	tracks,
	remove,
	after,
	delta,
	options = {},
}: {
	tracks: SceneTracks;
	remove: (el: TimelineElement) => boolean;
	after: number;
	delta: number;
	options?: {
		onlyPictures?: boolean;
		segment?: { rowId: string; start: number };
	};
}): SceneTracks {
	function shift(el: TimelineElement): TimelineElement {
		if (!delta || (el.type === "audio" && el.sourceType === "upload" && el.sourceVideoElementId)) return el;
		if (el.startTime >= after) {
			if (
				options.onlyPictures &&
				el.type !== "video" &&
				el.type !== "image" &&
				el.ad?.role !== "gap"
			)
				return el;
			return {
				...el,
				startTime: roundMediaTime({ time: Math.max(0, el.startTime + delta) }),
			};
		}
		// A split video can still share one caption across the entire shot.
		const segment = options.segment;
		if (
			segment &&
			el.ad?.role === "subtitle" &&
			el.ad.rowId === segment.rowId &&
			el.startTime + el.duration > segment.start
		) {
			const mapBoundary = (time: number) => {
				if (time <= segment.start) return time;
				if (time >= after) return time + delta;
				return Math.round(
					time + (delta * (time - segment.start)) / (after - segment.start),
				);
			};
			const startTime = roundMediaTime({ time: mapBoundary(el.startTime) });
			const duration = roundMediaTime({
				time: Math.max(1, mapBoundary(el.startTime + el.duration) - startTime),
			});
			return { ...el, startTime, duration };
		}
		return el;
	}

	function update<T extends TimelineTrack>(track: T): T {
		return {
			...track,
			elements: track.elements.filter((el) => !remove(el)).map(shift),
		};
	}

	return {
		main: update(tracks.main),
		overlay: tracks.overlay.map(update),
		audio: tracks.audio.map(update),
	};
}

export function findAdGap({
	tracks,
	time,
}: {
	tracks: SceneTracks;
	time: number;
}) {
	return tracks.overlay
		.flatMap((track) => (track.type === "text" ? track.elements : []))
		.find(
			(el) =>
				el.ad?.role === "gap" &&
				time >= el.startTime &&
				time < el.startTime + el.duration,
		);
}

export function fillAdGap({
	tracks,
	picture,
}: {
	tracks: SceneTracks;
	picture: VideoElement | ImageElement;
}): SceneTracks | null {
	if (!tracks.main.adSkuId) return null;
	const gap = findAdGap({ tracks, time: picture.startTime });
	if (!gap?.ad) return null;
	const after = gap.startTime + gap.duration;
	const adjusted = removeAndShift({
		tracks,
		remove: (el) => el.id === gap.id,
		after,
		delta: picture.duration - gap.duration,
		options: { onlyPictures: true },
	});
	return {
		...adjusted,
		main: {
			...adjusted.main,
			elements: [
				...adjusted.main.elements,
				{
					...picture,
					startTime: gap.startTime,
					ad: { ...picture.ad, role: "picture", rowId: gap.ad.rowId },
				},
			],
		},
	};
}

// A deliberate drop on an existing ad picture replaces just that native element.
// Keep its crop/transform/effects and the split segment's stable shot identity.
export function replaceDroppedPicture({
	tracks,
	elementId,
	asset,
}: {
	tracks: SceneTracks;
	elementId: string;
	asset: import("@/media/types").MediaAsset;
}): SceneTracks | null {
	if (!tracks.main.adSkuId || asset.type !== "video" || !asset.duration)
		return null;
	const videoTracks = [
		tracks.main,
		...tracks.overlay.filter((t) => t.type === "video"),
	];
	for (const track of videoTracks) {
		const target = track.elements.find(
			(el) => el.id === elementId && el.type === "video",
		);
		if (!target || target.type !== "video") continue;
		const sourceDuration = mediaTimeFromSeconds({ seconds: asset.duration });
		const duration = roundMediaTime({
			time: Math.min(sourceDuration, target.duration),
		});
		const changed = removeAndShift({
			tracks,
			remove: () => false,
			after: target.startTime + target.duration,
			delta: duration - target.duration,
			options: { onlyPictures: true },
		});
		const replacement: VideoElement = {
			...target,
			name: asset.name,
			mediaId: asset.id,
			sourceDuration,
			duration,
			trimStart: ZERO_MEDIA_TIME,
			trimEnd: roundMediaTime({ time: sourceDuration - duration }),
			retime: undefined,
			ad: {
				role: "picture",
				rowId: target.ad?.rowId ?? `manual-${target.id}`,
				clipId: asset.adSource?.clipId,
				tags: asset.adSource?.tags,
			},
		};
		const patch = (t: typeof tracks.main) =>
			t.id === track.id
				? {
						...t,
						elements: t.elements.map((el) =>
							el.id === target.id ? replacement : el,
						),
					}
				: t;
		return addAutoSourceAudio({
			tracks: {
				...changed,
				main: patch(changed.main),
				overlay: changed.overlay.map((t) => (t.type === "video" ? patch(t) : t)),
			},
			videoIds: [elementId],
			assets: [asset],
		});
	}
	return null;
}
