import { describe, expect, mock, test } from "bun:test";
import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import type { TScene } from "@/timeline/types";
import { buildDefaultScene } from "@/timeline/scenes";
import { assembleSemanticTimeline } from "../../../../../rust/ad-script/semantic-timeline";
import type {
	SemanticCopy,
	SemanticSegment,
	SegmentSelection,
	VerifiedPicture,
} from "../../../../../rust/ad-script/semantic-cut";
import { generateSemanticTimeline, readSemanticTimeline } from "./semantic";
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
	}: {
		id: string;
		targetId: string;
		start: number;
	}): VerifiedPicture => ({
		id,
		source: {
			clipId: `clip-${id}`,
			assetId: `source-${id}`,
			skuId: copy.skuId,
			publishedRunId: "pub",
			sourceName: `${id}.mp4`,
			sourceFingerprint: "hash",
			sourceIn: start,
			sourceOut: start + 0.5,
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
			picture({ id: "b", targetId: "target0", start: 2 }),
		],
		[],
		[picture({ id: "c", targetId: "target2", start: 0.5 })],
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
			index === 1
				? { targetId: "target1", status: "missing", detail: "已查完，无匹配" }
				: {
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
	const project = {
		metadata: { id: projectId },
		settings: { canvasSize: { width: 1080, height: 1920 } },
	};
	const save = mock(async () => {
		saved = structuredClone(scenes);
	});
	const editor = {
		project: {
			getActive: () => project,
			getActiveOrNull: () => project,
			saveCurrentProject: save,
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

describe("native semantic timeline", () => {
	test("writes independent editable original subtitles and multiple pictures, and reads the same saved source ranges once", async () => {
		const { write, save, saved, content } = fixture();
		const [receipt, joined] = await Promise.all([
			generateSemanticTimeline(write),
			generateSemanticTimeline(write),
		]);
		expect(receipt).toEqual(joined);
		expect(save).toHaveBeenCalledTimes(1);
		const scene = saved()[1];
		expect(scene.tracks.main.elements).toHaveLength(3);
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
			persisted.segmentElements[0].pictures.map(({ source }) => [
				source.sourceName,
				source.sourceIn,
				source.sourceOut,
			]),
		).toEqual([
			["a.mp4", 1, 1.5],
			["b.mp4", 2, 2.5],
		]);
		expect(persisted.segmentElements[1].pictures).toEqual([]);
		expect(persisted.segmentElements[2].pictures[0].timeline.startSec).toEqual(
			persisted.segmentElements[1].subtitles[0].timeline.endSec,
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
});
