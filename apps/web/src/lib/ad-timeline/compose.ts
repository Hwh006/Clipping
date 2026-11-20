import type { MediaAsset } from "@/media/types";
import type { TCanvasSize } from "@/project/types";
import {
	buildElementFromMedia,
	buildTextElement,
} from "@/timeline/element-utils";
import type {
	TextElement,
	VideoElement,
	SceneTracks,
	TextTrack,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import {
	mediaTimeFromSeconds,
	roundMediaTime,
	TICKS_PER_SECOND,
	type MediaTime,
} from "@/wasm";
import type { AdTimelineRow } from "./types";

export function validateRow({
	row,
	skuId,
}: {
	row: AdTimelineRow;
	skuId: string;
}) {
	if (
		!row.id ||
		!Number.isFinite(row.duration) ||
		row.duration <= 0 ||
		!Number.isFinite(row.transition) ||
		row.transition < 0 ||
		row.transition >= row.duration
	)
		throw new Error("请检查镜头时长及转场预留时间。");
	const clip = row.clip;
	if (!clip) return;
	if (clip.skuId !== (row.skuId ?? skuId))
		throw new Error("所选素材与任务规格不符，请重新查片。");
	if (
		row.queryFailed ||
		!Number.isFinite(clip.sourceIn) ||
		!Number.isFinite(clip.sourceOut) ||
		clip.sourceIn < 0 ||
		clip.sourceOut <= clip.sourceIn ||
		clip.sourceOut - clip.sourceIn + 0.001 < row.duration
	)
		throw new Error(
			`「${clip.label}」可用区间不足或查询失败，请调整计划时长或另选候选。`,
		);
}

export function composeRow({
	row,
	asset,
	start,
	canvas,
}: {
	row: AdTimelineRow;
	asset?: MediaAsset;
	start: number;
	canvas: TCanvasSize;
}): { duration: MediaTime; picture?: VideoElement; text?: TextElement } {
	const startTime = mediaTimeFromSeconds({ seconds: start });
	let duration = mediaTimeFromSeconds({ seconds: row.duration });
	let picture: VideoElement | undefined;
	if (row.clip) {
		if (!asset?.duration) throw new Error("项目中缺少选中的视频。");
		const sourceDuration = mediaTimeFromSeconds({ seconds: asset.duration });
		const trimStart = mediaTimeFromSeconds({
			seconds: row.clip.sourceIn - (asset.adSource?.offset ?? 0),
		});
		// Demuxed media can finish up to one frame before its container/fixture end.
		const sourceEnd = mediaTimeFromSeconds({
			seconds: row.clip.sourceOut - (asset.adSource?.offset ?? 0),
		});
		const available = Math.min(sourceDuration, sourceEnd) - trimStart;
		if (
			trimStart < 0 ||
			available <= 0 ||
			duration - available > TICKS_PER_SECOND / (asset.fps || 30) + 1
		)
			throw new Error(`「${row.clip.sourceName}」无法覆盖分镜的完整源区间。`);
		duration = roundMediaTime({ time: Math.min(duration, available) });
		const base = buildElementFromMedia({
			mediaId: asset.id,
			mediaType: "video",
			name: row.clip.label,
			startTime,
			duration: sourceDuration,
		});
		if (base.type !== "video") throw new Error("视频轨类型无效。");
		picture = {
			...base,
			id: generateUUID(),
			trimStart,
			duration,
			trimEnd: roundMediaTime({ time: sourceDuration - trimStart - duration }),
			ad: {
				role: "picture",
				rowId: row.id,
				clipId: row.clip.id,
				tags: [...row.clip.tags],
			},
		};
	}
	const content = picture
		? row.subtitle
		: `待补素材\n${row.gapReason || "缺少符合要求的画面"}`;
	if (!content) return { duration, picture };
	const transition = mediaTimeFromSeconds({ seconds: row.transition });
	const fontSize = Math.min(
		4.5,
		(canvas.width / canvas.height) * (picture ? 6.2 : 4.2),
	);
	const textBase = buildTextElement({
		startTime,
		raw: {
			name: picture
				? `字幕 · ${row.subtitle}`
				: `待补 · ${row.gapReason ?? row.id}`,
			duration:
				picture && transition < duration
					? roundMediaTime({ time: duration - transition })
					: duration,
			params: {
				content,
				fontSize,
				fontFamily: "Arial",
				color: "#ffffff",
				fontWeight: "bold",
				"background.enabled": true,
				"background.color": "#151515",
				"transform.positionY": picture ? canvas.height * 0.31 : 0,
			},
		},
	});
	if (textBase.type !== "text") throw new Error("字幕轨类型无效。");
	return {
		duration,
		picture,
		text: {
			...textBase,
			id: generateUUID(),
			ad: {
				rowId: row.id,
				role: picture ? "subtitle" : "gap",
				reason: picture ? undefined : row.gapReason,
				queryFailed: row.queryFailed,
				keywords: picture ? row.keywords : undefined,
			},
		},
	};
}

export function addRowElements({
	tracks,
	built,
}: {
	tracks: SceneTracks;
	built: ReturnType<typeof composeRow>;
}): SceneTracks {
	const main = built.picture
		? { ...tracks.main, elements: [...tracks.main.elements, built.picture] }
		: tracks.main;
	const text = built.text;
	if (!text) return { ...tracks, main };
	const existing = tracks.overlay.find(
		(track): track is TextTrack =>
			track.type === "text" && track.name === "广告字幕与待补提示",
	);
	const updated: TextTrack = existing
		? { ...existing, elements: [...existing.elements, text] }
		: {
				type: "text",
				id: generateUUID(),
				name: "广告字幕与待补提示",
				hidden: false,
				elements: [text],
			};
	return {
		...tracks,
		main,
		overlay: existing
			? tracks.overlay.map((track) =>
					track.id === existing.id ? updated : track,
				)
			: [updated, ...tracks.overlay],
	};
}
