import { api, ApiError } from "@/components/editor/ad-library/client";
import type {
	FrameResult,
	QueryResult,
} from "@/components/editor/ad-library/types";
import { plannerToolError } from "../../../../../rust/ad-script/planner-tools";
import type { ModelCall } from "../../../../../rust/ad-script/turn-loop";

type SegmentFrameResult = Omit<FrameResult, "frames"> & {
	assetId: string;
	frames: Array<
		Omit<FrameResult["frames"][number], "frameAtSec"> & {
			frameAtSec: number | null;
		}
	>;
};

interface SegmentSearchScope {
	projectId: string;
	taskId: string;
	skuId: string;
	excludedAssetIds?: readonly string[];
}

/** Keep one dispatcher per segment run so the model can request frames only from observed candidates. */
export function createSegmentSearchTool(scope: SegmentSearchScope) {
	const { projectId, taskId, skuId } = scope;
	if (!projectId.trim() || !taskId.trim() || !skuId.trim())
		throw new Error("需要已核对的项目、制作任务和规格。");
	const excludedAssetIds = [...(scope.excludedAssetIds ?? [])];
	const authorizedInput = { protocol: "v3.2", taskId, skuId, excludedAssetIds };
	const candidates = new Map<string, string>();

	return async ({ call, signal }: { call: ModelCall; signal: AbortSignal }) => {
		const shared = { callId: call.callId, name: call.name };
		const failure = (value: { error: string; code?: string }) => ({
			...shared,
			status: "failed",
			businessResult: "error",
			value,
		});
		const invalid = plannerToolError({
			phase: "segment_search",
			name: call.name,
			projectId,
			input: { ...call.input, skuId },
		});
		if (invalid) return failure({ error: invalid });
		try {
			signal.throwIfAborted();
			if (call.name === "clip_search") {
				const { tags, terms } = call.input;
				const value = await api.command<QueryResult & { taskId: string }>({
					projectId,
					name: call.name,
					signal,
					input: { ...authorizedInput, tags, terms },
				});
				signal.throwIfAborted();
				if (
					value.projectId !== projectId ||
					value.taskId !== taskId ||
					value.targetSkuId !== skuId ||
					value.queryStatus !== "succeeded"
				)
					return failure({ error: "查片回执的范围或状态不一致。" });
				if (value.outcome === "unavailable")
					return {
						...shared,
						status: "failed",
						businessResult: "error",
						value,
					};
				const found = value.candidates ?? [];
				if (found.some(({ assetId }) => excludedAssetIds.includes(assetId)))
					return failure({ error: "查片回执包含已排除的原片。" });
				for (const candidate of found)
					candidates.set(candidate.assetId, candidate.publishedRunId);
				const businessResult =
					value.outcome === "incomplete" || value.unprocessedAssetIds?.length
						? "partial"
						: found.length
							? "success"
							: "empty";
				return {
					...shared,
					status: "completed",
					businessResult,
					value,
				};
			}
			const { assetId, publishedRunId, times } = call.input;
			if (candidates.get(String(assetId)) !== publishedRunId)
				return failure({
					error: "请从本次查片回执选择原片和发布索引。",
					code: "QUERY_CHANGED",
				});
			const value = await api.command<SegmentFrameResult>({
				projectId,
				name: call.name,
				signal,
				input: { ...authorizedInput, assetId, publishedRunId, times },
			});
			signal.throwIfAborted();
			if (value.assetId !== assetId || value.publishedRunId !== publishedRunId)
				return failure({
					error: "读帧期间素材索引已更新。",
					code: "QUERY_CHANGED",
				});
			const available = value.frames.filter(
				({ frameAtSec, frameRef }) => Number.isFinite(frameAtSec) && frameRef,
			).length;
			if (!available)
				return failure({
					error: "请求范围内没有可读取的帧。",
					code: "FRAMES_NOT_FOUND",
				});
			return {
				...shared,
				status: "completed",
				businessResult:
					available === value.frames.length ? "success" : "partial",
				value,
			};
		} catch (error) {
			signal.throwIfAborted();
			return failure({
				error: error instanceof Error ? error.message : "素材工具调用失败。",
				code: error instanceof ApiError ? error.body.code : undefined,
			});
		}
	};
}
