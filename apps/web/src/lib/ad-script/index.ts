// Framework-independent storyboard rules are shared with local tooling.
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
	copyLocal,
	planCopy,
	type CopyRequest,
	type AdoptedCopy,
} from "../../../../../rust/ad-script/copy";
export {
	copyFromMessage,
	asksCopyOptimization,
	retainedLines,
	declinedCopy,
} from "../../../../../rust/ad-script/copy";
export { goalDuration, requestedGoal } from "../../../../../rust/ad-script/draft";
import {
	draftLocal,
	amendLocal,
	goalDuration,
} from "../../../../../rust/ad-script/draft";
import type {
	AdShot,
	AmendInput,
	DraftInput,
	DraftResult,
} from "../../../../../rust/ad-script/types";

type ProjectScope = { projectId?: string };

async function requestAgent<T>({
	action,
	input,
}: {
	action: "draft" | "amend";
	input: (DraftInput | AmendInput) & ProjectScope;
}): Promise<T> {
	const product = input.catalog.products.find((p) => p.id === input.productId);
	if (!product?.skus.some((s) => s.id === input.skuId))
		throw new Error("请先选定本次商品和规格。");
	const res = await fetch("/api/ad-script", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		signal: input.signal,
		body: JSON.stringify({
			action,
			projectId: input.projectId,
			query: input.query,
			productId: input.productId,
			skuId: input.skuId,
			existingScript: input.existingScript,
			adoptedCopy: input.adoptedCopy,
			trialClipIds: input.trialClipIds,
			focus: input.focus,
			shots: "shots" in input ? input.shots : undefined,
		}),
	});
	const result = await res.json();
	if (!res.ok) throw new Error(result.error || "分镜 Agent 调用失败。");
	return result;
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
	const result =
		input.engine === "codex"
			? await requestAgent<DraftResult>({ action: "draft", input: scoped })
			: draftLocal(scoped);
	return input.adoptedCopy && !input.existingScript
		? {
				...result,
				...planCopy(result.shots, input.adoptedCopy, goalDuration(input.query)),
			}
		: result;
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
		headers: { "Content-Type": "application/json" },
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
