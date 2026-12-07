import { expect, test } from "bun:test";
import { describeScene } from "@/lib/ad-timeline/receipt";
import { reorderAdTracks } from "@/lib/ad-timeline/reorder";
import { collectAudioClips, collectAudioMixSources } from "@/media/audio";
import type { MediaAsset } from "@/media/types";
import { buildDefaultScene } from "@/timeline/scenes";
import type { AudioTrack, VideoElement } from "@/timeline/types";
import { mediaTimeFromSeconds } from "@/wasm";
import { addAutoSourceAudio, replaceNarrationTracks } from "./automatic";
import { canToggleSourceAudio, doesElementHaveEnabledAudio } from "./index";

const time = (seconds: number) => mediaTimeFromSeconds({ seconds });
const asset: MediaAsset = {
	id: "source",
	name: "实拍.mp4",
	type: "video",
	file: new File([], "source.mp4"),
	hasAudio: true,
};

function picture(id: string, start: number, trim: number): VideoElement {
	return {
		id,
		type: "video",
		name: id,
		mediaId: asset.id,
		params: { volume: -4 },
		startTime: time(start),
		duration: time(2),
		trimStart: time(trim),
		trimEnd: time(8 - trim),
		sourceDuration: time(12),
		retime: { rate: 2, maintainPitch: true },
	};
}

function audioTrack(id: string, muted = false): AudioTrack {
	return { id, type: "audio", name: id, elements: [], muted };
}

test("copies each adopted source range and rate into preview and export without playing the embedded sound", async () => {
	const scene = buildDefaultScene({ name: "test", isMain: true });
	scene.tracks.main.elements = [
		picture("first", 0, 1),
		picture("second", 2, 4),
	];
	scene.tracks.audio = [audioTrack("muted", true), audioTrack("ready")];
	const tracks = addAutoSourceAudio({
		tracks: scene.tracks,
		videoIds: ["first", "second"],
		assets: [asset],
	});
	for (const element of tracks.main.elements) {
		if (element.type !== "video") throw new Error("missing test video");
		expect(element.sourceAudioStatus).toBe("separated");
		expect(canToggleSourceAudio(element, asset)).toBe(false);
		expect(doesElementHaveEnabledAudio({ element, mediaAsset: asset })).toBe(
			false,
		);
	}
	expect(tracks.audio[0].elements).toHaveLength(0);
	const sounds = tracks.audio[1].elements;
	expect(sounds).toHaveLength(2);
	for (const [index, sound] of sounds.entries()) {
		const source = scene.tracks.main.elements[index] as VideoElement;
		expect(sound).toMatchObject({
			mediaId: source.mediaId,
			sourceVideoElementId: source.id,
			name: "原声 · 实拍.mp4",
			startTime: source.startTime,
			duration: source.duration,
			trimStart: source.trimStart,
			trimEnd: source.trimEnd,
			sourceDuration: source.sourceDuration,
			retime: source.retime,
		});
	}
	const reopened = structuredClone(tracks);
	for (const collect of [collectAudioClips, collectAudioMixSources]) {
		const mixed = await collect({ tracks: reopened, mediaAssets: [asset] });
		expect(mixed.map(({ timelineElement }) => timelineElement.id)).toEqual(
			sounds.map(({ id }) => id),
		);
	}
});

test("distinguishes silent, unavailable and legacy pictures", () => {
	const scene = buildDefaultScene({ name: "test", isMain: true });
	const silent = { ...picture("silent", 0, 1), mediaId: "silent" };
	const unknown = { ...picture("unknown", 2, 2), mediaId: "unknown" };
	const historical = picture("already-on-track", 4, 3);
	scene.tracks.main.elements = [silent, unknown, historical];
	const tracks = addAutoSourceAudio({
		tracks: scene.tracks,
		videoIds: [silent.id, unknown.id],
		assets: [
			{ ...asset, id: "silent", hasAudio: false },
			{ ...asset, id: "unknown", hasAudio: undefined },
			asset,
		],
	});
	expect(tracks.audio).toHaveLength(0);
	expect(tracks.main.elements[0]).toBe(silent);
	expect(tracks.main.elements[1]).toMatchObject({
		sourceAudioStatus: "unavailable",
	});
	expect(tracks.main.elements[2]).toBe(historical);
	expect(canToggleSourceAudio(historical, asset)).toBe(true);
	expect(
		canToggleSourceAudio({ ...historical, isSourceAudioEnabled: false }, asset),
	).toBe(true);
});

test("replacement preserves independently moved audio and puts overlapping new audio on a different track", () => {
	const scene = buildDefaultScene({ name: "test", isMain: true });
	const video = picture("target", 0, 1);
	scene.tracks.main.elements = [video];
	const original = addAutoSourceAudio({
		tracks: scene.tracks,
		videoIds: [video.id],
		assets: [asset],
	});
	const oldAudio = {
		...original.audio[0].elements[0],
		startTime: time(0.5),
		params: { muted: true },
	};
	original.audio = [{ ...original.audio[0], elements: [oldAudio] }];
	const updated = addAutoSourceAudio({
		tracks: {
			...original,
			main: { ...original.main, elements: [picture("target", 0, 4)] },
		},
		videoIds: [video.id],
		assets: [asset],
	});
	expect(updated.audio).toHaveLength(2);
	expect(updated.audio.flatMap((track) => track.elements)).toContain(oldAudio);
	expect(
		updated.audio
			.flatMap((track) => track.elements)
			.find(({ id }) => id !== oldAudio.id),
	).toMatchObject({ startTime: 0, trimStart: time(4) });
	const narration = audioTrack("narration");
	expect(
		replaceNarrationTracks(updated, [narration]).flatMap(
			(track) => track.elements,
		),
	).toContain(oldAudio);
});

test("reordering pictures keeps their independent source audio at the editor's current positions", () => {
	const scene = buildDefaultScene({ name: "test", isMain: true });
	scene.tracks.main.elements = [picture("a", 0, 1), picture("b", 2, 4)];
	scene.tracks = addAutoSourceAudio({
		tracks: scene.tracks,
		videoIds: ["a", "b"],
		assets: [asset],
	});
	const receipt = describeScene({ scene, assets: [asset] });
	const reordered = reorderAdTracks({
		scene,
		receipt,
		order: ["manual-b", "manual-a"],
	});
	expect(reordered.main.elements.map(({ id }) => id)).toEqual(["b", "a"]);
	expect(reordered.audio[0]).toBe(scene.tracks.audio[0]);
});
