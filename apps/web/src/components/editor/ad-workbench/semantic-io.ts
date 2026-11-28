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
	if (!version || version.operationId !== card.operationId)
		throw new Error("保存的版本回执待核对。");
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

