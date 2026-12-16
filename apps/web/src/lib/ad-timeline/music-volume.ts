import { getElementVolume, isElementMuted } from "@/timeline/audio-state";
import type { AudioElement, ElementRef, SceneTracks } from "@/timeline/types";
import type { MediaAsset } from "@/media/types";
import { isLeafChannelData } from "@/animation/channel-data";
import type { ChannelData, ScalarChannel } from "@/animation/types";
import type { MusicChange, MusicClip } from "../../../../../rust/ad-script/music-volume";

function isVolumeChannel(channel: ChannelData): channel is ScalarChannel {
	return isLeafChannelData(channel) && channel.keys.every(key => typeof key.value === "number");
}

function volumeChannel(element: AudioElement): ScalarChannel | undefined {
	const volume = element.animations?.volume;
	if (!volume) return;
	if (!isVolumeChannel(volume))
		throw new Error("无法读取音量关键帧，请在时间线上核对。");
	return volume;
}

export function readMusicClips({ tracks, assets, narrationId, selected = [] }: {
	tracks: SceneTracks; assets: MediaAsset[]; narrationId?: string; selected?: ElementRef[];
}): MusicClip[] {
	return tracks.audio.flatMap(track => track.elements.map(element => {
		const asset = element.sourceType === "upload" ? assets.find(a => a.id === element.mediaId) : undefined;
		return {
			trackId: track.id, trackName: track.name, elementId: element.id,
			media: element.sourceType === "upload" ? element.mediaId : element.sourceUrl, name: element.name,
			narration: element.id === narrationId || !!asset?.generatedNarration,
			sourceAudio: element.sourceType === "upload" && Boolean(element.sourceVideoElementId || asset?.type === "video"),
			muted: track.muted || isElementMuted({ element }),
			available: Number.isSafeInteger(element.startTime) && element.startTime >= 0 &&
				Number.isSafeInteger(element.duration) && element.duration > 0 &&
				(element.sourceType === "library" ? Boolean(element.sourceUrl) :
				Boolean(asset?.type === "audio" && asset.file && !asset.ephemeral && asset.hasAudio !== false)),
			selected: selected.some(row => row.trackId === track.id && row.elementId === element.id),
			gain: { db: getElementVolume({ element }), keys: volumeChannel(element)?.keys.map(key => key.value) ?? [] },
		};
	}));
}

export function applyMusicVolume({ tracks, changes }: { tracks: SceneTracks; changes: MusicChange[] }): SceneTracks {
	return { ...tracks, audio: tracks.audio.map(track => ({
		...track, elements: track.elements.map(element => {
			const change = changes.find(c => c.elementId === element.id && c.trackId === track.id);
			if (!change) return element;
			const channel = volumeChannel(element);
			return {
				...element,
				params: { ...element.params, volume: change.after.db },
				...(channel && { animations: { ...element.animations, volume: {
					...channel, keys: channel.keys.map((key, i) => ({ ...key, value: change.after.keys[i] })),
				} } }),
			};
		}),
	})) };
}
