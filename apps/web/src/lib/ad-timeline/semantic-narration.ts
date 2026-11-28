import type { EditorCore } from "@/core";
import { isElementMuted } from "@/timeline/audio-state";
import type { AudioTrack, TextElement, TScene } from "@/timeline/types";
import { TICKS_PER_SECOND, mediaTimeFromSeconds, mediaTime } from "@/wasm";
import { splitAnimationsAtTime } from "@/animation/keyframes";
import { getSourceSpanAtClipTime } from "@/retime/split";
import type { TimelineWindow } from "../../../../../rust/ad-script/semantic-cut";
import {
	countSubtitleCharacters,
	validateSemanticSegments,
	type SemanticCopy,
	type SemanticSegment,
	type SubtitlePlacement,
} from "../../../../../rust/ad-script/semantic-cut";
import type { SemanticTimelineInput } from "../../../../../rust/ad-script/semantic-timeline";

export type SemanticNarrationSource = {
	sceneId: string;
	trackId: string;
	elementId: string;
};

type NarrationEditor = {
	scenes: Pick<EditorCore["scenes"], "getActiveSceneOrNull" | "getScenes">;
	media: Pick<EditorCore["media"], "getAssets">;
	selection: Pick<EditorCore["selection"], "getSelectedElements">;
};

type NarrationInput = {
	editor: NarrationEditor;
	source?: SemanticNarrationSource;
};

type Waiting = {
	status: "waiting";
	source?: SemanticNarrationSource;
	reason: string;
};

type AudioAlignment = NonNullable<SemanticTimelineInput["audioAlignment"]>;

const subtitleInstructions =
	"请在配音所在场景导入与采用稿逐字匹配的 SRT 或 ASS 字幕，再恢复项目任务。";

function importedTracks(scene: TScene) {
	return scene.tracks.overlay.flatMap((track) =>
		track.type === "text" &&
		track.elements.length &&
		track.elements.every(
			(element) => element.subtitleTimingSource === "imported",
		)
			? [track]
			: [],
	);
}

// Only call after the user has requested that this run use an existing narration.
function narrationSource({ editor, source }: NarrationInput) {
	const scene = source
		? editor.scenes.getScenes().find(({ id }) => id === source.sceneId)
		: editor.scenes.getActiveSceneOrNull();
	const selected = source ? [source] : editor.selection.getSelectedElements();
	const audio =
		scene?.tracks.audio.flatMap((track) =>
			track.elements.map((element) => ({ track, element })),
		) ?? [];
	const chosen = audio.filter(({ track, element }) =>
		selected.some(
			({ trackId, elementId }) =>
				track.id === trackId && element.id === elementId,
		),
	);
	const assets = editor.media.getAssets();
	const candidates = (source || chosen.length ? chosen : audio).flatMap(
		({ track, element }) => {
			const asset =
				element.sourceType === "upload" &&
				assets.find(({ id }) => id === element.mediaId);
			return asset &&
				asset.type === "audio" &&
				asset.file &&
				!asset.ephemeral &&
				asset.hasAudio !== false &&
				!track.muted &&
				!isElementMuted({ element }) &&
				Number.isSafeInteger(element.startTime) &&
				element.startTime >= 0 &&
				Number.isSafeInteger(element.duration) &&
				element.duration > 0 &&
				Number.isSafeInteger(element.startTime + element.duration)
				? [{ track, element, asset }]
				: [];
		},
	);
	if (!scene || !candidates.length)
		return {
			status: "waiting",
			source,
			reason: "请在原场景选中一条可播放的已上传配音，再恢复项目任务。",
		} satisfies Waiting;
	if (candidates.length !== 1)
		return {
			status: "waiting",
			reason:
				"找到多条上传音频。请在时间线上选中一条口播配音，再恢复项目任务。",
		} satisfies Waiting;
	const { track, element, asset } = candidates[0];
	const identity = {
		sceneId: scene.id,
		trackId: track.id,
		elementId: element.id,
	};
	const captions = importedTracks(scene);
	if (!captions.length)
		return {
			status: "waiting",
			source: identity,
			reason: "已有配音，等待可靠的文案段和字幕时码。" + subtitleInstructions,
		} satisfies Waiting;
	return {
		status: "ready" as const,
		source: identity,
		track,
		element,
		asset,
		captions,
	};
}

export function readSemanticNarrationSource(input: NarrationInput) {
	const narration = narrationSource(input);
	return narration.status === "waiting"
		? narration
		: { status: "ready" as const, source: narration.source };
}

// Skip wrapping and outer whitespace while keeping the original UTF-16 positions.
function captionCharacters(text: string) {
	const leading = text.length - text.trimStart().length;
	return Array.from(text.trim().matchAll(/[ \t]*[\r\n]+[ \t]*|[\s\S]/gu))
		.filter(([character]) => !/[\r\n]/u.test(character))
		.map(({ 0: character, index }) => ({ character, offset: leading + index }));
}

function alignCaptions({
	cues,
	segments,
	start,
	end,
}: {
	cues: TextElement[];
	segments: SemanticSegment[];
	start: number;
	end: number;
}): AudioAlignment | undefined {
	const ordered = [...cues].sort((a, b) => a.startTime - b.startTime);
	const alignment: AudioAlignment = [];
	let cueIndex = 0;
	let previousEnd = start;
	for (const segment of segments) {
		const sourceCharacters = captionCharacters(segment.text);
		const subtitles: SubtitlePlacement[] = [];
		let cursor = 0;
		let rangeStart = segment.range.start;
		while (cursor < sourceCharacters.length) {
			const cue = ordered[cueIndex++];
			const text = cue?.params.content;
			if (typeof text !== "string") return;
			const count = countSubtitleCharacters(text);
			const characters = captionCharacters(text);
			const cueEnd = cue.startTime + cue.duration;
			if (
				count < 4 ||
				count > 18 ||
				!Number.isSafeInteger(cue.startTime) ||
				!Number.isSafeInteger(cueEnd) ||
				cue.startTime < previousEnd ||
				cueEnd <= cue.startTime ||
				cueEnd > end ||
				!characters.every(
					({ character }, index) =>
						sourceCharacters[cursor + index]?.character === character,
				)
			)
				return;
			cursor += characters.length;
			while (sourceCharacters[cursor]?.character.trim() === "") cursor++;
			const next = sourceCharacters[cursor];
			const rangeEnd = next
				? segment.range.start + next.offset
				: segment.range.end;
			subtitles.push({
				range: { start: rangeStart, end: rangeEnd },
				timeline: {
					startSec: cue.startTime / TICKS_PER_SECOND,
					endSec: cueEnd / TICKS_PER_SECOND,
				},
			});
			previousEnd = cueEnd;
			rangeStart = rangeEnd;
		}
		const first = subtitles[0];
		const last = subtitles.at(-1);
		if (!first || !last) return;
		alignment.push({
			segmentId: segment.id,
			timeline: {
				startSec: first.timeline.startSec,
				endSec: last.timeline.endSec,
			},
			subtitles,
		});
	}
	return cueIndex === ordered.length ? alignment : undefined;
}

export function resolveSemanticNarration({
	copy,
	segments,
	...input
}: NarrationInput & { copy: SemanticCopy; segments: SemanticSegment[] }) {
	const narration = narrationSource(input);
	if (narration.status === "waiting") return narration;
	validateSemanticSegments(copy, segments);
	const { source, track, element, asset, captions } = narration;
	const matches = captions.flatMap((captionTrack) => {
		const alignment = alignCaptions({
			cues: captionTrack.elements,
			segments,
			start: element.startTime,
			end: element.startTime + element.duration,
		});
		return alignment ? [{ captionTrack, alignment }] : [];
	});
	if (matches.length !== 1)
		return {
			status: "waiting",
			source,
			reason: matches.length
				? "找到多条对齐的字幕轨。请在配音所在场景保留一条可靠字幕轨，再恢复项目任务。"
				: "字幕时码尚未可靠对齐。每卡须为原文的 4–18 字，按顺序位于对应配音范围内。" +
					subtitleInstructions,
		} satisfies Waiting;
	const { captionTrack, alignment: audioAlignment } = matches[0];
	const audioTracks: AudioTrack[] = [{ ...track, elements: [element] }];
	// OPFS gives stored imports a different modification time from the original file.
	const fingerprint = JSON.stringify([
		source,
		asset.id,
		asset.file.size,
		asset.duration,
		copy.revision,
		{ ...element, buffer: undefined },
		captionTrack.id,
		audioAlignment,
	]);
	return {
		status: "aligned" as const,
		source,
		audioTracks,
		audioAlignment,
		endSec: (element.startTime + element.duration) / TICKS_PER_SECOND,
		fingerprint,
	};
}


/** Apply only the explicitly omitted narration windows to the working copy. */
export function omitNarrationWindows(
	aligned: Extract<
		ReturnType<typeof resolveSemanticNarration>,
		{ status: "aligned" }
	>,
	omissions: { segmentId: string; window: TimelineWindow }[],
) {
	if (!omissions.length) return aligned;
	const cuts = omissions
		.map(({ segmentId, window }) => {
			const original = aligned.audioAlignment.find(
				(row) => row.segmentId === segmentId,
			)?.timeline;
			if (
				!original ||
				original.startSec !== window.startSec ||
				original.endSec !== window.endSec
			)
				throw new Error("该段配音的对齐时码已变化，请核对新的配音范围。");
			return {
				start: mediaTimeFromSeconds({ seconds: window.startSec }),
				end: mediaTimeFromSeconds({ seconds: window.endSec }),
			};
		})
		.sort((a, b) => a.start - b.start);
	const source = aligned.audioTracks[0].elements[0];
	const sourceEnd = source.startTime + source.duration;
	let cursor = source.startTime;
	let removed = 0;
	const elements: (typeof aligned.audioTracks)[0]["elements"] = [];
	const append = (end: number) => {
		if (end <= cursor) return;
		const begin = cursor - source.startTime,
			finish = end - source.startTime;
		const span = (ticks: number) =>
			Math.round(
				getSourceSpanAtClipTime({ clipTime: ticks, retime: source.retime }),
			);
		const afterStart = begin
			? splitAnimationsAtTime({
					animations: source.animations,
					splitTime: mediaTime({ ticks: begin }),
				}).rightAnimations
			: source.animations;
		const duration = mediaTime({ ticks: end - cursor });
		elements.push({
			...source,
			id: begin ? source.id + "/from/" + begin : source.id,
			startTime: mediaTime({ ticks: cursor - removed }),
			duration,
			trimStart: mediaTime({ ticks: source.trimStart + span(begin) }),
			trimEnd: mediaTime({
				ticks: source.trimEnd + span(source.duration) - span(finish),
			}),
			animations:
				end === sourceEnd
					? afterStart
					: splitAnimationsAtTime({
							animations: afterStart,
							splitTime: duration,
						}).leftAnimations,
		});
	};
	for (const cut of cuts) {
		if (cut.start < cursor || cut.end <= cut.start || cut.end > sourceEnd)
			throw new Error("配音省略范围超出可核验的源音轨。");
		append(cut.start);
		removed += cut.end - cut.start;
		cursor = cut.end;
	}
	append(sourceEnd);
	const shift = (seconds: number) => {
		const tick = mediaTimeFromSeconds({ seconds });
		const delta = cuts.reduce(
			(sum, cut) => sum + Math.max(0, Math.min(tick, cut.end) - cut.start),
			0,
		);
		return (tick - delta) / TICKS_PER_SECOND;
	};
	const shiftWindow = (w: TimelineWindow) => ({
		startSec: shift(w.startSec),
		endSec: shift(w.endSec),
	});
	return {
		...aligned,
		endSec: shift(aligned.endSec),
		audioTracks: [{ ...aligned.audioTracks[0], elements }],
		audioAlignment: aligned.audioAlignment.map((row) => ({
			...row,
			timeline: shiftWindow(row.timeline),
			subtitles: row.subtitles.map((card) => ({
				...card,
				timeline: shiftWindow(card.timeline),
			})),
		})),
	};
}
