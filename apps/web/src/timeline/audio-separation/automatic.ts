import type { MediaAsset } from "@/media/types";
import { placeAudioInAvailableTrack } from "@/timeline/placement/audio";
import { updateElementInSceneTracks } from "@/timeline/track-element-update";
import type {
	AudioTrack,
	SceneTracks,
	UploadAudioElement,
	VideoElement,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { buildSeparatedAudioElement } from "./index";

export function prepareAutoSourceAudio({
	element,
	asset,
}: {
	element: VideoElement;
	asset: Pick<MediaAsset, "name" | "hasAudio"> | undefined;
}): { video: VideoElement; audio?: UploadAudioElement } {
	const { sourceAudioStatus, ...unmarked } = element;
	if (asset?.hasAudio === false) {
		return {
			video:
				sourceAudioStatus || element.isSourceAudioEnabled === false
					? { ...unmarked, isSourceAudioEnabled: true }
					: element,
		};
	}
	if (asset?.hasAudio !== true || element.duration <= 0) {
		return { video: { ...element, sourceAudioStatus: "unavailable" } };
	}
	return {
		video: {
			...element,
			isSourceAudioEnabled: false,
			sourceAudioStatus: "separated",
		},
		audio: {
			...buildSeparatedAudioElement({ sourceElement: element }),
			id: generateUUID(),
			name: `原声 · ${asset.name}`,
			sourceVideoElementId: element.id,
		},
	};
}

export function placeAutoSourceAudio(
	tracks: SceneTracks,
	audio: UploadAudioElement,
): SceneTracks {
	const placement = placeAudioInAvailableTrack(tracks, audio);
	if (!placement) throw new Error("无法创建原声音轨。");
	return placement.updatedTracks;
}

/** The caller supplies only freshly inserted or explicitly replaced pictures. */
export function addAutoSourceAudio({
	tracks,
	videoIds,
	assets,
}: {
	tracks: SceneTracks;
	videoIds: readonly string[];
	assets: readonly Pick<MediaAsset, "id" | "name" | "hasAudio">[];
}): SceneTracks {
	if (!videoIds.length) return tracks;
	const targets = new Set(videoIds);
	let updated = tracks;
	for (const track of [tracks.main, ...tracks.overlay]) {
		if (track.type !== "video") continue;
		for (const element of track.elements) {
			if (element.type !== "video" || !targets.has(element.id)) continue;
			const { video, audio } = prepareAutoSourceAudio({
				element,
				asset: assets.find(({ id }) => id === element.mediaId),
			});
			if (video !== element)
				updated = updateElementInSceneTracks({
					tracks: updated,
					trackId: track.id,
					elementId: video.id,
					update: () => video,
				});
			if (audio) updated = placeAutoSourceAudio(updated, audio);
		}
	}
	return updated;
}

/** Replacing the managed narration must retain independently editable original audio. */
export function replaceNarrationTracks(
	tracks: SceneTracks,
	narration: AudioTrack[],
): AudioTrack[] {
	const originals = tracks.audio.flatMap((track) => {
		const elements = track.elements.filter(
			(element) =>
				element.sourceType === "upload" && element.sourceVideoElementId,
		);
		return elements.length ? [{ ...track, elements }] : [];
	});
	const incoming = new Set(narration.map((track) => track.id));
	return [
		...narration.map((track) => {
			const existing = originals.find(({ id }) => id === track.id);
			if (!existing) return track;
			const members = new Set(track.elements.map(({ id }) => id));
			return {
				...track,
				elements: [
					...track.elements,
					...existing.elements.filter(({ id }) => !members.has(id)),
				],
			};
		}),
		...originals.filter(({ id }) => !incoming.has(id)),
	];
}
