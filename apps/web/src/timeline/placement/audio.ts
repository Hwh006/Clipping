import type { AudioElement, SceneTracks } from "@/timeline/types";
import { applyPlacement } from "./apply";
import { canPlaceTimeSpansOnTrack } from "./overlap";
import { resolveTrackPlacement } from "./resolve";

export function placeAudioInAvailableTrack(
	tracks: SceneTracks,
	element: AudioElement,
) {
	const timeSpans = [
		{ startTime: element.startTime, duration: element.duration },
	];
	const available = tracks.audio.find(
		(track) => !track.muted && canPlaceTimeSpansOnTrack({ track, timeSpans }),
	);
	const placementResult = resolveTrackPlacement({
		tracks,
		trackType: "audio",
		timeSpans,
		strategy: available
			? { type: "explicit", trackId: available.id }
			: { type: "alwaysNew", position: "highest" },
	});
	return placementResult
		? applyPlacement({ tracks, placementResult, elements: [element] })
		: null;
}
