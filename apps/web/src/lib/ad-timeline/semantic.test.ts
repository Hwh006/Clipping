import { describe, expect, mock, test } from "bun:test";
import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import type { TProjectSettings } from "@/project/types";
import type { TScene } from "@/timeline/types";
import {
	buildLibraryAudioElement,
	buildTextElement,
} from "@/timeline/element-utils";
import { buildDefaultScene } from "@/timeline/scenes";
import { mediaTime, TICKS_PER_SECOND, ZERO_MEDIA_TIME } from "@/wasm";
import { assembleSemanticTimeline } from "../../../../../rust/ad-script/semantic-timeline";
import type {
	SemanticCopy,
	SemanticSegment,
	SemanticVideoVersion,
	SegmentSelection,
	VerifiedPicture,
} from "../../../../../rust/ad-script/semantic-cut";
import { countSubtitleCharacters } from "../../../../../rust/ad-script/semantic-cut";
import { generateSemanticTimeline, readSemanticTimeline } from "./semantic";
import {
	publishSemanticRevision,
	semanticPictureExpansionImpact,
} from "./semantic-revision";
import { timelineRevision } from "./receipt";
import { nativeEditTarget, type NativeEditPatch } from "./native-project-edit";
import type { AdTimelineClip } from "./types";

function fixture() {
	const projectId = "project";
	const taskId = "task";
	const copyRevision = 5;
	const arrangementRevision = 2;
	const content = [
		"剪刀全貌和近景。",
		"这个目标暂时缺少素材。\n",
		"接着看剪蟹效果。",
	];
	const copy: SemanticCopy = {
		text: content.join(""),
		source: "user",
		retain: [],
		skuId: "sku",
		revision: copyRevision,
	};
	let offset = 0;
	const segments: SemanticSegment[] = content.map((text, index) => {
		const start = offset;
		offset += text.length;
		return {
			id: `segment${index}`,
			criteriaRevision: 3,
			range: { start, end: offset },
			text,
			meaning: text,
			targets: [
				{ id: `target${index}`, description: text, level: "must", tags: [] },
			],
		};
	});
	const picture = ({
		id,
		targetId,
		start,
		duration = 0.5,
	}: {
		id: string;
		targetId: string;
		start: number;
		duration?: number;
	}): VerifiedPicture => ({
		id,
		source: {
			clipId: `clip-${id}`,
			assetId: `source-${id}`,
			skuId: copy.skuId,
			publishedRunId: "pub",
			sourceName: `${id}.mp4`,
			sourceFingerprint: `hash-${id}`,
			sourceIn: start,
			sourceOut: start + duration,
		},
		description: `可见 ${id}`,
		reason: "原片实帧",
		targetIds: [targetId],
		evidence: [
			{
				id: 0,
				assetId: `source-${id}`,
				publishedRunId: "pub",
				requestedAtSec: start + 0.1,
				frameAtSec: start + 0.1,
				frameRef: "frame",
			},
		],
	});
	const sourcePictures = [
		[
			picture({ id: "a", targetId: "target0", start: 1 }),
			picture({ id: "b", targetId: "target0", start: 2, duration: 1.5 }),
		],
		[picture({ id: "d", targetId: "target1", start: 0.5, duration: 2 })],
		[picture({ id: "c", targetId: "target2", start: 0.5, duration: 2 })],
	];
	const selections: SegmentSelection[] = segments.map((segment, index) => ({
		projectId,
		taskId,
		copyRevision,
		segmentId: segment.id,
		criteriaRevision: segment.criteriaRevision,
		publishRevision: "test-published",
		pictures: sourcePictures[index],
		coverage: [
			{
				targetId: segment.targets[0].id,
				status: "covered",
				pictureIds: sourcePictures[index].map(({ id }) => id),
			},
		],
	}));
	const arrangement = assembleSemanticTimeline({
		projectId,
		taskId,
		copy,
		revision: arrangementRevision,
		segments,
		selections,
		captions: segments.map(({ id, range }) => ({
			segmentId: id,
			ranges: [range],
		})),
	});
	const assets: MediaAsset[] = sourcePictures.flat().map(({ source, id }) => ({
		id: `editor-${id}`,
		name: `${id}.mp4`,
		type: "video",
		duration: 12,
		file: new File([], `${id}.mp4`),
		adSource: {
			key: `/source/${id}`,
			sourceUrl: `/source/${id}`,
			sourceAssetId: source.assetId,
			sourceName: source.sourceName,
			skuId: source.skuId,
			offset: 0,
		},
	}));
	const resolveClip = async ({
		source,
		id,
	}: VerifiedPicture): Promise<AdTimelineClip> => ({
		id: source.clipId,
		sourceAssetId: source.assetId,
		skuId: source.skuId,
		productId: "product",
		label: id,
		sourceName: source.sourceName,
		sourceUrl: `/source/${id}`,
		previewUrl: `/source/${id}`,
		outputKind: "clip_index",
		tags: [],
		sourceIn: source.sourceIn,
		sourceOut: source.sourceOut,
	});
	const main = buildDefaultScene({ name: "主场景", isMain: true });
	let scenes = [main];
	let saved: TScene[] = [];
	let active = main.id;
	const project: { metadata: { id: string }; settings: TProjectSettings } = {
		metadata: { id: projectId },
		settings: {
			canvasSize: { width: 1080, height: 1920 },
			background: { type: "color", color: "#000000" },
			fps: { numerator: 30, denominator: 1 },
		},
	};
	const save = mock(async () => {
		saved = structuredClone(scenes);
	});
	const editor = {
		project: {
			getActive: () => project,
			getActiveOrNull: () => project,
			saveCurrentProject: save,
			updateSettings: async ({
				settings,
			}: {
				settings: Partial<TProjectSettings>;
			}) => {
				project.settings = { ...project.settings, ...settings };
			},
		},
		media: { getAssets: () => assets },
		playback: { pause: () => {}, seek: () => {} },
		scenes: {
			getScenes: () => scenes,
			getActiveScene: () => scenes.find(({ id }) => id === active)!,
			getActiveSceneOrNull: () => scenes.find(({ id }) => id === active),
			setScenes: ({
				scenes: updated,
				activeSceneId,
			}: {
				scenes: TScene[];
				activeSceneId: string;
			}) => {
				scenes = updated;
				active = activeSceneId;
			},
			switchToScene: async ({ sceneId }: { sceneId: string }) => {
				active = sceneId;
			},
		},
	};
	return {
		save,
		saved: () => saved,
		current: () => scenes,
		assets,
		picture,
		content,
		write: {
			// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- fixture implements the editor methods exercised by native generation
			editor: editor as unknown as EditorCore,
			sceneId: "generated",
			operationId: "operation",
			arrangement,
			resolveClip,
			mediaTaskId: taskId,
			expected: { projectId, taskId, copyRevision, arrangementRevision },
		},
	};
}

function savedVersion({
	receipt,
	scene,
	arrangement,
	number,
}: {
	receipt: Awaited<ReturnType<typeof generateSemanticTimeline>>;
	scene: TScene;
	arrangement: ReturnType<typeof assembleSemanticTimeline>;
	number: number;
}): SemanticVideoVersion<{ scene: TScene; settings: TProjectSettings }> {
	return {
		format: "semantic-cut-v1",
		number,
		operationId: receipt.generation.operationId,
		sceneId: scene.id,
		revision: receipt.revision,
		createdAt: 1,
		arrangement,
		segmentElements: receipt.segmentElements,
		snapshot: { scene, settings: receipt.generation.settings },
	};
}

describe("native semantic timeline", () => {
	test("estimated millisecond rounding leaves adjacent native video and subtitle endpoints on the identical tick", async () => {
		const { write, saved } = fixture();
		const base = write.arrangement;
		const first = base.segments[0];
		const duration = Math.floor(countSubtitleCharacters(first.text) / 6 * 1000) / 1000;
		const selected = first.selection;
		Object.assign(selected, { protocol: "v3.3", mode: "generate", skuId: base.copy.skuId });
		const [a, b] = selected.pictures;
		b.source.sourceOut = b.source.sourceIn + duration - (a.source.sourceOut - a.source.sourceIn);
		for (const p of selected.pictures) {
			p.sourceDurationSec = 12;
			p.evidence[0].playbackRole = "playback";
			p.evidence.push({ ...p.evidence[0], id: 1, frameAtSec: p.source.sourceIn + 0.2, requestedAtSec: p.source.sourceIn + 0.2 });
		}
		const arrangement = assembleSemanticTimeline({ ...base, selections: base.segments.map(s => s.selection),
			captions: base.segments.map(s => ({ segmentId: s.id, ranges: s.subtitles.map(c => c.range) })) });
		await generateSemanticTimeline({ ...write, arrangement });
		const restored = readSemanticTimeline({ scene: saved()[1], operationId: write.operationId, arrangement });
		const [actual, next] = restored.segmentElements;
		const end = actual.pictures.at(-1)!.timeline.endSec;
		expect(end).toBe(next.pictures[0].timeline.startSec);
		expect(end).toBe(actual.subtitles.at(-1)!.timeline.endSec);
		expect(actual.pictures.at(-1)!.source.sourceOut).toBeCloseTo(b.source.sourceOut, 5);
	});
	test("writes independent editable original subtitles and multiple pictures, and reads the same saved source ranges once", async () => {
		const { write, save, saved, content } = fixture();
		const [receipt, joined] = await Promise.all([
			generateSemanticTimeline(write),
			generateSemanticTimeline(write),
		]);
		expect(receipt).toEqual(joined);
		expect(save).toHaveBeenCalledTimes(1);
		const scene = saved()[1];
		expect(scene.tracks.main.elements).toHaveLength(4);
		expect(scene.tracks.overlay[0].type).toBe("text");
		const persisted = readSemanticTimeline({
			scene,
			operationId: write.operationId,
			arrangement: write.arrangement,
		});
		expect(persisted.segmentElements).toEqual(receipt.segmentElements);
		expect(persisted.shots.map((shot) => shot.subtitles?.[0].text)).toEqual(
			content,
		);
		expect(
			persisted.segmentElements[0].pictures.map(({ source }) => source),
		).toEqual([
			expect.objectContaining({ sourceName: "a.mp4", sourceIn: 1, sourceOut: 1.5 }),
			expect.objectContaining({ sourceName: "b.mp4", sourceIn: 2, sourceOut: 3.5 }),
		]);
		expect(persisted.segmentElements[1].pictures).toHaveLength(1);
		expect(persisted.segmentElements[2].pictures[0].timeline.startSec).toEqual(
			persisted.segmentElements[1].pictures[0].timeline.endSec,
		);
		const replay = await generateSemanticTimeline(write);
		expect(replay).toEqual(receipt);
		expect(save).toHaveBeenCalledTimes(1);
		await expect(
			generateSemanticTimeline({ ...write, operationId: "other" }),
		).rejects.toThrow("修订不匹配");
		await expect(
			generateSemanticTimeline({
				...write,
				expected: { ...write.expected, arrangementRevision: 0 },
			}),
		).rejects.toThrow("编排修订已改变");
	});

	test("rolls back a failed save and refuses a stopped or stale source before writing", async () => {
		const { write, save, current } = fixture();
		save.mockRejectedValueOnce(new Error("保存失败"));
		await expect(generateSemanticTimeline(write)).rejects.toThrow("保存失败");
		expect(current()).toHaveLength(1);
		const stale = {
			...write,
			resolveClip: async (picture: VerifiedPicture) => ({
				...(await write.resolveClip(picture)),
				skuId: "other",
			}),
		};
		await expect(generateSemanticTimeline(stale)).rejects.toThrow("规格已改变");
		const controller = new AbortController();
		const interrupted = {
			...write,
			signal: controller.signal,
			resolveClip: async (picture: VerifiedPicture) => {
				controller.abort();
				return await write.resolveClip(picture);
			},
		};
		await expect(generateSemanticTimeline(interrupted)).rejects.toThrow();
		expect(current()).toHaveLength(1);
		expect(save).toHaveBeenCalledTimes(1);
		await generateSemanticTimeline(write);
		expect(current()).toHaveLength(2);
		expect(save).toHaveBeenCalledTimes(2);
	});

	test("fixed replacement and gap insertion preserve original elements, captions and manual overlays", async () => {
		const { write, save, saved, assets, picture, current } = fixture();
		const generated = await generateSemanticTimeline(write);
		const legacy = structuredClone(write.arrangement);
		delete legacy.continuousFootage;
		const missingSegment = legacy.segments[1];
		const missing = generated.segmentElements[1].pictures[0];
		missingSegment.pictures = [];
		missingSegment.selection.pictures = [];
		missingSegment.selection.coverage = [
			{ targetId: "target1", status: "missing", detail: "旧版本缺素材" },
		];
		const live = structuredClone(current()[1]);
		live.tracks.main.elements = live.tracks.main.elements.filter(
			({ id }) => id !== missing.elementId,
		);
		const marker = live.tracks.main.adSemanticGeneration;
		if (!marker) throw new Error("fixture generation marker");
		marker.revision = timelineRevision(live.tracks);
		const v1 = readSemanticTimeline({
			scene: live,
			arrangement: legacy,
			operationId: write.operationId,
		});
		const source = savedVersion({
			receipt: v1,
			scene: live,
			arrangement: legacy,
			number: 1,
		});
		const { editor } = write;
		const overlay = buildTextElement({
			startTime: ZERO_MEDIA_TIME,
			raw: { name: "制作说明", params: { content: "备注" }, duration: mediaTime({ ticks: 1 }) },
		});
		if (overlay.type !== "text") throw new Error("fixture subtitle");
		live.tracks.overlay.push({
			id: "note",
			name: "备注",
			type: "text",
			hidden: false,
			elements: [{ ...overlay, id: "note-text" }],
		});
		live.tracks.audio.push({
			id: "base-audio",
			name: "已有音轨",
			type: "audio",
			muted: false,
			elements: [
				{
					id: "audio-note",
					...buildLibraryAudioElement({
						sourceUrl: "/music",
						name: "配乐",
						startTime: mediaTime({ ticks: 20 }),
						duration: mediaTime({ ticks: 40 }),
					}),
				},
			],
		});
		editor.scenes.setScenes({
			scenes: [current()[0], live],
			activeSceneId: live.id,
		});
		const target = v1.segmentElements[0].pictures[0];
		expect(
			semanticPictureExpansionImpact({
				scene: live,
				elementId: target.elementId,
				window: {
					startSec: 30 / TICKS_PER_SECOND,
					endSec: 45 / TICKS_PER_SECOND,
				},
			}),
		).toContainEqual({
			main: false,
			type: "音轨",
			name: "配乐",
			timeline: {
				startSec: 20 / TICKS_PER_SECOND,
				endSec: 60 / TICKS_PER_SECOND,
			},
		});
		const plan = structuredClone(legacy);
		plan.revision++;
		const segment = plan.segments[0];
		const newPicture = picture({ id: "a", targetId: "target0", start: 4 });
		newPicture.source.sourceFingerprint = "replacement";
		segment.selection.pictures[0] = newPicture;
		const inspect = mock(write.resolveClip);
		const baseline = {
			sceneId: source.sceneId,
			revision: timelineRevision(live.tracks),
		};
		const args = {
			editor,
			baseline,
			source,
			arrangement: plan,
			sceneId: "edited",
			operationId: "replace",
			mediaTaskId: write.mediaTaskId,
			scope: {
				kind: "picture" as const,
				segmentId: segment.id,
				elementId: target.elementId,
			},
			resolveClip: inspect,
		};
		const replacement = await publishSemanticRevision(args);
		expect(await publishSemanticRevision(args)).toEqual(replacement);
		expect(inspect).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(2);
		expect(replacement.segmentElements[0].pictures[0].source.sourceIn).toBe(4);
		expect(replacement.segmentElements[0].pictures[1]).toEqual(
			v1.segmentElements[0].pictures[1],
		);
		expect(replacement.segmentElements[2]).toEqual(v1.segmentElements[2]);
		expect(saved()[2].tracks.overlay).toEqual(live.tracks.overlay);
		expect(saved()[2].tracks.audio).toEqual(live.tracks.audio);
		expect(saved()[1].tracks.main.elements).toEqual(live.tracks.main.elements);

		const edited = savedVersion({
			receipt: replacement,
			scene: saved()[2],
			arrangement: plan,
			number: 2,
		});
		const fill = structuredClone(plan);
		fill.revision++;
		const gap = fill.segments[1];
		const inserted = picture({ id: "fish", targetId: "target1", start: 1 });
		assets.push({
			...assets[0],
			id: "editor-fish",
			name: "fish.mp4",
			adSource: {
				sourceUrl: "/source/fish",
				key: "/source/fish",
				sourceAssetId: inserted.source.assetId,
				sourceName: inserted.source.sourceName,
				skuId: fill.copy.skuId,
				offset: 0,
			},
		});
		gap.selection.pictures = [inserted];
		gap.selection.coverage = [
			{ targetId: "target1", status: "covered", pictureIds: [inserted.id] },
		];
		gap.pictures = [
			{
				pictureId: inserted.id,
				timeline: {
					startSec: gap.timeline.startSec,
					endSec: gap.timeline.startSec + 0.5,
				},
			},
		];
		const receipt = await publishSemanticRevision({
			...args,
			baseline: edited,
			source: edited,
			arrangement: fill,
			operationId: "fill",
			sceneId: "filled",
			scope: { kind: "picture", segmentId: gap.id },
		});
		expect(receipt.segmentElements[1].pictures).toHaveLength(1);
		expect(receipt.segmentElements[1].subtitles).toEqual(
			v1.segmentElements[1].subtitles,
		);
		expect(receipt.segmentElements[2]).toEqual(v1.segmentElements[2]);
		expect(edited.segmentElements[1].pictures).toEqual([]);
		const latest = savedVersion({
			receipt,
			scene: saved()[3],
			arrangement: fill,
			number: 3,
		});
		const fromV1 = structuredClone(fill);
		fromV1.revision++;
		fromV1.segments[0].selection.pictures[0] =
			write.arrangement.segments[0].selection.pictures[0];
		const fromHistory = await publishSemanticRevision({
			...args,
			baseline: latest,
			source: latest,
			reference: source,
			arrangement: fromV1,
			sceneId: "quoted-history",
			operationId: "reference",
		});
		expect(fromHistory.segmentElements[0].pictures[0].source).toEqual(
			target.source,
		);
		expect(inspect).toHaveBeenCalledTimes(2);
		const unsafe = structuredClone(plan);
		unsafe.segments[0].selection.pictures[1].description = "另一条已采用画面被修改";
		await expect(
			publishSemanticRevision({
				...args,
				arrangement: unsafe,
				sceneId: "other-moved",
				operationId: "scope",
			}),
		).rejects.toThrow("会改动其他已采用画面");
		await expect(
			publishSemanticRevision({
				...args,
				baseline: { ...baseline, revision: "stale" },
				sceneId: "danger",
				operationId: "stale",
			}),
		).rejects.toThrow("时间线已被修改");
		expect(save).toHaveBeenCalledTimes(4);
	});

	test("copy edit keeps unaffected caption element identities when their manuscript offsets shift", async () => {
		const { write, save, saved } = fixture();
		const before = await generateSemanticTimeline(write);
		const source = savedVersion({
			receipt: before,
			scene: saved()[1],
			arrangement: write.arrangement,
			number: 1,
		});
		const next = structuredClone(write.arrangement);
		next.revision++;
		next.copy.revision++;
		next.copy.text = "看" + next.copy.text;
		next.segments.forEach((segment, index) => {
			segment.selection.copyRevision = next.copy.revision;
			segment.range = {
				start: segment.range.start + (index === 0 ? 0 : 1),
				end: segment.range.end + 1,
			};
			segment.text = next.copy.text.slice(
				segment.range.start,
				segment.range.end,
			);
			segment.subtitles[0] = { ...segment.subtitles[0], range: segment.range };
		});
		const inspect = mock(write.resolveClip);
		const receipt = await publishSemanticRevision({
			editor: write.editor,
			source,
			baseline: source,
			arrangement: next,
			sceneId: "copy",
			operationId: "revise",
			mediaTaskId: write.mediaTaskId,
			resolveClip: inspect,
			scope: { kind: "copy", segmentIds: [next.segments[0].id] },
		});
		expect(receipt.shots[0].subtitles?.[0].text).toBe(next.segments[0].text);
		expect(receipt.segmentElements[2].subtitles[0]).toEqual({
			...before.segmentElements[2].subtitles[0],
			range: next.segments[2].range,
		});
		expect(receipt.segmentElements[2].pictures).toEqual(
			before.segmentElements[2].pictures,
		);
		expect(inspect).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(2);
	});

	test("historical restore clones the old saved snapshot, and identifies an unavailable source without publishing", async () => {
		const { write, save, saved, assets } = fixture();
		const generated = await generateSemanticTimeline(write);
		const v1 = savedVersion({
			receipt: generated,
			scene: saved()[1],
			arrangement: write.arrangement,
			number: 1,
		});
		const plan = structuredClone(write.arrangement);
		plan.revision++;
		const { editor } = write;
		const inspect = mock(write.resolveClip);
		const run = {
			editor,
			baseline: v1,
			source: v1,
			arrangement: plan,
			sceneId: "restored",
			operationId: "restore",
			mediaTaskId: write.mediaTaskId,
			kind: "restore" as const,
			resolveClip: inspect,
		};
		const restored = await publishSemanticRevision(run);
		expect(restored.segmentElements).toEqual(generated.segmentElements);
		expect(restored.generation.settings).toEqual(v1.snapshot.settings);
		expect(inspect).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(2);
		assets.splice(0, 1);
		await expect(
			publishSemanticRevision({
				...run,
				sceneId: "unavailable",
				operationId: "missing",
				resolveClip: async () => {
					throw new Error("gone");
				},
			}),
		).rejects.toThrow("0.00 秒处的「a.mp4」");
		expect(save).toHaveBeenCalledTimes(2);
		expect(saved().map(({ id }) => id)).toContain("restored");
	});

	test("manual changes during source reads keep the current scene and prevent stale publication", async () => {
		const { write, picture, save, saved, current } = fixture();
		const { editor } = write;
		const receipt = await generateSemanticTimeline(write);
		const source = savedVersion({
			receipt,
			scene: saved()[1],
			arrangement: write.arrangement,
			number: 1,
		});
		const next = structuredClone(write.arrangement);
		next.revision++;
		next.segments[0].selection.pictures[0] = picture({
			id: "a",
			targetId: "target0",
			start: 3,
		});
		const operation = publishSemanticRevision({
			editor,
			source,
			baseline: source,
			mediaTaskId: write.mediaTaskId,
			arrangement: next,
			sceneId: "stale-edit",
			operationId: "stale-after-read",
			scope: {
				kind: "picture",
				segmentId: next.segments[0].id,
				elementId: receipt.segmentElements[0].pictures[0].elementId,
			},
			resolveClip: async (candidate) => {
				const live = current()[1];
				const changed = {
					...live,
					tracks: {
						...live.tracks,
						main: { ...live.tracks.main, muted: true },
					},
				};
				editor.scenes.setScenes({
					scenes: [current()[0], changed],
					activeSceneId: live.id,
				});
				return write.resolveClip(candidate);
			},
		});
		await expect(operation).rejects.toThrow("时间线已被修改");
		expect(current()[1].tracks.main.muted).toBe(true);
		expect(current()).toHaveLength(2);
		expect(save).toHaveBeenCalledTimes(1);
	});

	test("native picture edits preserve newer captions and reject removal of the exact target", async () => {
		const { write, picture, saved, current, save } = fixture();
		const { editor } = write;
		const receipt = await generateSemanticTimeline(write);
		const source = savedVersion({ receipt, scene: structuredClone(saved()[1]), arrangement: write.arrangement, number: 1 });
		const next = structuredClone(write.arrangement);
		next.revision++;
		const row = next.segments[0];
		const elementId = receipt.segmentElements[0].pictures[0].elementId;
		row.selection.pictures[0] = picture({ id: "a", targetId: "target0", start: 3 });
		const target = nativeEditTarget(current()[1], "picture", row.id, row.timeline, elementId);
		const args = { editor, source, baseline: source, mediaTaskId: write.mediaTaskId, arrangement: next,
			sceneId: "native-edit", operationId: "native-one", nativeEdit: { target, record: () => Promise.resolve() } };
		const actual = await publishSemanticRevision({ ...args, resolveClip: async (candidate) => {
			const live = structuredClone(current()[1]);
			const captions = live.tracks.overlay[0];
			if (captions.type !== "text") throw new Error("fixture caption track");
			captions.elements[0].params.content = "手工调整文案";
			captions.elements[0].startTime = mediaTime({ ticks: 42 });
			editor.scenes.setScenes({ scenes: [current()[0], live], activeSceneId: live.id });
			return write.resolveClip(candidate);
		} });
		expect(actual.segmentElements[0].pictures[0]).toMatchObject({ elementId, source: { sourceIn: 3 } });
		expect(actual.segmentElements[0].pictures[1]).toEqual(receipt.segmentElements[0].pictures[1]);
		expect(actual.segmentElements[0].subtitles[0]).toMatchObject({ text: "手工调整文案", timeline: { startSec: 42 / TICKS_PER_SECOND } });
		expect(source.segmentElements[0].subtitles[0].text).not.toBe("手工调整文案");
		expect(await publishSemanticRevision({ ...args, resolveClip: write.resolveClip })).toEqual(actual);
		const live = structuredClone(current()[2]);
		const v2 = savedVersion({ receipt: actual, scene: structuredClone(live), arrangement: next, number: 2 });
		const updatedTarget = nativeEditTarget(live, "picture", row.id, row.timeline, elementId);
		live.tracks.main.elements = live.tracks.main.elements.filter(({id}) => id !== elementId);
		editor.scenes.setScenes({ scenes: [...current().slice(0, 2), live], activeSceneId: live.id });
		await expect(publishSemanticRevision({ ...args, source: v2, baseline: v2, sceneId: "removed-target", operationId: "native-two",
			arrangement: { ...next, revision: next.revision + 1 }, nativeEdit: { target: updatedTarget, record: () => Promise.resolve() },
			resolveClip: write.resolveClip })).rejects.toThrow("找不到唯一匹配");
		expect(save).toHaveBeenCalledTimes(2);
	});

	test("native subtitle patch writes only the specified caption and can reverse its own delta", async () => {
		const { write, current, saved } = fixture();
		const { editor } = write;
		const receipt = await generateSemanticTimeline(write);
		const live = structuredClone(current()[1]);
		const source = savedVersion({ receipt, scene: structuredClone(live), arrangement: write.arrangement, number: 1 });
		const next = { ...write.arrangement, revision: write.arrangement.revision + 1 };
		const row = next.segments[0];
		const captionId = receipt.segmentElements[0].subtitles[0].elementId;
		const captions = live.tracks.overlay[0];
		if (captions.type !== "text") throw new Error("fixture caption track");
		const caption = captions.elements.find(({ id }) => id === captionId)!;
		caption.params.content = "手工文字";
		caption.startTime = mediaTime({ ticks: 27 });
		editor.scenes.setScenes({ scenes: [current()[0], live], activeSceneId: live.id });
		const target = nativeEditTarget(live, "subtitle", row.id, row.timeline, captionId);
		let patch: NativeEditPatch | undefined;
		const args = { editor, source, baseline: source, mediaTaskId: write.mediaTaskId, arrangement: next,
			sceneId: "caption-edit", operationId: "caption-only", resolveClip: write.resolveClip };
		const edited = await publishSemanticRevision({ ...args, nativeEdit: { target, text: "只改这一条",
			record: async (value) => { patch = value; } } });
		expect(saved()[2].tracks.main.elements).toEqual(live.tracks.main.elements);
		expect(edited.segmentElements[0].subtitles[0]).toMatchObject({ elementId: captionId, text: "只改这一条", timeline: { startSec: 27 / TICKS_PER_SECOND } });
		const v2 = savedVersion({ receipt: edited, scene: saved()[2], arrangement: next, number: 2 });
		if (!patch) throw new Error("missing native patch receipt");
		const reversed = await publishSemanticRevision({ ...args, source: v2, baseline: v2, sceneId: "caption-undo", operationId: "undo-caption",
			arrangement: { ...next, revision: next.revision + 1 }, nativeEdit: { patch: { before: patch.after, after: patch.before }, record: () => Promise.resolve() } });
		expect(reversed.segmentElements[0].subtitles[0]).toMatchObject({ elementId: captionId, text: "手工文字", timeline: { startSec: 27 / TICKS_PER_SECOND } });
	});

	test("native group replacement uses current members and preserves independently edited source audio", async () => {
		const { write, current, saved, picture, assets } = fixture();
		for (const asset of assets) asset.hasAudio = true;
		const { editor } = write;
		const receipt = await generateSemanticTimeline(write);
		const live = structuredClone(current()[1]);
		const source = savedVersion({ receipt, scene: structuredClone(live), arrangement: write.arrangement, number: 1 });
		const next = structuredClone(write.arrangement);
		next.revision++;
		const row = next.segments[0];
		const removed = receipt.segmentElements[0].pictures[1].elementId;
		live.tracks.main.elements = live.tracks.main.elements.filter(({ id }) => id !== removed);
		const original = live.tracks.audio[0].elements[0];
		original.startTime = mediaTime({ ticks: original.startTime + 10 });
		original.params.muted = true;
		live.tracks.audio.push({ id: "manual", type: "audio", name: "手工混音", muted: false, elements: [] });
		editor.scenes.setScenes({ scenes: [current()[0], live], activeSceneId: live.id });
		const target = nativeEditTarget(live, "picture", row.id, row.timeline);
		expect(target.before.map(({ element }) => element.id)).toEqual([receipt.segmentElements[0].pictures[0].elementId]);
		row.selection.pictures = row.selection.pictures.map(({ id, source }, index) => picture({ id, targetId: "target0",
			start: index ? 5 : 3, duration: source.sourceOut - source.sourceIn }));
		const result = await publishSemanticRevision({ editor, source, baseline: source, mediaTaskId: write.mediaTaskId,
			arrangement: next, sceneId: "native-group", operationId: "current-group", resolveClip: write.resolveClip,
			nativeEdit: { target, record: () => Promise.resolve() } });
		expect(result.segmentElements[0].pictures.map(({ source }) => source.sourceIn)).toEqual([3, 5]);
		expect(result.segmentElements[2].pictures).toEqual(receipt.segmentElements[2].pictures);
		expect(saved()[2].tracks.overlay).toEqual(live.tracks.overlay);
		const before = live.tracks.audio.flatMap(track => track.elements);
		const after = saved()[2].tracks.audio.flatMap(track => track.elements);
		expect(after.filter(element => before.some(({ id }) => id === element.id))).toEqual(before);
		expect(after.filter(element => before.every(({ id }) => id !== element.id))
			.map(({ trimStart }) => trimStart)).toEqual([mediaTime({ ticks: 3 * TICKS_PER_SECOND }), mediaTime({ ticks: 5 * TICKS_PER_SECOND })]);
	});
});
