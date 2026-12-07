import type { EditorCore } from "@/core";
import { readWorkTrack } from "@/lib/ad-timeline/production-track";
import { TICKS_PER_SECOND } from "@/wasm";
import type { VideoElement } from "@/timeline/types";
import { framePlaybackRole } from "../../../../../../rust/ad-script/semantic-window.mjs";
import type { SelectionFrame } from "../../../../../../rust/ad-script/types";
import { productionRequest } from "../../../../../../rust/ad-script/production-request";
import { requestsSubtitleRegeneration, regenerationPictureOrdinals } from "../../../../../../rust/ad-script/audio/production";
import { readLatestSemanticVersion, readSemanticRun, readSemanticVersion, readSemanticVersionRun, reserveSemanticRun } from "./semantic-ledger";
import { executeSemanticRun } from "./semantic-run";

export async function regenerateFromSubtitles({ editor, projectId, taskId, operationId, chatId, text, originalText, userMessageId, signal, status }: {
	editor: EditorCore;
	projectId: string;
	taskId: string | undefined;
	operationId: string;
	chatId: string;
	text: string;
	originalText: string;
	userMessageId: string;
	signal: AbortSignal;
	status: (message: string) => void;
}) {
	if (!requestsSubtitleRegeneration(productionRequest(originalText).instruction) || !originalText.includes(text.trim()))
		throw new Error("需要本轮用户明确委托根据现有字幕重新生成视频。");
	if (!taskId) return { text: "请指定要根据字幕重新生成的原视频。", semanticWaiting: true as const };
	const existing = await readSemanticRun({ projectId, operationId });
	if (existing?.regeneration && existing.chatId === chatId && existing.taskId === taskId)
		return executeSemanticRun({ editor, run: existing, signal, status, resuming: true });
	const explicit = text.match(/(?:视频\s*)?[Vv](\d+)/u);
	const version = explicit ? await readSemanticVersion({ projectId, taskId, number: Number(explicit[1]) }) :
		await readLatestSemanticVersion({ projectId, taskId });
	if (!version) return { text: "没有找到指定视频的实际保存版本。请确认原视频。", semanticWaiting: true as const };
	const sourceRun = await readSemanticVersionRun(version);
	if (!sourceRun?.productionId) return { text: "无法核对这个视频的制作任务和商品范围，请指定有制作记录的视频。", semanticWaiting: true as const };
	await editor.save.flush();
	const scene = await readWorkTrack({ editor, projectId, sceneId: version.sceneId });
	if (!scene) return { text: "找不到原视频时间线，无法核对你刚修改的字幕。", semanticWaiting: true as const };
	const captionTracks = scene.tracks.overlay.flatMap(track => track.type === "text" && track.elements.some(element =>
		element.ad?.role === "subtitle" || element.subtitleTimingSource === "imported" || track.name === "广告字幕") ? [track] : []);
	if (captionTracks.length !== 1) return { text: captionTracks.length ? "找到多条字幕轨，请明确采用哪条字幕轨。" : "原视频没有可用于重新生成的字幕。", semanticWaiting: true as const };
	const cards = [...captionTracks[0].elements].sort((a, b) => a.startTime - b.startTime);
	const rows = version.arrangement.segments;
	const replace = regenerationPictureOrdinals(text, rows.length);
	if (replace === "ambiguous") return { text: "请明确要重新选片的段落，例如第一段、最后一段或全部画面。", semanticWaiting: true as const };
	const mediaIds = new Map(editor.media.getAssets().map(asset => [asset.id, asset.adSource?.sourceAssetId]));
	const assetsBySegment = new Map<string, Set<string>>();
	for (const element of scene.tracks.main.elements) {
		if (element.type !== "video" || !element.ad?.rowId) continue;
		const id = mediaIds.get(element.mediaId);
		if (!id) continue;
		const assets = assetsBySegment.get(element.ad.rowId) ?? new Set<string>();
		assets.add(id);
		assetsBySegment.set(element.ad.rowId, assets);
	}
	let manuscript = "";
	const pictureScope: NonNullable<NonNullable<typeof existing>["regeneration"]> = {
		sourceVersion: version.number, initialAudioTracks: [], pictureScope: [], preservedPictures: {}, retainedElements: [],
	};
	for (const card of cards) {
		const value = String(card.params.content ?? "").trim();
		if (!value) continue;
		const start = manuscript.length;
		manuscript += (manuscript ? "\n" : "") + value;
		const ordinal = rows.findIndex(row => row.id === card.ad?.rowId) + 1;
		pictureScope.pictureScope.push({ range: { start, end: manuscript.length }, segmentId: card.ad?.rowId,
			keepAssetIds: [...(assetsBySegment.get(card.ad?.rowId ?? "") ?? [])], replace: replace === "all" || replace.has(ordinal) });
	}
	if (!manuscript || manuscript.length > 20000)
		return { text: "现有字幕为空或超过当前采用稿长度，请核对字幕后继续。", semanticWaiting: true as const };
	if (pictureScope.pictureScope.some(row => !row.replace && !row.keepAssetIds.length))
		return { text: "现有部分字幕对应的画面缺少可验证的原片。请明确可重新选片的范围。", semanticWaiting: true as const };
	for (const segmentId of new Set(pictureScope.pictureScope.flatMap(row => !row.replace && row.segmentId ? [row.segmentId] : []))) {
		const selected = rows.find(row => row.id === segmentId)?.selection;
		const live = scene.tracks.main.elements.filter((element): element is VideoElement => element.type === "video" && element.ad?.rowId === segmentId)
			.sort((a, b) => a.startTime - b.startTime);
		const pictures = live.flatMap(element => {
			const picture = selected?.pictures.find(row => row.id === element.ad?.pictureId && row.source.assetId === mediaIds.get(element.mediaId));
			if (!picture || element.type !== "video" || (element.retime && element.retime.rate !== 1)) return [];
			const source = { ...picture.source, sourceIn: element.trimStart / TICKS_PER_SECOND,
				sourceOut: (element.trimStart + element.duration) / TICKS_PER_SECOND };
			const evidence = picture.evidence.flatMap<SelectionFrame>(frame => {
				const playbackRole = framePlaybackRole(frame, source, picture.sourceDurationSec);
				return playbackRole === "playback" || playbackRole === "reference" ? [{ ...frame, playbackRole }] : [];
			});
			if (evidence.length !== picture.evidence.length || !evidence.some(frame => frame.playbackRole === "playback")) return [];
			return [{ ...picture, source, evidence, targetEvidence: undefined }];
		});
		if (pictures.length !== live.length || !live.length || !selected?.publishRevision)
			return { text: `第 ${rows.findIndex(row => row.id === segmentId) + 1} 段当前画面的源区间无法重新核对。请确认是否允许重新选片。`, semanticWaiting: true as const };
		pictureScope.preservedPictures[segmentId] = { pictures, publishRevision: selected.publishRevision };
		pictureScope.retainedElements.push(...live);
	}
	pictureScope.initialAudioTracks = scene.tracks.audio.flatMap(track => {
		const elements = track.elements.filter(element => element.id !== sourceRun.narrationSource?.elementId &&
			(element.sourceType !== "upload" || element.mediaId !== sourceRun.generatedNarration?.assetId));
		return elements.length ? [{ ...track, elements }] : [];
	});
	const run = await reserveSemanticRun({ projectId, taskId, operationId, chatId, productionId: sourceRun.productionId,
		sceneId: crypto.randomUUID(), skuId: sourceRun.skuId, productId: sourceRun.productId,
		projectSlots: sourceRun.projectSlots, memoryRefs: sourceRun.memoryRefs, taskAssetScope: sourceRun.taskAssetScope,
		instruction: text, originalMessage: originalText, sourceUserMessageId: userMessageId, regeneration: pictureScope,
		request: { mode: "adopt", copy: { text: manuscript, source: "user", retain: [] } },
	}, version.arrangement.copy.revision);
	return executeSemanticRun({ editor, run, signal, status });
}
