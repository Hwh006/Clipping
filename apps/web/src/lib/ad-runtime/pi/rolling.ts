import type { Module } from "node:module";
import { resolve } from "node:path";
import { Type, type ImageContent, type TSchema } from "@earendil-works/pi-ai";
import { Check } from "typebox/value";
import { mediaRoute } from "../../../../../../rust/ad-script/codex-model.mjs";
import {
	reflectSkill, selectionSkill, type RollingRequest, type RollingReply, type RollingSession,
} from "../../../../../../rust/ad-script/rolling-agent";
import {
	RollingEvidence, type RollingMedia,
} from "../../../../../../rust/ad-script/rolling-evidence";
import { localAiSettings } from "../ai-settings-server";
import { modelTraceForRequest } from "../model-log-server";
import { rollingSkillPrompt } from "../skills-server";
import { resolvePiModel, type PiModelResolution } from "./model-provider";
import { runOpenCutPi, type PiBusinessTool, type PiReceipt, type PiToolCall } from "./session";

type ReadyModel = Extract<PiModelResolution, { status: "ready" }>;
type LocalLibrary = { openRollingMedia(scope: object, projectId: string): Promise<RollingMedia> };
const text = (maxLength = 1500) => Type.String({ minLength: 1, maxLength });
const id = text(256);
const evidenceIds = Type.Array(Type.Integer({ minimum: 0 }));
const source = { assetId: id, publishedRunId: id };
const notes = {
	observation: Type.Optional(text()), gap: Type.Optional(text()), nextCheck: Type.Optional(text()),
};
const strict = { additionalProperties: false };
const read = {
	name: "get_frames", label: "读取同源实帧", description: "按原片 ID 和发布版本读取 1–8 个原片时码（秒，可含前后文）。",
	parameters: Type.Object({ ...source, times: Type.Array(Type.Number(), { minItems: 1, maxItems: 8 }), ...notes }, strict),
};
const search = {
	name: "clip_search", label: "检索当前范围", description: "按目标、词项或标签检索，空词项和空标签返回当前可用素材。",
	parameters: Type.Object({
		targetId: id, terms: Type.Array(text(100)), tags: Type.Optional(Type.Array(text(100))), ...notes,
	}, strict),
};
const submit = {
	name: "submit_proposal", label: "提交当前剪辑方案", description: "提交实际区间、位置、依据和全部目标关联，交主 Agent 独立检查。",
	parameters: Type.Object({
		pictures: Type.Array(Type.Object({
			...source, targetIds: Type.Array(id, { minItems: 1 }), sourceIn: Type.Number(), sourceOut: Type.Number(),
			startOffsetSec: Type.Optional(Type.Number({ minimum: 0 })), description: text(), reason: text(), evidenceIds,
		}, strict), { minItems: 1 }),
		coverage: Type.Array(Type.Object({
			targetId: id, status: Type.Union([Type.Literal("covered"), Type.Literal("partial"), Type.Literal("omitted")]),
			detail: text(),
		}, strict)), detail: text(), ...notes,
	}, strict),
};
const progress = {
	name: "report_progress", label: "报告缺口或阻断", description: "说明未查完、查完确认缺片（填已查范围）、无法继续的操作及恢复条件。",
	parameters: Type.Object({
		status: Type.Union([Type.Literal("pending"), Type.Literal("missing"), Type.Literal("blocked")]),
		targetId: id, detail: text(), searchedScope: Type.Optional(text()), evidenceIds: Type.Optional(evidenceIds), ...notes,
	}, strict),
};
const revise = {
	name: "revise_plan", label: "修订当前计划", description: "保留已查事实和额度，说明修订当前段的原因及需要调整的内容。",
	parameters: Type.Object({ detail: text(), ...notes }, strict),
};
const reflect = {
	name: "reflect_current", label: "记录当前画面质检", description: "记录独立质检结论。退回填具体 pictureId、问题和 nextCheck。证据不足时可继续自行补看。",
	parameters: Type.Object({
		status: Type.Union([Type.Literal("passed"), Type.Literal("failed"), Type.Literal("needs_evidence"), Type.Literal("blocked")]),
		pictureId: Type.Optional(id), detail: text(), evidenceIds, ...notes,
	}, strict),
};
const editorTools = [search, read, submit, progress, revise];
const mainTools = [read, reflect];

function parameters<T extends TSchema>({ tool, args }: { tool: { name: string; parameters: T }; args: unknown }) {
	// The archive validates and consumes its own references. Keep the original call intact for the receipt.
	const value = args && typeof args === "object" && !Array.isArray(args)
		? Object.fromEntries(Object.entries(args).filter(([key]) => key !== "retainRefs" && key !== "releaseRefs"))
		: args;
	if (!Check(tool.parameters, value)) throw new Error(tool.name + " 的参数不符合工具声明。");
	return value;
}

const image = (bytes: Uint8Array): ImageContent => ({ type: "image", mimeType: "image/jpeg", data: Buffer.from(bytes).toString("base64") });
const message = (error: unknown) => error instanceof Error ? error.message : "操作未完成。";
const toolMs = 5 * 60 * 1000;
const terminalStage = "handoff";

/** Adapter for both native Pi calls and the Codex structured-tool transport. */
export async function driveRollingAgent({
	command, media, ready, signal, checkpoint,
}: {
	command: RollingRequest; media: RollingMedia; ready: ReadyModel; signal: AbortSignal;
	checkpoint: (state: RollingSession) => void;
}): Promise<RollingReply> {
	const { role, input } = command;
	const driver = new RollingEvidence(command, media, checkpoint);
	const { state } = driver;
	const stage = role === "main" ? "reflect_current" : "execute_current";
	let result: RollingReply | undefined;
	const stop = new AbortController();
	const live = AbortSignal.any([signal, stop.signal]);
	const runTimed = async <T>({ name, parent, run }: {
		name: string; parent: AbortSignal; run: (active: AbortSignal) => Promise<T>;
	}) => {
		const active = AbortSignal.any([parent, live]);
		active.throwIfAborted();
		const timer = setTimeout(() => {
			if (active.aborted) return;
			result = driver.stop("timeout", name + " 已执行 5 分钟，已暂停本任务，等待用户答复。");
			stop.abort(new Error(result.detail));
		}, toolMs);
		try {
			const value = await run(active);
			active.throwIfAborted();
			return value;
		} finally {
			clearTimeout(timer);
		}
	};
	const dispatch = async ({ name, callId, args, signal: active }: PiToolCall): Promise<PiReceipt> => {
		let value: unknown;
		let images: ImageContent[] | undefined;
		let decision: RollingReply | undefined;
		switch (name) {
			case "get_frames": {
				const frames = await driver.read(parameters({ tool: read, args }), active);
				if (frames.detail) {
					active.throwIfAborted();
					const usable = frames.images.length > 0;
					driver.record({ name, callId, status: usable ? "completed" : "error", data: args, detail: frames.detail });
					return usable
						? { status: "completed", value: frames.value, images: frames.images.map(image) }
						: { status: "retryable", value: { ...frames.value, error: frames.detail, request: args } };
				}
				value = frames.value;
				images = frames.images.map(image);
				break;
			}
			case "clip_search":
				value = await driver.search(parameters({ tool: search, args }), active);
				break;
			case "submit_proposal": {
				const proposal = parameters({ tool: submit, args });
				decision = {
					status: "proposed", state, selection: await driver.submit(proposal, active), detail: proposal.detail,
				};
				break;
			}
			case "revise_plan":
				decision = { status: "revise_plan", detail: parameters({ tool: revise, args }).detail, state };
				break;
			case "report_progress":
				decision = driver.progress(parameters({ tool: progress, args }));
				break;
			case "reflect_current":
				decision = driver.verdict(parameters({ tool: reflect, args }));
				break;
			default: throw new Error("本阶段未声明此工具：" + name);
		}
		active.throwIfAborted();
		if (decision) {
			driver.record({ name, callId, status: "decision", data: args, detail: decision.detail });
			value = { status: decision.status, detail: decision.detail };
			if (decision.status !== "needs_evidence") result = decision;
		} else {
			driver.record({ name, callId, status: "completed", data: args });
		}
		return { status: "completed", value, images, ...(result && { nextStage: terminalStage }) };
	};
	const tools: PiBusinessTool[] = (role === "main" ? mainTools : editorTools).map(tool => ({
		...tool, stages: [stage],
		async execute(call) {
			try {
				return await runTimed({ name: call.name, parent: call.signal, run: active => dispatch({ ...call, signal: active }) });
			} catch (error) {
				live.throwIfAborted();
				const detail = message(error);
				driver.record({ name: call.name, callId: call.callId, status: "error", detail, data: call.args });
				return { status: "retryable", value: { error: detail, request: call.args } };
			}
		},
	}));
	try {
		if (!ready.model.input.includes("image")) return driver.stop("blocked", "当前模型无法接收实帧，请切换支持图像的模型。");
		const index = await runTimed({ name: "读取素材版本", parent: signal, run: active => media.index(active) });
		const restored = await runTimed({ name: "核对提案实帧", parent: signal, run: active => driver.restore(index, active) });
		const { projectId, taskId, runId, attempt, planId, revision, mediaTaskId, skuId, allowedAssetIds, excludedAssetIds } = input;
		const authorization = JSON.stringify([mediaTaskId ?? taskId, skuId, index.publishRevision,
			allowedAssetIds?.toSorted(), excludedAssetIds?.toSorted()]);
		const run = await runOpenCutPi({
			model: ready.model, modelRuntime: ready.modelRuntime, signal: live,
			systemPrompt: role === "main" ? reflectSkill : selectionSkill(input, rollingSkillPrompt),
			message: JSON.stringify(driver.message(restored.frames, index.productFacts)), images: restored.images.map(image),
			tools, initialStage: stage, terminalStage,
			limits: { modelRounds: 50, toolCalls: Number.MAX_SAFE_INTEGER, maxCost: Number.MAX_SAFE_INTEGER,
				concurrency: 1, activeMs: 30 * 60 * 1000, autoRetries: 0 },
			workContext: {
				projectId, taskId, runId, generation: attempt, role, planId, revision, authorization, sharedRefs: state.documents,
				validateFrame: media.validateFrame, validateSource: media.validateSource,
				onImages(ids, frames) {
					for (const frame of frames) {
						const original = state.frames.find(f => f.frameRef === frame.frameRef && f.frameAtSec === frame.frameAtSec &&
							f.assetId === frame.assetId && f.publishedRunId === frame.publishedRunId && ids.includes(f.id));
						if (original && media.validateFrame(original)) driver.seen.add(original.id);
					}
				},
				onModelDispatch() {
					live.throwIfAborted();
					try { driver.charge("model"); }
					catch (error) {
						result = driver.stop("exhausted", message(error));
						stop.abort(error);
						throw error;
					}
				},
				onToolDispatch(name, args) {
					live.throwIfAborted();
					driver.charge(name, name === "get_frames" ? parameters({ tool: read, args }).times.length : undefined);
				},
				remainingBudget: () => driver.budget(),
				onWarning: detail => driver.record({ name: "storage", status: "error", detail }),
				onDocument(docId) {
					if (!state.documents.includes(docId)) state.documents.push(docId);
					checkpoint(state);
				},
			},
		});
		signal.throwIfAborted();
		driver.record({ name: "model_usage", status: "completed", data: run.used });
		if (result) return result;
		if (driver.exhausted.length || run.reason === "model-budget") return driver.stop("exhausted", driver.exhaustion());
		return driver.stop(run.reason === "timeout" ? "timeout" : "blocked", run.error ?? "本轮未收到有效交接：" + run.reason);
	} catch (error) {
		signal.throwIfAborted();
		return result ?? driver.stop("blocked", message(error));
	}
}

export async function runRollingAgent({ request, command, signal, checkpoint }: {
	request: Request; command: RollingRequest; signal: AbortSignal; checkpoint: (state: RollingSession) => void;
}) {
	const { projectId, taskId, runId, segment, mediaTaskId, skuId, allowedAssetIds, excludedAssetIds } = command.input;
	const route = await localAiSettings().aiRouteForRequest(request);
	const main = command.role === "main";
	const ready = await resolvePiModel(main ? route : mediaRoute(route), {
		requireActiveTool: true,
		trace: modelTraceForRequest(request, { projectId, taskId, runId, segmentId: segment.id,
			node: main ? "主 Agent 画面质检" : "剪辑 Agent 当前段执行" }),
	});
	if (ready.status !== "ready") throw new Error(ready.reason);
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	const library: LocalLibrary = nodeModule.createRequire(resolve(process.cwd(), "package.json"))(
		"../../script/ad-library/local-library.mjs",
	);
	const media = await library.openRollingMedia({ taskId: mediaTaskId ?? taskId, skuId, allowedAssetIds, excludedAssetIds }, projectId);
	return driveRollingAgent({ command, media, ready, signal, checkpoint });
}
