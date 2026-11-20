// Framework-independent storyboard rules are shared with local tooling.
export * from "../../../../../rust/ad-script/types";
export {
	requestsCurrentCut,
	requireReadyFootage,
} from "../../../../../rust/ad-script/generation";
export {
	resolveScope,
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
import { draftLocal, amendLocal } from "../../../../../rust/ad-script/draft";
import type {
	AdShot,
	AmendInput,
	DraftInput,
	DraftResult,
} from "../../../../../rust/ad-script/types";

type ProjectScope = { projectId?: string };

async function requestAgent<T>(
	action: "draft" | "amend",
	input: (DraftInput | AmendInput) & ProjectScope,
): Promise<T> {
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
	return input.engine === "codex"
		? requestAgent("draft", input)
		: draftLocal(input);
}
export async function amendStoryboard(
	input: AmendInput & ProjectScope,
): Promise<{ shots: AdShot[]; method: string }> {
	return input.engine === "codex"
		? requestAgent("amend", input)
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
	const res = await fetch("/api/ad-script", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		signal: input.signal,
		body: JSON.stringify({
			action: "chat",
			message: input.message,
			history: input.history.slice(-16),
			context: input.context,
			images: input.images,
		}),
	});
	const result = await res.json();
	if (!res.ok) throw new Error(result.error || "聊天 Agent 调用失败。");
	return guardChatPlan(input.message, result);
}

export {
	mayContainProjectRequests,
	parseProjectRequests,
	type ProjectChoice,
} from "../../../../../rust/ad-script/project-requests";
