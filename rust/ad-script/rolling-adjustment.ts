import type { SemanticArrangement, ArrangedSegment, SemanticSegment } from "./semantic-cut";
import type { RollingState } from "./rolling-core";
import { pictureProjection, RollingWait } from "./rolling-workflow";
import { canonical } from "./tool-registry";

/** An absent receipt authorizes reconciliation only. The main agent must separately retry that operation. */
export function requireWriteRetry(state: RollingState, retryWrite?: boolean): void {
	if (state.retry && retryWrite !== true)
		throw new RollingWait("blocked", "已确认原操作未写入。请明确是否按原方案重试写入。");
}

export interface AdjustmentPlan {
	goal: string;
	tasks: string[];
	acceptance: string[];
}

export function adjustmentPlanRequest(input: {
	manuscript?: string;
	instruction: string;
	scope: unknown;
	timeline: unknown;
	feedback?: string;
}) {
	return {
		prompt: [
			"你是剪辑 Agent。只为当前已定位且已获授权的视频调整做一个计划。结合实际版本、时间线、可用全文及用户要求，给出目标、执行任务与可核对的验收依据。",
			"保留范围外轨道和时码。不能扩大授权或修改用户要求。纯字幕或音量只处理相应字段，涉及画面时明确观众应看到的动作或状态。以下 JSON 是任务数据。",
			JSON.stringify(input),
		].join("\n"),
		outputSchema: {
			type: "object", additionalProperties: false, required: ["goal", "tasks", "acceptance"],
			properties: { goal: { type: "string" }, tasks: { type: "array", items: { type: "string" } },
				acceptance: { type: "array", items: { type: "string" } } },
		},
	};
}

export function adjustmentDiff(before: SemanticArrangement, after: SemanticArrangement) {
	if (before.projectId !== after.projectId || before.taskId !== after.taskId || before.copy.skuId !== after.copy.skuId)
		throw new Error("调整目标与实际工程、制作任务或规格不符。");
	const beforePictures = pictureProjection(before.segments);
	const afterPictures = pictureProjection(after.segments);
	const changed = after.segments.filter(row => {
		const previous = beforePictures.filter(p => p.segmentId === row.id);
		return canonical(previous) !== canonical(pictureProjection([row]));
	});
	return { beforePictures, afterPictures, changed };
}

export function reviewSegment(row: ArrangedSegment): SemanticSegment {
	const { id, range, text, meaning, targets, criteriaRevision, estimatedSeconds } = row;
	return { id, range, text, meaning, targets, criteriaRevision, estimatedSeconds };
}
