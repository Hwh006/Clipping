import type { EditorCore } from "@/core";
import { readVideoFile } from "@/media/mediabunny";
import type { MediaAsset } from "@/media/types";
import { storageService } from "@/services/storage/service";
import type { AdTimelineClip } from "./types";

export function checkProject({
	editor,
	projectId,
}: {
	editor: EditorCore;
	projectId: string;
}) {
	if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
		throw new Error("剪辑项目已切换，请返回原项目重试。");
}

async function probe({ url, name, signal }: { url: string; name: string; signal?: AbortSignal }) {
	const response = await fetch(url, { signal });
	if (!response.ok) throw new Error(`读取视频失败（${response.status}）`);
	const blob = await response.blob();
	const file = new File([blob], name, { type: blob.type || "video/mp4" });
	const data = await readVideoFile({ file });
	if (!data.canDecode || !Number.isFinite(data.duration) || data.duration <= 0)
		throw new Error("浏览器无法解码这条视频");
	return { file, data };
}

export async function importAdClip({
	editor,
	projectId,
	clip,
	segment = false,
	signal,
	updateProjectFrameRate,
}: {
	editor: EditorCore;
	projectId: string;
	clip: AdTimelineClip;
	segment?: boolean;
	signal?: AbortSignal;
	updateProjectFrameRate?: boolean;
}): Promise<MediaAsset> {
	signal?.throwIfAborted();
	checkProject({ editor, projectId });
	const useProxy = segment && clip.outputKind !== "clip_index";
	const existing = editor.media
		.getAssets()
		.find(
			(asset) =>
				asset.adSource?.skuId === clip.skuId &&
				((!useProxy && asset.adSource.key === clip.sourceUrl) ||
					(clip.outputKind !== "clip_index" && asset.adSource.key === clip.previewUrl)),
		);
	if (existing) {
		if (
			useProxy &&
			clip.sourceAssetId &&
			existing.adSource &&
			(existing.adSource.sourceAssetId !== clip.sourceAssetId ||
				existing.adSource.sourceIn !== clip.sourceIn ||
				existing.adSource.sourceOut !== clip.sourceOut)
		) {
			const adSource = {
				...existing.adSource,
				sourceAssetId: clip.sourceAssetId,
				sourceIn: clip.sourceIn,
				sourceOut: clip.sourceOut,
			};
			await editor.media.linkAdLibraryAsset({
				projectId,
				mediaId: existing.id,
				adLibraryAssetId: clip.sourceAssetId,
				adSource,
			});
			return { ...existing, adSource };
		}
		return existing;
	}
	let key = useProxy ? clip.previewUrl : clip.sourceUrl;
	let offset = useProxy ? (clip.previewSourceIn ?? clip.sourceIn) : 0;
	let video: Awaited<ReturnType<typeof probe>>;
	try {
		video = await probe({
			url: key,
			name: useProxy ? `${clip.label}.mp4` : clip.sourceName,
			signal,
		});
	} catch (originalError) {
		if (clip.outputKind === "clip_index" || !clip.previewUrl || clip.previewUrl === key) throw originalError;
		key = clip.previewUrl;
		offset = clip.previewSourceIn ?? clip.sourceIn;
		video = await probe({ url: key, name: `${clip.label}.mp4`, signal });
	}
	const { data, file } = video;
	const { canStore } = await storageService.canStoreFile({ size: file.size });
	if (!canStore) throw new Error("浏览器空间不足，无法保存选中的视频。");
	signal?.throwIfAborted();
	checkProject({ editor, projectId });
	const url = URL.createObjectURL(file);
	const asset = await editor.media.addMediaAsset({
		projectId,
		updateProjectFrameRate,
		asset: {
			file,
			url,
			name: file.name,
			type: "video",
			width: data.width,
			height: data.height,
			duration: data.duration,
			fps: Math.round(data.fps),
			hasAudio: data.hasAudio,
			thumbnailUrl: data.thumbnailUrl ?? undefined,
			adSource: {
				sourceName: clip.sourceName,
				sourceAssetId: clip.sourceAssetId,
				sourceUrl: clip.sourceUrl,
				skuId: clip.skuId,
				key,
				offset,
				...(key === clip.previewUrl
					? {
							clipId: clip.id,
							sourceIn: clip.sourceIn,
							sourceOut: clip.sourceOut,
							tags: [...clip.tags],
						}
					: {}),
			},
		},
	});
	if (!asset) {
		URL.revokeObjectURL(url);
		throw new Error(`未能将「${clip.sourceName}」保存到项目素材库。`);
	}
	return asset;
}
