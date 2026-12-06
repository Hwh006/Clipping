import type { EditorCore } from "@/core";
import { storageService } from "@/services/storage/service";
import { buildDefaultScene } from "@/timeline/scenes";
import type { SceneTracks, TextTrack } from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import type { SemanticArrangement } from "../../../../../rust/ad-script/semantic-cut";
import { repeatedSegmentPicture, validateSemanticArrangement } from "../../../../../rust/ad-script/semantic-cut";
import { SemanticTimelineError, validateContinuousSemanticFootage, validateSemanticCuePlacement } from "../../../../../rust/ad-script/semantic-timeline";
import type { SegmentWrite } from "../../../../../rust/ad-script/production-track";
import { timelineRevision } from "./receipt";
import { buildSemanticPicture, buildSemanticSubtitle, importSemanticPicture } from "./semantic-elements";
import { readSemanticTimeline, publishSemanticScene } from "./semantic";
import { projectTimelineWriteLock } from "./write-lock";

export interface TrackBinding {
	editor: EditorCore;
	projectId: string;
	sceneId: string;
}

/** Compare persisted and mounted tracks before native saveCurrentProject writes the whole project. */
export async function readWorkTrack({ editor, projectId, sceneId }: TrackBinding) {
	if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
		throw new Error("请在本次制作所属的项目中继续。");
	const saved = (await storageService.loadProject({ id: projectId }))?.project;
	if (!saved) throw new Error("制作项目已不可读。");
	const live = editor.scenes.getScenes();
	if (live.length !== saved.scenes.length || saved.scenes.some((scene) => {
		const mounted = live.find(({ id }) => id === scene.id);
		return !mounted || timelineRevision(scene.tracks) !== timelineRevision(mounted.tracks);
	})) throw new Error("当前工作轨与磁盘修订不同，请保存手动修改并重新打开项目。");
	return saved.scenes.find(({ id }) => id === sceneId);
}

export async function writeWorkTrack({
	binding, arrangement, operationId, previous, verify, signal, audioTracks, final = false,
}: {
	binding: TrackBinding;
	arrangement: SemanticArrangement;
	operationId: string;
	previous?: SegmentWrite;
	verify: () => Promise<void>;
	signal: AbortSignal;
	audioTracks?: SceneTracks["audio"];
	final?: boolean;
}) {
	const { editor, projectId, sceneId } = binding;
	return navigator.locks.request(projectTimelineWriteLock(projectId), { signal }, async () => {
		await verify();
		validateSemanticArrangement(arrangement);
		validateContinuousSemanticFootage(arrangement);
		validateSemanticCuePlacement(arrangement);
		const before = await readWorkTrack(binding);
		const checkBaseline = (scene: typeof before) => {
			const marker = scene?.tracks.main.adSemanticGeneration;
			if (previous ? !scene || marker?.operationId !== previous.operationId ||
				marker.projectId !== projectId || marker.taskId !== arrangement.taskId ||
				marker.revision !== previous.revision || timelineRevision(scene.tracks) !== previous.revision : Boolean(scene))
				throw new Error("工作轨已被其他操作修改，请重新核对，现有轨道已保留。");
		};
		const read = (scene: NonNullable<typeof before>) => {
			if (audioTracks && timelineRevision({ ...scene.tracks, audio: audioTracks }) !== timelineRevision(scene.tracks))
				throw new Error("工作轨的配音范围与已确认的版本不同。");
			return readSemanticTimeline({ scene, arrangement, operationId, assets: editor.media.getAssets() });
		};
		if (before?.tracks.main.adSemanticGeneration?.operationId === operationId)
			return { scene: before, receipt: read(before) };
		checkBaseline(before);
		const scene = before ? { ...before, tracks: { ...before.tracks } } :
			buildDefaultScene({ name: "文案直剪", isMain: false });
		scene.id = sceneId;
		const settings = editor.project.getActive().settings;
		if (!final) {
			const segment = arrangement.segments.at(-1)!;
			const duplicate = repeatedSegmentPicture(segment.selection);
			if (duplicate) throw new SemanticTimelineError("DUPLICATE_PLAYBACK", `本段重复采用原片 ${duplicate.source.assetId} 的 [${duplicate.source.sourceIn}, ${duplicate.source.sourceOut})，请重新核对检查点后写入。`);
			const pictures = [];
			for (const [index, placement] of segment.pictures.entries()) {
				const picture = segment.selection.pictures[index];
				const { asset, tags } = await importSemanticPicture({
					provider: { editor, projectId, mediaTaskId: arrangement.mediaTaskId ?? arrangement.taskId, signal }, picture,
				});
				pictures.push(buildSemanticPicture({ picture, rowId: segment.id, timeline: placement.timeline, asset, tags }));
			}
			const track = scene.tracks.overlay.find((t): t is TextTrack => t.type === "text" && t.name === "广告字幕");
			const subtitles = segment.subtitles.map((card) => buildSemanticSubtitle({
				card, content: arrangement.copy.text.slice(card.range.start, card.range.end),
				rowId: segment.id, canvas: settings.canvasSize,
			}));
			scene.tracks.main = { ...scene.tracks.main, adSkuId: arrangement.copy.skuId,
				elements: [...scene.tracks.main.elements, ...pictures] };
			const updated: TextTrack = { ...(track ?? { type: "text", id: generateUUID(), name: "广告字幕", hidden: false }),
				elements: [...(track?.elements ?? []), ...subtitles] };
			scene.tracks.overlay = track ? scene.tracks.overlay.map((t) => t.id === track.id ? updated : t)
				: [...scene.tracks.overlay, updated];
		}
		if (audioTracks) scene.tracks.audio = audioTracks;
		await verify();
		checkBaseline(await readWorkTrack(binding));
		signal.throwIfAborted();
		await publishSemanticScene({ editor, scene, arrangement, operationId, settings });
		const saved = await readWorkTrack(binding);
		if (!saved) throw new Error("正在核对是否写入，请从原操作继续。");
		return { scene: saved, receipt: read(saved) };
	});
}
