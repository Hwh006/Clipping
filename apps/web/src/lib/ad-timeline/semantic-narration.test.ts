import { expect, test } from "bun:test";
import type { MediaAsset } from "@/media/types";
import { buildDefaultScene } from "@/timeline/scenes";
import type {
	ElementRef,
	TextElement,
	UploadAudioElement,
} from "@/timeline/types";
import { mediaTimeFromSeconds } from "@/wasm";
import type {
	SemanticCopy,
	SemanticSegment,
} from "../../../../../rust/ad-script/semantic-cut";
import {
	omitNarrationWindows,
	readSemanticNarrationSource,
	resolveSemanticNarration,
} from "./semantic-narration";

const time = (seconds: number) => mediaTimeFromSeconds({ seconds });

function fixture() {
	const scene = buildDefaultScene({ name: "配音所在场景", isMain: true });
	const other = buildDefaultScene({ name: "另一个场景", isMain: false });
	let active = scene;
	const selected: ElementRef[] = [];
	const audio: UploadAudioElement = {
		type: "audio",
		sourceType: "upload",
		id: "narration",
		mediaId: "speech-file",
		name: "口播",
		startTime: time(1),
		duration: time(5),
		trimStart: time(0.8),
		trimEnd: time(0.2),
		sourceDuration: time(6),
		params: { muted: false },
	};
	const assets: MediaAsset[] = [
		{
			id: audio.mediaId,
			name: "speech.wav",
			type: "audio",
			duration: 6,
			file: new File(["audio"], "speech.wav", { lastModified: 1 }),
		},
	];
	const text = ["这是厨房剪刀。 \n全貌后看近景。\n", "操作轻松顺手。"];
	const copy: SemanticCopy = {
		text: text.join(""),
		skuId: "sku",
		revision: 2,
		source: "user",
		retain: [],
	};
	let offset = 0;
	const segments: SemanticSegment[] = text.map((value, i) => {
		const start = offset;
		offset += value.length;
		return {
			id: "segment-" + i,
			range: { start, end: offset },
			text: value,
			meaning: value,
			criteriaRevision: 1,
			targets: [
				{ id: "target-" + i, description: value, level: "must", tags: [] },
			],
		};
	});
	const cues: TextElement[] = [
		["全貌后看近景。", 3, 1],
		["这是厨房\n剪刀。", 1.2, 1.3],
		["操作轻松顺手。", 4.5, 1],
	].map(([content, start, duration], i) => ({
		type: "text",
		id: "cue-" + i,
		name: "字幕",
		subtitleTimingSource: "imported",
		startTime: time(Number(start)),
		duration: time(Number(duration)),
		trimStart: time(0),
		trimEnd: time(0),
		params: { content },
	}));
	scene.tracks.audio.push({
		id: "speech",
		name: "配音",
		type: "audio",
		muted: false,
		elements: [audio],
	});
	scene.tracks.overlay.push({
		id: "captions",
		name: "字幕",
		type: "text",
		hidden: false,
		elements: cues,
	});
	const editor = {
		scenes: {
			getActiveSceneOrNull: () => active,
			getScenes: () => [scene, other],
		},
		selection: { getSelectedElements: () => selected },
		media: { getAssets: () => assets },
	};
	return {
		editor,
		scene,
		audio,
		cues,
		assets,
		selected,
		copy,
		segments,
		switchScene: () => {
			active = other;
		},
	};
}

test("imports actual cue timing into exact adopted ranges and keeps pinned narration across scene switches", () => {
	const context = fixture();
	const result = resolveSemanticNarration(context);
	expect(result.status).toBe("aligned");
	if (result.status === "waiting") return;
	expect(result.audioTracks[0].elements).toEqual([context.audio]);
	const first = result.audioAlignment[0];
	expect(first.timeline).toEqual({ startSec: 1.2, endSec: 4 });
	expect(
		first.subtitles.map(({ range }) =>
			context.copy.text.slice(range.start, range.end),
		),
	).toEqual(["这是厨房剪刀。 \n", "全貌后看近景。\n"]);
	expect(first.subtitles.map(({ timeline }) => timeline)).toEqual([
		{ startSec: 1.2, endSec: 2.5 },
		{ startSec: 3, endSec: 4 },
	]);
	expect(result.audioAlignment[1].timeline).toEqual({
		startSec: 4.5,
		endSec: 5.5,
	});
	context.switchScene();
	expect(readSemanticNarrationSource(context).status).toBe("waiting");
	context.assets[0].file = new File(["audio"], "speech-file", { lastModified: 2 });
	const resumed = resolveSemanticNarration({
		...context,
		source: result.source,
	});
	expect(resumed.status === "aligned" && resumed.fingerprint).toBe(
		result.fingerprint,
	);
	context.audio.trimStart = time(0.9);
	const changed = resolveSemanticNarration({
		...context,
		source: result.source,
	});
	expect(changed.status === "aligned" && changed.fingerprint).not.toBe(
		result.fingerprint,
	);
});

test("waits for imported cues and rejects changed punctuation, overlapping cues, and timing outside the audio", () => {
	const context = fixture();
	const middle = context.cues[0];
	delete middle.subtitleTimingSource;
	const absent = readSemanticNarrationSource(context);
	expect(absent).toMatchObject({
		status: "waiting",
		source: { elementId: "narration" },
	});
	middle.subtitleTimingSource = "imported";
	middle.params.content = "全貌后看近景！";
	expect(resolveSemanticNarration(context).status).toBe("waiting");
	middle.params.content = "全貌后看近景。";
	middle.startTime = time(2.4);
	expect(resolveSemanticNarration(context).status).toBe("waiting");
	middle.startTime = time(3);
	context.cues[2].duration = time(2);
	expect(resolveSemanticNarration(context).status).toBe("waiting");
});

test("does not guess timings for a cue spanning multiple narration segments", () => {
	const context = fixture();
	context.cues[0].params.content = "全貌后看近景。操作轻松顺手。";
	context.cues.pop();
	expect(resolveSemanticNarration(context).status).toBe("waiting");
});

test("requires an unambiguous uploaded audio element and never switches a pinned source", () => {
	const { scene, assets, audio, selected, ...context } = fixture();
	const track = scene.tracks.audio[0];
	const video = { ...audio, id: "source-audio", mediaId: "video-file" };
	assets.push({ ...assets[0], id: video.mediaId, type: "video" });
	track.elements.push(video, {
		...audio,
		id: "music",
		sourceType: "library",
		sourceUrl: "/library/song",
	});
	const initial = readSemanticNarrationSource(context);
	expect(initial).toMatchObject({
		status: "ready",
		source: { elementId: "narration" },
	});
	const duplicate = { ...audio, id: "other-upload", mediaId: "other-file" };
	assets.push({ ...assets[0], id: duplicate.mediaId });
	track.elements.push(duplicate);
	expect(readSemanticNarrationSource(context).status).toBe("waiting");
	selected.push({ trackId: track.id, elementId: audio.id });
	expect(readSemanticNarrationSource(context)).toMatchObject({
		status: "ready",
		source: { elementId: audio.id },
	});
	assets.shift();
	if (initial.status === "waiting") return;
	expect(
		readSemanticNarrationSource({ ...context, source: initial.source }),
	).toMatchObject({ status: "waiting", source: initial.source });
	selected.splice(0);
	expect(readSemanticNarrationSource(context)).toMatchObject({
		status: "ready",
		source: { elementId: duplicate.id },
	});
	duplicate.params = { muted: true };
	expect(readSemanticNarrationSource(context).status).toBe("waiting");
});

test("skipping an aligned segment trims only the working audio and shifts later cues equally", () => {
	const context = fixture();
	const aligned = resolveSemanticNarration(context);
	if (aligned.status !== "aligned")
		throw Error("fixture has no aligned narration");
	const source = structuredClone(context.audio);
	const result = omitNarrationWindows(aligned, [
		{ segmentId: "segment-0", window: { startSec: 1.2, endSec: 4 } },
	]);
	expect(context.audio).toEqual(source);
	expect(result.endSec).toBe(3.2);
	expect(result.audioAlignment[1].timeline).toEqual({
		startSec: 1.7,
		endSec: 2.7,
	});
	const [begin, end] = result.audioTracks[0].elements;
	expect([
		begin.startTime,
		begin.duration,
		begin.trimStart,
		begin.trimEnd,
	]).toEqual([time(1), time(0.2), time(0.8), time(5)]);
	expect([end.startTime, end.duration, end.trimStart, end.trimEnd]).toEqual([
		time(1.2),
		time(2),
		time(3.8),
		time(0.2),
	]);
	expect(end.id).not.toBe(begin.id);
	expect(end).toMatchObject({ mediaId: source.mediaId, sourceType: "upload" });
	expect(() =>
		omitNarrationWindows(aligned, [
			{ segmentId: "segment-0", window: { startSec: 1, endSec: 4 } },
		]),
	).toThrow();
});
