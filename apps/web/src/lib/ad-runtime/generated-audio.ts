import { ALL_FORMATS, BlobSource, Input } from "mediabunny";
import { EditorCore } from "@/core";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { projectTimelineWriteLock } from "@/lib/ad-timeline/write-lock";
import type { MediaAsset } from "@/media/types";
import { storageService } from "@/services/storage/service";
import { buildElementFromMedia } from "@/timeline/element-utils";
import { placeAudioInAvailableTrack } from "@/timeline/placement/audio";
import type { SceneTracks, UploadAudioElement } from "@/timeline/types";
import { type MediaTime, mediaTimeFromSeconds } from "@/wasm";

export type NarrationVoice = {
	id: string;
	name: string;
	description: string;
	language: string;
	previewUrl: string | null;
	unavailableReason?: string;
};

export type NarrationVoiceList = {
	voices: NarrationVoice[];
	configured: boolean;
	unavailableReason?: string;
};

type NarrationRequest = { text: string; voice: string; requestId: string };

export async function synthesizeGeneratedAudio({ text, voice, requestId, signal }: NarrationRequest & { signal?: AbortSignal }) {
	const response = await fetch("/api/ad-script/audio/synthesize", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ text, voice, requestId }),
		signal,
	}).catch(() => {
		signal?.throwIfAborted();
		throw Object.assign(new Error("无法连接本机配音服务，请确认 OpenCut 正在运行后重试。"), { code: "SPEECH_TRANSPORT" });
	});
	if (!response.ok) {
		const result = await response.json().catch(() => null);
		throw Object.assign(new Error(result?.error || "百炼配音生成失败，请重试。"), { code: result?.code });
	}
	const blob = await response.blob();
	if (blob.size === 0 || !blob.type.startsWith("audio/wav"))
		throw new Error("百炼未返回可读取的配音音频。");
	return blob;
}

export async function persistGeneratedAudio({ projectId, voice, text, blob, requestId }: NarrationRequest & {
	projectId: string;
	blob: Blob;
}): Promise<MediaAsset> {
	if (!/^[\w-]{1,128}$/.test(requestId)) throw new Error("无法识别本次配音操作。");
	const id = `narration-${requestId}`;
	return navigator.locks.request(`opencut-narration:${projectId}:${id}`, async () => {
		const existing = await storageService.loadMediaAsset({ projectId, id });
		if (existing) {
			if (existing.generatedNarration?.text === text && existing.generatedNarration.voice === voice)
				return existing;
			if (existing.url) URL.revokeObjectURL(existing.url);
			throw new Error("配音操作已关联其他文案或音色。");
		}
		const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
		let duration: number;
		try {
			if (!(await input.getPrimaryAudioTrack())) throw new Error("没有音轨");
			duration = await input.computeDuration();
			if (!Number.isFinite(duration) || duration <= 0) throw new Error("音频时长无效");
		} catch {
			throw new Error("无法读取生成音频的时长，配音尚未保存。");
		} finally {
			input.dispose();
		}
		const name = `配音 · ${voice}`;
		const file = new File([blob], `${name}.wav`, { type: "audio/wav" });
		await storageService.saveMediaAsset({ projectId, mediaAsset: {
			id, name, type: "audio", file, duration,
			generatedNarration: { source: "dashscope", requestId, voice, text },
		} });
		const saved = await storageService.loadMediaAsset({ projectId, id });
		if (!saved?.generatedNarration || saved.file.size !== blob.size) {
			if (saved?.url) URL.revokeObjectURL(saved.url);
			throw new Error("配音文件未能完整保存，时间线尚未写入。");
		}
		return saved;
	});
}

export function attachGeneratedAudio(editor: EditorCore, asset: MediaAsset) {
	const assets = editor.media.getAssets();
	const existing = assets.find(({ id }) => id === asset.id);
	if (!existing) editor.media.setAssets({ assets: [...assets, asset] });
	else if (asset.url && existing.url !== asset.url) URL.revokeObjectURL(asset.url);
}

export function generatedAudioPlacement({ tracks, asset, startTime, requestId }: {
	tracks: SceneTracks;
	asset: MediaAsset;
	startTime: MediaTime;
	requestId: string;
}) {
	const id = `narration-${requestId}`;
	for (const track of tracks.audio) {
		const existing = track.elements.find((element): element is UploadAudioElement =>
			element.id === id && element.sourceType === "upload" && element.mediaId === asset.id,
		);
		if (existing) return { tracks, elem: existing, trackId: track.id };
	}
	const duration = mediaTimeFromSeconds({ seconds: asset.duration ?? 0 });
	if (duration <= 0) throw new Error("生成配音没有有效时长。");
	const create = buildElementFromMedia({ mediaId: asset.id, mediaType: "audio", name: asset.name, duration, startTime });
	if (create.type !== "audio" || create.sourceType !== "upload") throw new Error("无法创建配音片段。");
	const elem: UploadAudioElement = { ...create, duration, id };
	const placement = placeAudioInAvailableTrack(tracks, elem);
	if (!placement) throw new Error("无法在时间线放置配音。");
	return { tracks: placement.updatedTracks, elem, trackId: placement.targetTrackId };
}

export async function placeManualNarration({ visible, projectId, sceneId, startTime, asset, requestId }: {
	visible: EditorCore;
	projectId: string;
	sceneId: string;
	startTime: MediaTime;
	asset: MediaAsset;
	requestId: string;
}) {
	return navigator.locks.request(projectTimelineWriteLock(projectId), async () => {
		if (visible.project.getActiveOrNull()?.metadata.id === projectId && visible.save.getIsDirty()) await visible.save.flush();
		const before = (await storageService.loadProject({ id: projectId }))?.project;
		if (!before) throw new Error("生成时所在的项目已不可访问，配音未上轨。");
		return EditorCore.withProject(visible, projectId, async (scoped) => {
			const editor = visible.project.getActiveOrNull()?.metadata.id === projectId ? visible : scoped;
			const scenes = editor.scenes.getScenes();
			const scene = scenes.find(({ id }) => id === sceneId);
			if (!scene) throw new Error("生成时所在的场景已移除，配音未上轨。");
			if (editor === visible && (before.scenes.length !== scenes.length || before.scenes.some((saved) => {
				const mounted = scenes.find(({ id }) => id === saved.id);
				return !mounted || timelineRevision(saved.tracks) !== timelineRevision(mounted.tracks);
			}))) throw new Error("项目时间线已变化，请保存或重新打开项目后重试上轨。");
			attachGeneratedAudio(editor, asset);
			const placement = generatedAudioPlacement({ tracks: scene.tracks, asset, startTime, requestId });
			function update(tracks: SceneTracks) {
				if (editor.scenes.getActiveSceneOrNull()?.id === sceneId) {
					editor.timeline.updateTracks(tracks);
					return;
				}
				const scenes = editor.scenes.getScenes().map((item) => item.id === sceneId
					? { ...item, tracks, updatedAt: new Date() } : item);
				editor.scenes.setScenes({ scenes });
			}
			if (scene.tracks !== placement.tracks) {
				update(placement.tracks);
				try {
					await editor.project.saveCurrentProject({
						throwOnError: true,
						expectedUpdatedAt: editor === visible ? before.metadata.updatedAt.toISOString() : undefined,
					});
				} catch (error) {
					if (editor.project.getActiveOrNull()?.metadata.id === projectId &&
						editor.scenes.getScenes().find(({ id }) => id === sceneId)?.tracks === placement.tracks)
						update(scene.tracks);
					throw error;
				}
			}
			const saved = (await storageService.loadProject({ id: projectId }))?.project;
			const savedTrack = saved?.scenes.find(({ id }) => id === sceneId)?.tracks.audio.find(({ id }) => id === placement.trackId);
			if (!savedTrack?.elements.some((element) => element.id === placement.elem.id))
				throw new Error("配音文件已保存，但未能从目标场景读回上轨结果。");
			return placement.elem;
		});
	});
}
