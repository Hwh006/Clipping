import { expect, test } from "bun:test";
import type { MediaAsset } from "@/media/types";
import { resolveEffectiveAudioGain } from "@/timeline/audio-state";
import { VOLUME_DB_MIN, VOLUME_DB_MAX } from "@/timeline/audio-constants";
import { buildDefaultScene } from "@/timeline/scenes";
import type { UploadAudioElement } from "@/timeline/types";
import { mediaTimeFromSeconds } from "@/wasm";
import { musicVolumeChanges, verifyMusicChanges } from "../../../../../rust/ad-script/music-volume";
import { semanticEditRequest } from "../../../../../rust/ad-script/semantic-edit-request";
import { startRolling, stepRolling } from "../../../../../rust/ad-script/rolling-core";
import { applyMusicVolume, readMusicClips } from "./music-volume";
import { timelineRevision } from "./receipt";

const time = (seconds: number) => mediaTimeFromSeconds({ seconds });
const bounds = { min: VOLUME_DB_MIN, max: VOLUME_DB_MAX };
function fixture() {
	const { tracks } = buildDefaultScene({ name: "回读版本", isMain: false });
	const bgm: UploadAudioElement = {
		type: "audio", id: "clip", name: "曲目", sourceType: "upload", mediaId: "song",
		params: { volume: -4 }, startTime: time(2), duration: time(6), trimStart: time(1), trimEnd: time(0),
		animations: { volume: { keys: [
			{ id: "a", time: time(0), value: -9, tangentMode: "auto", segmentToNext: "linear" },
			{ id: "b", time: time(5), value: -2, tangentMode: "auto", segmentToNext: "linear" },
		] } },
	};
	const narration: UploadAudioElement = { ...bgm, id: "voice", mediaId: "speech" };
	const original: UploadAudioElement = { ...bgm, id: "source", mediaId: "video", sourceVideoElementId: "scene-video" };
	tracks.audio.push(
		{ id: "music", name: "背景音乐", type: "audio", elements: [bgm], muted: false },
		{ id: "vox", name: "声音", type: "audio", elements: [narration, original], muted: false },
	);
	const assets: MediaAsset[] = ["song", "speech"].map(id => ({
		id, name: id, file: new File(["data"], id, { lastModified: 100 }), duration: 7, type: "audio",
	}));
	return { tracks, assets, clips: readMusicClips({ tracks, assets, narrationId: "voice" }) };
}

test("recognizes an explicit relative gain, preview and undo, leaving discussions and mixed edits alone", () => {
	expect(semanticEditRequest("将背景音乐音量降低到原来的 50%")).toEqual({ kind: "music_volume", factor: 0.5, preview: false });
	expect(semanticEditRequest("预览：把 V2 的 BGM 调到一半")).toEqual({ kind: "music_volume", factor: 0.5, preview: true, version: 2 });
	expect(semanticEditRequest("撤销上次背景音乐调整")).toMatchObject({ kind: "undo", filter: "music_volume" });
	for (const message of ["不要将背景音乐音量降低到原来的 50%", "把背景音乐调到一半并换掉开头", "把配乐调到0%", "配乐调到一半可以吗？"])
		expect(semanticEditRequest(message)?.kind).not.toBe("music_volume");
});

test("enforces an independent readable audio track and verifies the bound clip on readback", () => {
	const { tracks, assets, clips } = fixture();
	const change = musicVolumeChanges(clips, 0.5, bounds);
	expect(change.map(c => c.elementId)).toEqual(["clip"]);
	expect(() => musicVolumeChanges(clips.slice(1).map(c => ({ ...c, selected: true })), 0.5, bounds)).toThrow("没有定位");
	expect(() => musicVolumeChanges([...clips, { ...clips[0], trackId: "second" }], 0.5, bounds)).toThrow("多条");
	expect(() => musicVolumeChanges([...clips, { ...clips[1], trackId: "music" }], 0.5, bounds)).toThrow("独立音轨");
	expect(() => musicVolumeChanges(readMusicClips({ tracks, assets: assets.slice(1) }), 0.5, bounds)).toThrow("不可读");
	expect(() => musicVolumeChanges([{ ...clips[0], gain: { db: -1, keys: [-58] } }], 0.5, bounds)).toThrow("超出");
	expect(() => verifyMusicChanges(clips, change, "after")).toThrow("已变化");
	expect(() => verifyMusicChanges([{ ...clips[0], media: "new" }], change, "before")).toThrow("已变化");
	tracks.audio[0].name = "音频";
	const selected = readMusicClips({ tracks, assets, narrationId: "voice", selected: [{ trackId: "music", elementId: "clip" }] });
	expect(musicVolumeChanges(selected, 0.5, bounds)).toEqual(change);
});

test("an adjustment halves effective gain, retains envelopes, and cannot skip review if the picture changes", () => {
	const { tracks, assets, clips } = fixture();
	const baseline = timelineRevision(tracks);
	const changes = musicVolumeChanges(clips, 0.5, bounds);
	const result = applyMusicVolume({ tracks, changes });
	const saved = structuredClone(result);
	expect(saved.main).toEqual(tracks.main);
	expect(saved.overlay).toEqual(tracks.overlay);
	expect(saved.audio[1]).toEqual(tracks.audio[1]);
	expect(saved.audio[0].elements[0].params.volume).toBeCloseTo(-10.020599913, 8);
	for (const localTime of [0, 1, 2.5, 4, 5.5]) {
		const gain = resolveEffectiveAudioGain({ element: tracks.audio[0].elements[0], localTime });
		expect(resolveEffectiveAudioGain({ element: saved.audio[0].elements[0], localTime })).toBeCloseTo(gain * 0.5, 6);
	}
	verifyMusicChanges(readMusicClips({ tracks: saved, assets }), changes, "after");
	const reversed = changes.map(c => ({ ...c, before: c.after, after: c.before }));
	expect(applyMusicVolume({ tracks: saved, changes: reversed })).toEqual(tracks);
	const expectedRevision = timelineRevision(saved);
	expect(expectedRevision).not.toBe(baseline);
	const patch = { sourceSceneId: "source", changes, expectedRevision };
	const init = startRolling({ projectId: "p", taskId: "t", runId: "op", sceneId: "result", attempt: 1, mode: "adjust", targets: ["source"] });
	const planned = stepRolling(init, { type: "plan", segmentId: "source", detail: { action: "music_volume", factor: 0.5 } });
	const proposal = { type: "submit" as const, patch, baseline, beforePictures: [tracks.main], afterPictures: [saved.main] };
	expect(stepRolling(planned, { ...proposal, afterPictures: [{ ...saved.main, hidden: true }] }).phase).toBe("reflecting");
	const ready = stepRolling(planned, proposal);
	expect(ready.reflect?.result).toBe("skipped");
	const fingerprint = ready.proposal!.fingerprint;
	const writing = stepRolling(ready, { type: "write", actor: "main", operationId: "op", fingerprint, baseline, patch });
	const done = stepRolling(writing, { type: "receipt", result: "success", operationId: "op", fingerprint, revision: expectedRevision });
	expect(done.receipts[0].revision).toBe(expectedRevision);
	expect(done.phase).toBe("completed");
});
