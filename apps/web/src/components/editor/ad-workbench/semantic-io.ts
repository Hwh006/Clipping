import { describeScene } from "@/lib/ad-timeline/receipt";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { aiRequestHeaders } from "@/lib/ad-runtime/ai-settings-client";
import { describeSemanticVersion, readSemanticVersion, readSemanticVersionRun, type SavedSemanticVersion, type SemanticCard } from "./semantic-ledger";

export async function semanticCall<T>({
	input,
	signal,
}: {
	input: object;
	signal: AbortSignal;
}): Promise<T> {
	const response = await fetch("/api/ad-runtime/semantic", {
		method: "POST",
		headers: await aiRequestHeaders(signal),
		body: JSON.stringify(input),
		signal,
	});
	const value = await response.json();
	if (!response.ok) throw new Error(value.error ?? "文案直剪请求失败。");
	return value;
}

export async function piSelectSegment<T>({
	projectId, input, signal, expectedSkillFingerprint,
}: { projectId: string; input: object; signal: AbortSignal; expectedSkillFingerprint?: string }) {
	const response = await fetch("/api/ad-runtime/pi/segment", {
		method: "POST",
		headers: await aiRequestHeaders(signal),
		body: JSON.stringify({ projectId, input, expectedSkillFingerprint, continuingAcceptedTask: true }),
		signal,
	});
	const value = await response.json();
	if (!response.ok) throw new Error(value.error ?? "Pi 查片失败。");
	return value as T;
}

export async function isSemanticCreationEnabled(signal: AbortSignal) {
	const response = await fetch("/api/ad-runtime/semantic", {
		cache: "no-store",
		signal,
	});
	if (!response.ok) throw new Error("文案直剪入口状态暂不可核对。");
	const value: unknown = await response.json();
	if (
		value &&
		typeof value === "object" &&
		"newTasksEnabled" in value &&
		typeof value.newTasksEnabled === "boolean"
	)
		return value.newTasksEnabled;
	throw new Error("文案直剪入口状态暂不可核对。");
}

async function narrationDeliveryNotes(version: SavedSemanticVersion) {
	const run = await readSemanticVersionRun(version);
	const state = run?.generatedNarration;
	if (!state || state.copyRevision !== version.arrangement.copy.revision) return [];
	if (!state.assetId && (state.cancelled || state.continueWithoutAlignment))
		return [state.failure ? `配音生成失败（${state.failure.reason}），已按无配音继续。` : "已按无配音继续。"];
	if (!state.assetId) return [];
	if (!version.snapshot.scene.tracks.audio.some(track => track.elements.some(element =>
		element.sourceType === "upload" && element.mediaId === state.assetId)))
		return ["配音文件已保存，成片中未能核对其上轨结果。"];
	const copy = version.arrangement.copy.text;
	const unplaced = new Set(state.unplacedSegments ?? []);
	const temporary = version.arrangement.segments.flatMap(row => row.subtitles.filter(card => card.timing === "temporary"));
	const pending = version.arrangement.segments.flatMap(row => row.pendingSubtitles ?? []);
	pending.push(...(state.captions?.filter(row => unplaced.has(row.segmentId)).flatMap(row => row.ranges) ?? []));
	const describe = ({ start, end }: { start: number; end: number }) => `「${copy.slice(start, end).trim()}」`;
	return [`配音 ${state.voiceName ?? state.voice} 已保存并上轨（${state.durationSec?.toFixed(2)} 秒）。`,
		...(state.continueWithoutAlignment ? ["配音在重试后加入，已有字幕和画面保持原样，可手动调整。"] : []),
		...(temporary.length ? [`临时时码，待手动调整：${temporary.map(card => describe(card.range)).join("、")}。`] : []),
		...(pending.length ? [`无可用字幕间隔，待补：${pending.map(describe).join("、")}。`] : [])];
}

export async function delivered({
	projectId,
	card,
}: {
	projectId: string;
	card: SemanticCard;
}) {
	const version = await readSemanticVersion({
		projectId,
		taskId: card.taskId,
		number: card.number,
	});
	if (!version || version.operationId !== card.operationId || version.sceneId !== card.sceneId ||
		version.arrangement.projectId !== projectId || version.arrangement.taskId !== card.taskId)
		throw new Error("保存的版本回执待核对。");
	const { sourceAudioWarnings } = describeScene({ scene: version.snapshot.scene, assets: [] });
	const sourceAudioNote = sourceAudioWarnings?.length ? ["原声解析失败，画面已保留：" + sourceAudioWarnings.join("、")] : [];
	if (version.roughCut) {
		const receipt = readSemanticTimeline({ scene: version.snapshot.scene, arrangement: version.arrangement, operationId: card.operationId });
		if (receipt.revision !== version.revision || JSON.stringify(receipt.segmentElements) !== JSON.stringify(version.segmentElements))
			throw new Error("保存快照与该版本的入轨回执不一致。");
		const skipped = version.roughCut.skipped.filter(({ reason }) => reason !== "该段字幕无可用时间窗，等待手动处理").map(({ segmentId }) =>
			version.arrangement.sourceSegments?.find((row) => row.id === segmentId)?.text.trim() ?? segmentId);
		const notes = version.arrangement.segments.flatMap((row) => row.selection.coverage.flatMap((coverage) =>
			(coverage.status === "missing" || coverage.status === "partial") && row.targets.some((t) =>
				t.id === coverage.targetId && t.level !== "must") ? [coverage.detail] : []));
		return { semanticCard: card, text: [
			"已保存视频 V" + card.number + "，可在时间线播放和编辑。",
			...(skipped.length ? ["已按要求跳过：" + skipped.join("、")] : []),
			...(notes.length ? ["辅助画面处理：" + [...new Set(notes)].join("；")] : []),
			...sourceAudioNote,
			...await narrationDeliveryNotes(version),
		].join("\n") };
	}
	const gaps = describeSemanticVersion(version).flatMap((segment) =>
		segment.gaps.map(
			(gap) => `「${segment.text.trim()}」${gap.description}。${gap.detail}`,
		),
	);
	return {
		semanticCard: card,
		text: [gaps.length ? "初剪待补，已保存视频 V" + card.number + "。" : "已保存视频 V" + card.number + "，可在时间线播放和编辑。",
			...gaps, ...sourceAudioNote].join("\n"),
	};
}
