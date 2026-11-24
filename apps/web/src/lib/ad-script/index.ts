// Framework-independent storyboard rules are shared with local tooling.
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
	copyLines,
	copyLocal,
	detectLayout,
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

type ProjectScope = { projectId?: string };
class StoryboardModelError extends Error {}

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
const FILL_INSTRUCTION =
	"本次只补画面：每行口播已定，按口播顺序为每个镜头补写画面、主体、动作、景别、运镜、字幕与标签。不得增删镜头、改动镜头顺序或改写口播。";

/** 补画面对象：画面为空的骨架，以及口播改过的镜头（旧画面已不对应新行）。 */
function needsVisual(shot: AdShot) {
	return !shot.visual.trim() || shot.stale === true;
}
/** 骨架镜头的画面交给分镜 Agent 补；模型不可用或返回不合规时用口播兜底，不阻断流程。 */
async function fillLineShots({
	input,
	shots,
}: {
	input: DraftInput & ProjectScope;
	shots: AdShot[];
}) {
	const pending = shots.filter(needsVisual);
	if (!pending.length) return shots;
	try {
		const filled = await requestAgent<DraftResult>({
			action: "amend",
			input: {
				...input,
				query: input.query + "\n" + FILL_INSTRUCTION,
				shots: pending,
			},
		});
		const byId = new Map(filled.shots.map((shot) => [shot.id, shot]));
		return shots.map((shot) => {
			const row = byId.get(shot.id);
			if (!row?.visual.trim()) return shot;
			return {
				...shot,
				visual: row.visual,
				subject: row.subject || shot.subject,
				action: row.action || shot.action,
				shotSize: row.shotSize || shot.shotSize,
				camera: row.camera || shot.camera,
				subtitle: row.subtitle || shot.subtitle,
				keywords: row.keywords,
				tags: row.tags,
				tagRequirements: row.tagRequirements,
				requiredView: row.requiredView,
				gap: "",
			};
		});
	} catch (error) {
		input.signal?.throwIfAborted();
		if (error instanceof StoryboardModelError) throw error;
		console.warn("[ad] 分镜补画面失败，改按口播找片", error);
		return shots.map((shot) =>
			shot.visual.trim()
				? shot
				: { ...shot, visual: shot.voiceover, gap: "未补齐画面描述" },
		);
	}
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
	if (input.engine === "codex") shots = await fillLineShots({ input, shots });
	else
		shots = shots.map((shot) =>
			shot.visual.trim() ? shot : { ...shot, visual: shot.voiceover },
		);
	const planned = planCopy(
		shots,
		{ ...adopted, layout: "lines" },
		goalDuration(input.query),
	);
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
	const lines =
		adopted &&
		!scoped.existingScript &&
		(adopted.layout ?? detectLayout(adopted.text)) === "lines"
			? copyLines(adopted.text)
			: undefined;
	if (adopted && lines?.length)
		return lineDraft({ input: scoped, adopted, lines });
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
