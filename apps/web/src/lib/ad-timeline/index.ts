import type { EditorCore } from "@/core";
import { requireReadyFootage } from "../../../../../rust/ad-script/generation";
import type { MediaAsset } from "@/media/types";
import { buildDefaultScene } from "@/timeline/scenes";
import type {
	TScene,
	SceneTracks,
	TimelineElement,
	TimelineTrack,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { mediaTimeFromSeconds, TICKS_PER_SECOND } from "@/wasm";
import { AdOrderCommand, reorderAdTracks } from "./reorder";
import { composeRow, addRowElements, validateRow } from "./compose";
import { importAdClip, checkProject } from "./media";
import { removeAndShift } from "./placement";
import { describeScene, timelineRevision } from "./receipt";
import type { AdTimelineReceipt, AdTimelineRow } from "./types";

export * from "./types";
export { readAdTimeline } from "./receipt";

function sceneForEdit({
	editor,
	sceneId,
	expectedRevision,
}: {
	editor: EditorCore;
	sceneId: string;
	expectedRevision?: string;
}) {
	const scene = editor.scenes.getScenes().find((item) => item.id === sceneId);
	if (!scene?.tracks.main.adSkuId) throw new Error("找不到已保存的广告初剪。");
	if (expectedRevision && timelineRevision(scene.tracks) !== expectedRevision)
		throw new Error("时间线已被修改，请重新打开分镜后再提交。");
	return scene;
}

async function publish({
	editor,
	scene,
	seek,
}: {
	editor: EditorCore;
	scene: TScene;
	seek?: number;
}): Promise<AdTimelineReceipt> {
	const before = editor.scenes.getScenes();
	const previousScene = editor.scenes.getActiveScene();
	const exists = before.some((item) => item.id === scene.id);
	const scenes = exists
		? before.map((item) => (item.id === scene.id ? scene : item))
		: [...before, scene];
	editor.scenes.setScenes({ scenes, activeSceneId: previousScene.id });
	await editor.scenes.switchToScene({ sceneId: scene.id });
	try {
		await editor.project.saveCurrentProject({ throwOnError: true });
	} catch (error) {
		// A failed commit is retryable. Do not roll back a later native edit.
		if (editor.scenes.getScenes() === scenes) {
			editor.scenes.setScenes({
				scenes: before,
				activeSceneId: previousScene.id,
			});
			await editor.scenes.switchToScene({ sceneId: previousScene.id });
		}
		throw error;
	}
	if (
		seek !== undefined &&
		editor.scenes.getActiveSceneOrNull()?.id === scene.id
	) {
		editor.playback.pause();
		editor.playback.seek({ time: mediaTimeFromSeconds({ seconds: seek }) });
	}
	return describeScene({ scene, assets: editor.media.getAssets() });
}

const pending = new Map<string, Promise<AdTimelineReceipt>>();
type GenerateParams = {
	generation?: { operationId: string; storyboardRevision: number };
	editor: EditorCore;
	sceneId?: string;
	rows: AdTimelineRow[];
	title: string;
	skuId: string;
};
export function generateAdTimeline(
	params: GenerateParams,
): Promise<AdTimelineReceipt> {
	const { editor, sceneId = generateUUID() } = params;
	const key = editor.project.getActive().metadata.id + "/" + sceneId;
	const running = pending.get(key);
	if (running) return running;
	const job = generateScene({ ...params, sceneId }).finally(() =>
		pending.delete(key),
	);
	pending.set(key, job);
	return job;
}

async function generateScene({
	generation,
	editor,
	rows,
	title,
	skuId,
	sceneId,
}: GenerateParams & { sceneId: string }) {
	const project = editor.project.getActive();
	const previous = editor.scenes
		.getScenes()
		.find((scene) => scene.id === sceneId);
	if (previous) {
		if (previous.tracks.main.adSkuId !== skuId)
			throw new Error("目标场景已用于其他任务。");
		return describeScene({ scene: previous, assets: editor.media.getAssets() });
	}
	if (
		!skuId ||
		!rows.length ||
		new Set(rows.map((row) => row.id)).size !== rows.length
	)
		throw new Error("请提供已确认且镜头编号唯一的分镜。");
	for (const row of rows) validateRow({ row, skuId });
	requireReadyFootage(rows);
	const assets = new Map<string, MediaAsset>();
	for (const row of rows) {
		if (row.clip && !assets.has(row.clip.id))
			assets.set(
				row.clip.id,
				await importAdClip({
					editor,
					projectId: project.metadata.id,
					clip: row.clip,
				}),
			);
	}
	checkProject({ editor, projectId: project.metadata.id });
	const scene = buildDefaultScene({ name: title || "广告初剪", isMain: false });
	scene.id = sceneId;
	scene.tracks.main.adSkuId = skuId;
	const first = assets.values().next().value;
	let canvas = editor.project.getActive().settings.canvasSize;
	const pristine = editor.scenes
		.getScenes()
		.every(
			(item) =>
				!item.tracks.main.elements.length &&
				item.tracks.overlay.every((t) => !t.elements.length) &&
				item.tracks.audio.every((t) => !t.elements.length),
		);
	if (
		pristine &&
		!project.settings.originalCanvasSize &&
		first?.width &&
		first.height
	) {
		canvas = rows.some((row) => row.clip?.outputKind === "clip_index")
			? { width: 1080, height: 1920 }
			: { width: first.width, height: first.height };
	}
	let startTicks = 0;
	for (const row of rows) {
		const built = composeRow({
			row,
			start: startTicks / TICKS_PER_SECOND,
			canvas,
			asset: row.clip ? assets.get(row.clip.id) : undefined,
		});
		scene.tracks = addRowElements({ tracks: scene.tracks, built });
		startTicks += built.duration;
	}
	if (canvas !== editor.project.getActive().settings.canvasSize)
		editor.project.updateSettings({
			settings: { canvasSize: canvas, originalCanvasSize: canvas },
			pushHistory: false,
		});
	if (generation) {
		const revision = timelineRevision(scene.tracks);
		scene.tracks = {
			...scene.tracks,
			main: { ...scene.tracks.main, adGeneration: { ...generation, revision } },
		};
	}
	return publish({ editor, scene, seek: 0 });
}

export async function replaceAdShot({
	editor,
	sceneId,
	row,
	skuId,
	expectedRevision,
	targetElementId,
}: {
	editor: EditorCore;
	sceneId: string;
	row: AdTimelineRow;
	skuId: string;
	expectedRevision: string;
	targetElementId?: string;
}) {
	const projectId = editor.project.getActive().metadata.id;
	const original = sceneForEdit({ editor, sceneId, expectedRevision });
	if (skuId !== original.tracks.main.adSkuId)
		throw new Error("该场景属于其他规格。");
	validateRow({ row, skuId });
	const originalShot = describeScene({
		scene: original,
		assets: editor.media.getAssets(),
	}).shots.find((shot) => shot.id === row.id);
	if (!originalShot) throw new Error("目标镜头已移除，请刷新脚本。");
	const segment = targetElementId
		? originalShot.segments.find((item) => item.elementId === targetElementId)
		: undefined;
	if (targetElementId && !segment)
		throw new Error("所选片段已变更，请重新打开候选。");
	if (!row.clip && !originalShot.gap)
		throw new Error("未找到可采用的替换素材，已保留原画面。");
	const asset = row.clip
		? await importAdClip({ editor, projectId, clip: row.clip })
		: undefined;
	checkProject({ editor, projectId });
	const scene = sceneForEdit({ editor, sceneId, expectedRevision });
	const target = segment ?? originalShot;
	const built = composeRow({
		row,
		asset,
		start: target.start,
		canvas: editor.project.getActive().settings.canvasSize,
	});
	const elementIds = new Set(
		originalShot.segments.map((item) => item.elementId),
	);
	const belongs = (el: TimelineElement) =>
		targetElementId
			? el.id === targetElementId
			: el.ad?.rowId === row.id || elementIds.has(el.id);
	const start = mediaTimeFromSeconds({ seconds: target.start });
	const previousDuration = mediaTimeFromSeconds({ seconds: target.duration });
	const changed = removeAndShift({
		tracks: scene.tracks,
		remove: belongs,
		after: start + previousDuration,
		delta: built.duration - previousDuration,
		options: {
			segment: targetElementId ? { rowId: row.id, start } : undefined,
		},
	});
	if (targetElementId) built.text = undefined;
	const tracks = addRowElements({ tracks: changed, built });
	return publish({
		editor,
		scene: { ...scene, tracks, updatedAt: new Date() },
		seek: target.start,
	});
}

export async function updateAdSubtitle({
	editor,
	sceneId,
	rowId,
	elementId,
	expectedRevision,
	text,
}: {
	editor: EditorCore;
	sceneId: string;
	rowId: string;
	elementId: string;
	expectedRevision: string;
	text: string;
}) {
	const scene = sceneForEdit({ editor, sceneId, expectedRevision });
	const current = describeScene({
		scene,
		assets: editor.media.getAssets(),
	}).shots.find((row) => row.id === rowId);
	if (
		current?.subtitles?.length !== 1 ||
		current.subtitles[0].elementId !== elementId
	)
		throw new Error("字幕目标已变化，请重新选择字幕。");
	const overlay = scene.tracks.overlay.map((track) =>
		track.type !== "text"
			? track
			: {
					...track,
					elements: track.elements.map((element) =>
						element.id !== elementId
							? element
							: {
									...element,
									name: "字幕 · " + text,
									params: { ...element.params, content: text },
								},
					),
				},
	);
	return publish({
		editor,
		scene: {
			...scene,
			tracks: { ...scene.tracks, overlay },
			updatedAt: new Date(),
		},
	});
}

export async function setAdQueryStatus({
	editor,
	sceneId,
	rowId,
	queryFailed,
	expectedRevision,
	gapReason,
}: {
	editor: EditorCore;
	sceneId: string;
	rowId: string;
	queryFailed: boolean;
	expectedRevision?: string;
	gapReason?: string;
}) {
	const scene = sceneForEdit({ editor, sceneId, expectedRevision });
	function update<T extends TimelineTrack>(track: T): T {
		return {
			...track,
			elements: track.elements.map((el) => {
				if (el.ad?.rowId !== rowId) return el;
				return {
					...el,
					ad: { ...el.ad, queryFailed, reason: gapReason ?? el.ad.reason },
					...(el.ad.role === "gap" && gapReason
						? { params: { ...el.params, content: "待补素材\n" + gapReason } }
						: {}),
				};
			}),
		};
	}
	const tracks: SceneTracks = {
		...scene.tracks,
		main: update(scene.tracks.main),
		overlay: scene.tracks.overlay.map(update),
	};
	return publish({
		editor,
		scene: { ...scene, tracks, updatedAt: new Date() },
	});
}

export async function reorderAdTimeline({
	editor,
	sceneId,
	order,
	caption,
	expectedRevision,
}: {
	editor: EditorCore;
	sceneId: string;
	order: string[];
	caption?: { rowId: string; elementId: string; text: string };
	expectedRevision: string;
}): Promise<AdTimelineReceipt> {
	if (!expectedRevision) throw new Error("缺少预览版本，请重新预览顺序。");
	const scene = sceneForEdit({ editor, sceneId, expectedRevision });
	const baseline = describeScene({ scene, assets: editor.media.getAssets() });
	let tracks = reorderAdTracks({ scene, receipt: baseline, order });
	if (caption) {
		const row = baseline.shots.find((shot) => shot.id === caption.rowId);
		if (
			row?.subtitles?.length !== 1 ||
			row.subtitles[0].elementId !== caption.elementId
		)
			throw new Error("字幕已变化，请重新预览。");
		tracks = {
			...tracks,
			overlay: tracks.overlay.map((track) =>
				track.type !== "text"
					? track
					: {
							...track,
							elements: track.elements.map((element) =>
								element.id !== caption.elementId
									? element
									: {
											...element,
											name: "字幕 · " + caption.text,
											params: { ...element.params, content: caption.text },
										},
							),
						},
			),
		};
	}
	if (tracks === scene.tracks) return baseline;
	const saved = await publish({
		editor,
		scene: {
			...scene,
			tracks,
			updatedAt: new Date(),
		},
	});
	// Register only committed changes. A native command made during the save
	// has its own history and must not be overwritten by an older snapshot.
	if (
		editor.scenes.getScenes().find((s) => s.id === sceneId)?.tracks === tracks
	)
		editor.command.push({
			command: new AdOrderCommand({
				editor,
				sceneId,
				before: baseline.shots.map((shot) => shot.id),
				after: [...order],
			}),
		});
	return saved;
}
