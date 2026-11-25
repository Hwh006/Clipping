import {
	runTurns,
	readDecisionFrames,
	type Limits,
	type ModelCall,
} from "../../../../../rust/ad-script/turn-loop";
import {
	dialoguePhase,
	plannerToolAllowed,
} from "../../../../../rust/ad-script/planner-tools";
import {
	fixedChatPlan,
	type PlanChatInput,
} from "../../../../../rust/ad-script/chat";
import {
	toolRegistry,
	type BusinessResult,
} from "../../../../../rust/ad-script/tool-registry";
import type { AdCatalog } from "../../../../../rust/ad-script/types";
import { storageService } from "@/services/storage/service";
import { loadTasks } from "@/components/editor/ad-workbench/task-store";
import { api } from "@/components/editor/ad-library/client";
import { statusText, type Asset } from "@/components/editor/ad-library/types";
import { appendRunEvent } from "./events";
import { runEditorTool, type ToolOutcome } from "./host";
import { aiRequestHeaders } from "./ai-settings-client";

function materialStatus(asset: Asset) {
	const {
		assetId,
		filename,
		boundSkuId,
		bindingRevision,
		latestRunId,
		publishedRunId,
		status,
		error,
		outputKind,
	} = asset;
	return {
		assetId,
		filename,
		boundSkuId,
		bindingRevision,
		latestRunId,
		publishedRunId,
		status,
		statusText: statusText(asset),
		error,
		outputKind,
	};
}

async function readPlannerTool({
	projectId,
	call,
	signal,
}: {
	projectId: string;
	call: ModelCall;
	signal: AbortSignal;
}): Promise<ToolOutcome<unknown>> {
	const result = ({
		value,
		code = "success",
	}: {
		value: unknown;
		code?: BusinessResult;
	}) => ({
		result: code,
		value,
	});
	const doc = await storageService.loadProject({ id: projectId });
	if (!doc) return result({ value: "项目不可访问。", code: "error" });
	if (call.name === "project_get_context")
		return result({
			value: {
				projectId,
				name: doc.project.metadata.name,
				sceneId: doc.project.currentSceneId,
				scenes: doc.project.scenes.map((s) => ({
					id: s.id,
					name: s.name,
					revision: s.updatedAt,
				})),
				storyboards: (await loadTasks(projectId)).map((t) => ({
					id: t.id,
					revision: t.revision,
					skuId: t.skuId,
					sceneId: t.sceneId,
					versions: t.versions?.map(({ number, sceneId, revision }) => ({
						number,
						sceneId,
						revision,
					})),
				})),
			},
		});
	if (call.name === "storyboard_get") {
		const t = (await loadTasks(projectId)).find(
			(t) => t.id === call.input.storyboardId,
		);
		return t
			? result({
					value: {
						id: t.id,
						revision: t.revision,
						shots: t.shots.map((s) => ({
							id: s.id,
							visual: s.visual,
							subtitle: s.subtitle,
							gap: s.gap,
							candidates: s.candidateIds.length,
						})),
					},
				})
			: result({ value: "分镜不属于此项目。", code: "error" });
	}
	if (call.name === "timeline_get") {
		const scene = doc.project.scenes.find((s) => s.id === call.input.sceneId);
		return scene
			? result({
					value: {
						id: scene.id,
						name: scene.name,
						updatedAt: scene.updatedAt,
						tracks: scene.tracks,
					},
				})
			: result({ value: "场景不属于此项目。", code: "error" });
	}
	if (call.name === "asset_list") {
		const { assets } = await api.command<{ assets: Asset[] }>({
			projectId,
			name: call.name,
			signal,
		});
		return result({
			value: assets.map(materialStatus),
			code: assets.length ? "success" : "empty",
		});
	}
	if (call.name === "asset_get") {
		const asset = await api.command<Asset>({
			projectId,
			name: call.name,
			input: { assetId: call.input.assetId },
			signal,
		});
		return result({ value: materialStatus(asset) });
	}
	const response = await fetch(
		"/api/ad-library/catalog?projectId=" + encodeURIComponent(projectId),
		{ cache: "no-store", signal },
	);
	if (!response.ok) throw new Error("素材库不可用。");
	const catalog: AdCatalog = await response.json();
	const products = catalog.products.filter(
		(p) => !p.status || p.status === "active",
	);
	if (call.name === "product_list")
		return result({
			value: products,
			code: products.length ? "success" : "empty",
		});
	const product = products.find((p) => p.id === call.input.productId);
	return product
		? result({ value: product })
		: result({ value: null, code: "empty" });
}
export async function planWithTools(input: PlanChatInput) {
	const projectId = input.context.projectId;
	const runId = input.context.runId;
	if (typeof projectId !== "string" || typeof runId !== "string")
		throw new Error("缺少项目或对话运行身份。");
	const phase = dialoguePhase(input.message);
	const traceId = input.traceId ?? runId;
	const endpoint = "/api/ad-runtime/turn";
	const config = await fetch(endpoint, {
		signal: input.signal,
		cache: "no-store",
	});
	if (!config.ok) throw new Error("未能读取模型运行配置。");
	const { limits }: { limits: Limits } = await config.json();
	const modelHeaders = await aiRequestHeaders(input.signal);
	const outcome = await runTurns({
		limits,
		signal: input.signal,
		model: async (evidence, signal) => {
			const res = await fetch(endpoint, {
				method: "POST",
				headers: {
					...modelHeaders,
					accept: "application/x-ndjson",
				},
				signal,
				body: JSON.stringify({
					message: input.message,
					history: input.history.slice(-16),
					context: input.context,
					images: input.images,
					evidence,
				}),
			});
			if (!res.ok)
				throw new Error((await res.json()).error || "模型调用失败。");
			return readDecisionFrames(res);
		},
		tool: async (call, signal) => {
			if (!plannerToolAllowed(phase, call.name))
				return {
					callId: call.callId,
					name: call.name,
					status: "failed",
					businessResult: "error",
					value: "此运行阶段未开放该工具。",
				};
			const receipt = await runEditorTool({
				projectId,
				runId,
				name: call.name,
				entry: "chat",
				callId: call.callId,
				input: call.input,
				execute: () => readPlannerTool({ projectId, call, signal }),
			});
			return {
				callId: call.callId,
				name: call.name,
				status: receipt.status,
				businessResult: receipt.businessResult,
				value: receipt.value ?? receipt.message ?? null,
			};
		},
		event: (event) =>
			appendRunEvent({
				projectId,
				runId: traceId,
				event: event.name
					? {
							...event,
							summary: toolRegistry[event.name].purpose + " · " + event.summary,
						}
					: event,
			}),
	});
	if (outcome.plan)
		return outcome.state === "waiting_input"
			? { ...outcome.plan, waitingField: outcome.missing }
			: outcome.plan;
	if (outcome.state === "cancelled")
		throw new DOMException(outcome.summary, "AbortError");
	const fallback = fixedChatPlan(input.message);
	return (
		fallback ?? {
			action: "answer" as const,
			text:
				outcome.state === "budget"
					? outcome.summary
					: "未能识别本次操作，请说明要起草、修改还是查素材。",
		}
	);
}
