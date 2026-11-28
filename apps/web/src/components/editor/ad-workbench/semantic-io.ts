import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { aiRequestHeaders } from "@/lib/ad-runtime/ai-settings-client";
import { describeSemanticVersion, readSemanticVersion, type SemanticCard } from "./semantic-ledger";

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
	if (version.roughCut) {
		const receipt = readSemanticTimeline({ scene: version.snapshot.scene, arrangement: version.arrangement, operationId: card.operationId });
		if (receipt.revision !== version.revision || JSON.stringify(receipt.segmentElements) !== JSON.stringify(version.segmentElements))
			throw new Error("保存快照与该版本的入轨回执不一致。");
		const skipped = version.roughCut.skipped.map(({ segmentId }) =>
			version.arrangement.sourceSegments?.find((row) => row.id === segmentId)?.text.trim() ?? segmentId);
		const notes = version.arrangement.segments.flatMap((row) => row.selection.coverage.flatMap((coverage) =>
			(coverage.status === "missing" || coverage.status === "partial") && row.targets.some((t) =>
				t.id === coverage.targetId && t.level !== "must") ? [coverage.detail] : []));
		return { semanticCard: card, text: [
			"已保存视频 V" + card.number + "，可在时间线播放和编辑。",
			...(skipped.length ? ["已按要求跳过：" + skipped.join("、")] : []),
			...(notes.length ? ["辅助画面处理：" + [...new Set(notes)].join("；")] : []),
		].join("\n") };
	}
	const gaps = describeSemanticVersion(version).flatMap((segment) =>
		segment.gaps.map(
			(gap) => `「${segment.text.trim()}」${gap.description}。${gap.detail}`,
		),
	);
	return {
		semanticCard: card,
		text: gaps.length
			? "初剪待补，已保存视频 V" + card.number + "。\n" + gaps.join("\n")
			: "已保存视频 V" + card.number + "，可在时间线播放和编辑。",
	};
}

