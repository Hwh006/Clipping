import { api } from "@/components/editor/ad-library/client";
import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import type { TCanvasSize } from "@/project/types";
import {
	buildElementFromMedia,
	buildTextElement,
} from "@/timeline/element-utils";
import type { TextElement, VideoElement } from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { mediaTimeFromSeconds, roundMediaTime, TICKS_PER_SECOND } from "@/wasm";
import type {
	SubtitlePlacement,
	TimelineWindow,
	VerifiedPicture,
} from "../../../../../rust/ad-script/semantic-cut";
import { frameFitsPlacement } from "../../../../../rust/ad-script/semantic-window.mjs";
import { importAdClip } from "./media";
import type { AdTimelineClip } from "./types";

export const semanticTick = 1 / TICKS_PER_SECOND;
export const mediaTime = (seconds: number) => mediaTimeFromSeconds({ seconds });

export interface SemanticClipProvider {
	editor: EditorCore;
	projectId: string;
	mediaTaskId: string;
	excludedAssetIds?: string[];
	signal?: AbortSignal;
	resolveClip?: (picture: VerifiedPicture) => Promise<AdTimelineClip>;
	updateProjectFrameRate?: boolean;
}

export function availableSemanticMedia({
	asset,
	picture,
}: {
	asset: MediaAsset | undefined;
	picture: VerifiedPicture;
}) {
	const duration = asset?.duration;
	if (
		asset &&
		asset.type === "video" &&
		asset.adSource?.offset === 0 &&
		asset.adSource.sourceAssetId === picture.source.assetId &&
		asset.adSource.skuId === picture.source.skuId &&
		duration !== undefined &&
		Number.isFinite(duration) &&
		duration > 0
	)
		return { ...asset, duration };
}

export async function importSemanticPicture({
	provider,
	picture,
}: {
	provider: SemanticClipProvider;
	picture: VerifiedPicture;
}) {
	const {
		editor,
		projectId,
		mediaTaskId,
		excludedAssetIds = [],
		signal,
		resolveClip,
		updateProjectFrameRate,
	} = provider;
	const { source } = picture;
	const clip = resolveClip
		? await resolveClip(picture)
		: (
				await api.command<{ clip: AdTimelineClip }>({
					projectId,
					name: "inspect_semantic_picture",
					input: {
						taskId: mediaTaskId,
						skuId: source.skuId,
						excludedAssetIds,
						source,
					},
					signal,
				})
			).clip;
	if (
		!clip ||
		clip.outputKind !== "clip_index" ||
		!clip.sourceUrl ||
		clip.id !== source.clipId ||
		clip.skuId !== source.skuId ||
		clip.sourceAssetId !== source.assetId ||
		clip.sourceIn !== source.sourceIn ||
		clip.sourceOut !== source.sourceOut
	)
		throw new Error(`采用片段 ${picture.id} 的原片、时码或规格已改变。`);
	const imported = await importAdClip({
		editor,
		projectId,
		clip,
		signal,
		updateProjectFrameRate,
	});
	const asset = availableSemanticMedia({ asset: imported, picture });
	if (!asset)
		throw new Error(`未能核对「${source.sourceName}」的完整已导入原片。`);
	return { asset, tags: clip.tags };
}

export function buildSemanticPicture({
	picture,
	rowId,
	timeline,
	asset,
	tags,
	previous,
}: {
	picture: VerifiedPicture;
	rowId: string;
	timeline: TimelineWindow;
	asset: MediaAsset & { duration: number };
	tags: string[];
	previous?: VideoElement;
}): VideoElement {
	const { source } = picture;
	const sourceDuration = mediaTime(asset.duration);
	const trimStart = mediaTime(source.sourceIn);
	const startTime = mediaTime(timeline.startSec);
	const duration = roundMediaTime({
		time: mediaTime(timeline.endSec) - startTime,
	});
	const trimEnd = roundMediaTime({
		time: sourceDuration - trimStart - duration,
	});
	if (
		duration <= 0 ||
		trimEnd < 0 ||
		picture.evidence.some(frame => frame.frameAtSec < 0 || frame.frameAtSec >= asset.duration ||
			!frameFitsPlacement(frame, source, timeline.startSec, timeline.endSec))
	)
		throw new Error(
			`「${source.sourceName}」的可解码区间无法保留采用片段及证据。`,
		);
	const base =
		previous ??
		buildElementFromMedia({
			mediaId: asset.id,
			mediaType: "video",
			name: picture.description,
			duration: sourceDuration,
			startTime,
		});
	if (base.type !== "video") throw new Error("视频轨元素无效。");
	return {
		...base,
		id: previous?.id ?? generateUUID(),
		mediaId: asset.id,
		name: picture.description,
		sourceDuration,
		startTime,
		trimStart,
		trimEnd,
		duration,
		ad: {
			...previous?.ad,
			role: "picture",
			rowId,
			pictureId: picture.id,
			clipId: source.clipId,
			tags,
		},
	};
}

export function buildSemanticSubtitle({
	card,
	content,
	rowId,
	canvas,
	previous,
}: {
	card: SubtitlePlacement;
	content: string;
	rowId: string;
	canvas: TCanvasSize;
	previous?: TextElement;
}): TextElement {
	const { range, timeline } = card;
	const startTime = mediaTime(timeline.startSec);
	const duration = roundMediaTime({
		time: mediaTime(timeline.endSec) - startTime,
	});
	if (duration <= 0) throw new Error(`文案段 ${rowId} 的字幕时间窗过短。`);
	const name = `${card.timing === "temporary" ? "待调整字幕" : "字幕"} · ${content}`;
	const subtitle =
		previous ??
		buildTextElement({
			startTime,
			raw: {
				name,
				duration,
				params: {
					content,
					fontSize: Math.min(4.5, (canvas.width / canvas.height) * 6.2),
					fontFamily: "Arial",
					color: "#ffffff",
					fontWeight: "bold",
					"background.enabled": true,
					"background.color": "#151515",
					"transform.positionY": canvas.height * 0.31,
				},
			},
		});
	if (subtitle.type !== "text") throw new Error("字幕轨元素无效。");
	return {
		...subtitle,
		id: previous?.id ?? generateUUID(),
		name,
		startTime,
		duration,
		params: { ...subtitle.params, content },
		ad: { ...previous?.ad, role: "subtitle", rowId, copyRange: range },
	};
}
