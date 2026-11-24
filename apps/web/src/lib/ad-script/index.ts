// Framework-independent storyboard rules are shared with local tooling.
import { manuscriptRows, lockedConditions } from "../../../../../rust/ad-script/shot-conditions";
import { aiRequestHeaders } from "@/lib/ad-runtime/ai-settings-client";
export * from "../../../../../rust/ad-script/types";
export {
	requestsCurrentCut,
	requireReadyFootage,
} from "../../../../../rust/ad-script/generation";
export {
	resolveScope,
	words,
	candidateGap,
	applyShotEdit,
	matchShotTags,
	skuClips,
	refreshShot,
	pickClip,
	shotIssues,
	shotAdvice,
} from "../../../../../rust/ad-script/search";
export {
	statedFocus,
	requestsNewStoryboard,
	fixedChatPlan,
	asksForExplanation,
	describeAmendment,
	type PendingAdBrief,
} from "../../../../../rust/ad-script/chat";
export {
	requiredView,
	refocusStoryboard,
	targetIndex,
} from "../../../../../rust/ad-script/draft";
import {
	alignShots,
	buildLineShots,
	copyLocal,
	lineDuration,
	type CopyRequest,
	type AdoptedCopy,
} from "../../../../../rust/ad-script/copy";
export {
	copyFromMessage,
	asksCopyOptimization,
	retainedLines,
	declinedCopy,
} from "../../../../../rust/ad-script/copy";
export { goalDuration, requestedGoal, requestedSellingPoint } from "../../../../../rust/ad-script/draft";
import {
	draftLocal,
	amendLocal,
	getFocus,
	goalDuration,
} from "../../../../../rust/ad-script/draft";
import type {
	AdShot,
	AmendInput,
	DraftInput,
	DraftResult,
} from "../../../../../rust/ad-script/types";

type ProjectScope = { projectId?: string; conditionShotIds?: string[] };
class StoryboardModelError extends Error {}

async function requestAgent<T>({
	action,
	input,
}: {
	action: "draft" | "amend" | "conditions";
	input: (DraftInput | AmendInput) & ProjectScope;
}): Promise<T> {
	const product = input.catalog.products.find((p) => p.id === input.productId);
	if (!product?.skus.some((s) => s.id === input.skuId))
		throw new Error("请先选定本次商品和规格。");
	const res = await fetch("/api/ad-script", {
		method: "POST",
		headers: await aiRequestHeaders(input.signal),
		signal: input.signal,
		body: JSON.stringify({
			action,
			projectId: input.projectId,
			query: input.query,
			productId: input.productId,
			skuId: input.skuId,
			existingScript: input.existingScript,
			adoptedCopy: input.adoptedCopy,
			conditionShotIds: input.conditionShotIds,
			trialClipIds: input.trialClipIds,
			focus: input.focus,
			shots: "shots" in input ? input.shots : undefined,
		}),
	});
	const result = await res.json();
	if (!res.ok) {
		const message = result.error || "分镜 Agent 调用失败。";
		if (result.code === "AI_MODEL_FAILED" || res.status === 409) throw new StoryboardModelError(message);
		throw new Error(message);
	}
	return result;
}
/**
 * 一行文案 = 一个镜头。先按行建骨架，再由 Agent 补画面，最后按行锁定口播与时长。
 * 同一工作稿重跑时用 LCS 对齐既有镜头，匹配上的镜保留 ID 与选段，改过的行标 `stale`。
 */
async function lineDraft({
	input,
	adopted,
	lines,
}: {
	input: DraftInput & ProjectScope;
	adopted: AdoptedCopy;
	lines: string[];
}): Promise<DraftResult> {
	const previous = input.previousShots ?? [];
	const alignment = previous.length ? alignShots(previous, lines) : undefined;
	let shots =
		alignment?.shots ??
		buildLineShots(lines, input, { visualFromLine: input.engine !== "codex" });
	// 对齐后新增的镜头没有画面：本地引擎没有模型可用，只能用口播兜底，
	// 至少保证检索有输入，再由工作台提示「待补画面」。
	const locked = lockedConditions(shots, adopted, input.catalog, input.query);
	const pending = shots.map((shot, i) => !shot.search || shot.stale ||
		!shot.visual.trim() || locked[i].requirements.some((need) => !shot.visual.includes(need)));
	const needsWork = pending.some(Boolean);
	if (needsWork && input.engine === "codex") {
		const conditionShotIds = shots.filter((_shot, i) => pending[i]).map((shot) => shot.id);
		const filled = await requestAgent<{ shots: AdShot[] }>({ action: "conditions", input: { ...input, shots, conditionShotIds } });
		const byId = new Map(filled.shots.map((row) => [row.id, row]));
		shots = shots.map((shot, i) => {
			if (!pending[i]) return shot;
			const row = byId.get(shot.id);
			if (!row) throw new Error("分镜补画面回包缺少目标镜头。");
			return { ...shot, ...row, stale: shot.search ? true : shot.stale, gap: "", tagRequirements: undefined };
		});
	} else {
		shots = shots.map((shot, i) => {
			if (!pending[i]) return shot;
			const visual = shot.stale ? shot.voiceover : shot.visual || shot.voiceover;
			return { ...shot, subtitle: shot.voiceover, visual: [visual, ...locked[i].requirements.filter((need) => !visual.includes(need))].join("；"),
				subject: shot.subject || "无", stale: shot.search ? true : shot.stale, catalogTags: true };
		});
	}
	shots = shots.map((shot, i) => ({ ...shot, conditionsProtocol: "v3.1", explicitVisualRequirements: locked[i].explicit }));
	const seconds = Math.round(shots.reduce((sum, shot) => sum + shot.duration, 0) * 100) / 100;
	const targetSeconds = goalDuration(input.query);
	const planned = { shots, adoptedCopy: adopted, timing: { seconds, targetSeconds, difference: targetSeconds === undefined ? 0 : Number((seconds - targetSeconds).toFixed(2)) } };
	return {
		...getFocus(input),
		method: alignment
			? "按行对齐（保留原有选段）"
			: input.engine === "codex"
				? "按行分镜（Agent 补画面）"
				: "按行分镜（本地）",
		shots: planned.shots,
		adoptedCopy: planned.adoptedCopy,
		timing: planned.timing,
	};
}

export async function draftStoryboard(
	input: DraftInput & ProjectScope,
): Promise<DraftResult> {
	const scoped =
		input.trialClipIds === undefined
			? input
			: {
					...input,
					catalog: {
						...input.catalog,
						clips: input.catalog.clips.filter((clip) =>
							input.trialClipIds!.includes(clip.id),
						),
					},
				};
	const adopted = scoped.adoptedCopy;
	const lines = adopted && !scoped.existingScript ? manuscriptRows(adopted) : undefined;
	if (adopted && lines?.length)
		return lineDraft({ input: { ...input, adoptedCopy: adopted }, adopted, lines });
	return input.engine === "codex"
		? requestAgent<DraftResult>({ action: "draft", input: scoped })
		: draftLocal(scoped);
}
export async function composeCopy({
	input,
	config,
}: {
	input: CopyRequest;
	config: {
		engine: string;
		signal: AbortSignal;
		projectId: string;
		productId: string;
		skuId: string;
		trialClipIds: string[];
	};
}): Promise<AdoptedCopy> {
	if (config.engine !== "codex") return copyLocal(input);
	const response = await fetch("/api/ad-script", {
		method: "POST",
		signal: config.signal,
		headers: await aiRequestHeaders(config.signal),
		body: JSON.stringify({
			action: "copy",
			trialClipIds: config.trialClipIds,
			query: input.goal,
			projectId: config.projectId,
			productId: config.productId,
			skuId: config.skuId,
			copy: input,
		}),
	});
	const result = await response.json();
	if (!response.ok) throw new Error(result.error || "文案未能生成。");
	return result;
}
export async function amendStoryboard(
	input: AmendInput & ProjectScope,
): Promise<{ shots: AdShot[]; method: string }> {
	if (input.shots.every((shot) => shot.conditionsProtocol === "v3.1")) {
		const revised = amendLocal(input);
		const before = new Map(input.shots.map((shot) => [shot.id, shot]));
		const changed = revised.shots.filter((shot) => JSON.stringify(shot) !== JSON.stringify(before.get(shot.id)));
		if (!changed.length) return revised;
		const normalized = revised.shots.map((shot) => {
			const previous = before.get(shot.id)!;
			if (!changed.includes(shot)) return shot;
			const copy = shot.subtitle !== previous.subtitle ? shot.subtitle : shot.voiceover;
			const copyChanged = copy !== previous.voiceover;
			const explicit = [...(previous.explicitVisualRequirements ?? [])];
			if (!copyChanged && shot.visual !== previous.visual) explicit.push(shot.visual);
			return { ...shot, subtitle: copy, voiceover: copy, duration: copyChanged ? lineDuration(copy) : shot.duration,
				tags: copyChanged ? previous.tags : shot.tags, explicitVisualRequirements: [...new Set(explicit)], stale: true };
		});
		const adopted: AdoptedCopy = { source: "user", retain: [], text: normalized.map((s) => s.voiceover).join("\n"),
			visualNeeds: input.adoptedCopy?.visualNeeds };
		const result = await lineDraft({ input: { ...input, adoptedCopy: adopted, previousShots: normalized },
			adopted, lines: normalized.map((s) => s.voiceover) });
		const byId = new Map(result.shots.map((shot) => [shot.id, shot]));
		return { method: "按已锁定字幕重核分镜条件", shots: normalized.map((shot) => {
			const previous = before.get(shot.id)!;
			if (!changed.some((row) => row.id === shot.id)) return previous;
			const updated = byId.get(shot.id)!;
			return { ...updated, duration: shot.duration, tags: previous.subtitle !== shot.subtitle ? previous.tags : updated.tags };
		}) };
	}
	return input.engine === "codex"
		? requestAgent({ action: "amend", input })
		: amendLocal(input);
}

export type {
	ChatPlan,
	PlanChatInput,
} from "../../../../../rust/ad-script/chat";
import {
	guardChatPlan,
	planLocalChat,
	type ChatPlan,
	type PlanChatInput,
} from "../../../../../rust/ad-script/chat";
export async function planChat(input: PlanChatInput): Promise<ChatPlan> {
	input.signal?.throwIfAborted();
	if (input.engine !== "codex")
		return guardChatPlan(input.message, planLocalChat(input));
	const { planWithTools } = await import("../ad-runtime/planner");
	return guardChatPlan(input.message, await planWithTools(input));
}

export {
	mayContainProjectRequests,
	parseProjectRequests,
	type ProjectChoice,
} from "../../../../../rust/ad-script/project-requests";
