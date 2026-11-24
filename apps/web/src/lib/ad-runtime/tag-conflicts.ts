import { aiRequestHeaders } from "./ai-settings-client";
import type { AdShot } from "../../../../../rust/ad-script/types";
import { captionTagConflicts, type TagConflict } from "../../../../../rust/ad-script/tag-conflict";

export async function reviewCaptionTags({ shots, signal, engine }: {
	shots: AdShot[]; signal: AbortSignal; engine: "local" | "codex";
}) {
	const conflicts: Record<string, TagConflict[]> = {};
	const review: Pick<AdShot, "id" | "subtitle" | "tags">[] = [];
	for (const shot of shots) {
		const found = captionTagConflicts(shot);
		if (found.length) conflicts[shot.id] = found;
		else if (engine !== "local" && shot.subtitle.trim() && shot.tags.length)
			review.push({ id: shot.id, subtitle: shot.subtitle, tags: shot.tags });
	}
	if (!review.length) return conflicts;
	const response = await fetch("/api/ad-script", { method: "POST", signal, headers: await aiRequestHeaders(signal),
		body: JSON.stringify({ action: "tag_conflicts", shots: review }) });
	const result = await response.json();
	if (!response.ok) throw Error(result.error || "未能完成字幕与标签核对。");
	for (const item of result.conflicts) (conflicts[item.id] ??= []).push({ tag: item.tag, reason: item.reason });
	return conflicts;
}
