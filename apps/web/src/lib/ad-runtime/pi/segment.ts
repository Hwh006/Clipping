import type { Module } from "node:module";
import { resolve } from "node:path";
import { Type, type ImageContent } from "@earendil-works/pi-ai";
import { mediaRoute } from "../../../../../../rust/ad-script/codex-model.mjs";
import type { SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { localAiSettings } from "../ai-settings-server";
import { resolvePiModel, type PiModelResolution } from "./model-provider";
import { runOpenCutPi, type PiBusinessTool, type PiRunEvent } from "./session";
import { readPiResources, type PiResources } from "./resources";
import { readPiSegmentSkill, readProjectAssetSearchSkill } from "./segment-skill";
import { modelTraceForRequest } from "../model-log-server";

type ReadyModel = Extract<PiModelResolution, { status: "ready" }>;
type HostRequest = {
	instructions: string;
	context: Record<string, unknown> & {
		images: Array<{ id: number }>;
		feedback: string;
		toolError?: { code: string; detail: string };
		placementReview?: unknown;
	};
	frames: Array<{ bytes: Uint8Array; mimeType: string }>;
};
type HostDecision = Record<string, unknown> & { action: "clip_search" | "get_frames" | "resolve" };
type HostResult = {
	selection: SegmentSelection;
	trace: unknown[];
	skillVersion: string;
	invalidated?: boolean;
};

type DriveSelection = (
	decide: (request: HostRequest) => Promise<HostDecision>,
	signal: AbortSignal,
) => Promise<HostResult>;

type EngineStep = {
	kind: "step";
	request: HostRequest;
	resume: (decision: HostDecision) => void;
	reject: (error: unknown) => void;
};
type EngineEvent = EngineStep | { kind: "result"; result: HostResult } | { kind: "failure"; error: unknown };

const text = (maxLength: number) => Type.String({ maxLength });
const decisionNotes = {
	observation: Type.Optional(text(500)),
	gap: Type.Optional(text(500)),
	nextCheck: Type.Optional(text(500)),
};
const candidate = Type.Object({
	assetId: text(256), sourceIn: Type.Number(), sourceOut: Type.Number(), reason: text(500),
}, { additionalProperties: false });
const picture = Type.Object({
	assetId: text(256), sourceIn: Type.Number(), sourceOut: Type.Number(),
	description: text(1600), reason: text(1600), evidenceIds: Type.Array(Type.Integer(), { minItems: 2, maxItems: 32 }),
	startOffsetSec: Type.Optional(Type.Union([Type.Null(), Type.Number()])),
}, { additionalProperties: false });
const toolSpecs = [
	{
		name: "clip_search",
		label: "查找来源片段",
		description: "先按当前目标查询候选；证据不足时按新的可见线索继续查。项目、任务、商品和索引范围由工作台绑定。",
		stages: ["evidence", "search", "search_read", "search_resolve", "search_read_resolve", "n3_reword"],
		parameters: Type.Object({ terms: Type.Array(text(100), { maxItems: 12 }), ...decisionNotes }, { additionalProperties: false }),
	},
	{
		name: "get_frames",
		label: "读取候选实帧",
		description: "在本轮选中的命中片段内直接读取 1–4 个源时码的实际帧。完整动作缺起效或结果时，沿同一原片的相邻片段按方向补帧。",
		stages: ["evidence", "search_read", "search_read_resolve"],
		parameters: Type.Object({
			assetId: text(256), times: Type.Array(Type.Number()),
			rangeId: Type.Optional(text(256)),
			selectionReason: Type.Optional(text(500)),
			direction: Type.Optional(Type.Union([Type.Literal("before"), Type.Literal("after")])),
			reason: Type.Optional(text(500)),
			supplement: Type.Optional(Type.Boolean()), ...decisionNotes,
		}, { additionalProperties: false }),
	},
	{
		name: "resolve",
		label: "提交实际证据结论",
		description: "提交当前目标的采用区间、画面变化和实帧编号，或说明缺项、查证阻断。canOmitSupport 为 true 时可记录辅助画面的省略理由。",
		stages: ["evidence", "search_resolve", "search_read_resolve", "resolve_only", "placement_review"],
		parameters: Type.Object({
			outcome: Type.Union([Type.Literal("covered"), Type.Literal("partial"), Type.Literal("missing"), Type.Literal("blocked"), Type.Literal("omitted")]),
			detail: text(1600), pictures: Type.Array(picture, { maxItems: 8 }),
			candidateDecisions: Type.Optional(Type.Array(candidate, { maxItems: 24 })),
			...decisionNotes,
		}, { additionalProperties: false }),
	},
] as const;

const stageFor = ({ context }: HostRequest) => {
	if (context.n3Review) return "n3_reword";
	if (context.placementReview) return "placement_review";
	if (!Array.isArray(context.allowedActions)) return "evidence";
	if (!context.allowedActions.includes("clip_search")) return "resolve_only";
	return "search" + (context.allowedActions.includes("get_frames") ? "_read" : "") +
		(context.allowedActions.includes("resolve") ? "_resolve" : "");
};
const problem = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Keep the existing selection engine in charge of source identity, authorization, and checkpoints. */
export async function drivePiSegment({ run, ready, signal, resources, onModelStage }: {
	run: DriveSelection; ready: ReadyModel; signal: AbortSignal; resources?: PiResources;
	onModelStage?: (stage: string) => void;
}) {
	const driver = new AbortController();
	const live = AbortSignal.any([signal, driver.signal]);
	live.throwIfAborted();
	let mailbox = Promise.withResolvers<EngineEvent>();
	const take = async () => {
		const event = await mailbox.promise;
		mailbox = Promise.withResolvers<EngineEvent>();
		return event;
	};
	let current: EngineStep | undefined;
	const events: PiRunEvent[] = [];
	const sentImages = new Set<number>();
	const newImages = ({ context, frames }: HostRequest): ImageContent[] => context.images.flatMap(({ id }, index) => {
		if (sentImages.has(id)) return [];
		const frame = frames[index];
		if (!frame?.bytes.length) return [];
		sentImages.add(id);
		return [{ type: "image", mimeType: frame.mimeType, data: Buffer.from(frame.bytes).toString("base64") }];
	});
	const stop = () => current?.reject(live.reason);
	live.addEventListener("abort", stop, { once: true });
	const engine = run((request) => {
		live.throwIfAborted();
		return new Promise((resume, reject) => {
			current = { kind: "step", request, resume, reject };
			mailbox.resolve(current);
		});
	}, live);
	void engine.then(
		(result) => mailbox.resolve({ kind: "result", result }),
		(error: unknown) => mailbox.resolve({ kind: "failure", error }),
	);
	try {
		const first = await take();
		if (first.kind === "failure") throw first.error;
		if (first.kind === "result") return { ...first.result, pi: { reason: "checkpoint-or-empty", events } };
		const initialInstructions = first.request.instructions;
		let actionTaken = false;
		let finished = false;
		const tools: PiBusinessTool[] = toolSpecs.map((tool) => ({
			...tool,
			async execute({ args, signal: toolSignal, stage }) {
				toolSignal.throwIfAborted();
				if (!current || actionTaken || finished) throw new Error("请在上一条宿主回执后再发起下一次查证。");
				actionTaken = true;
				const interrupt = () => driver.abort(toolSignal.reason);
				toolSignal.addEventListener("abort", interrupt, { once: true });
				try {
					const previous = current;
					current = undefined;
					previous.resume({ ...args as Record<string, unknown>, action: tool.name });
					const event = await take();
					if (event.kind === "failure") throw event.error;
					if (event.kind === "result") {
						finished = true;
						return { status: "completed", nextStage: "resolved", value: {
							coverage: event.result.selection.coverage,
							...(event.result.selection.placementIssue && { placementIssue: event.result.selection.placementIssue }),
							publishRevision: event.result.selection.publishRevision,
							invalidated: event.result.invalidated,
						} };
					}
					const nextStage = stageFor(event.request);
					const images = newImages(event.request);
					return {
						status: event.request.context.toolError ? "retryable" : "completed",
						...(Array.isArray(event.request.context.progress) && { progressKey: JSON.stringify(event.request.context.progress) }),
						...(stage !== nextStage && { nextStage }),
						value: {
							...event.request.context,
							...(Boolean(event.request.context.n3Review) && { instructions: "当前切换至 N3 storyboard 局部筛选条件复核。依据该 Skill 正文、当前段与目标、商品规格和初查回执，选择可见同义线索、部件、动作或可查证结果。用 clip_search 提交改变后的 terms。只替换当前目标检索词，原文、项目、SKU、发布、目标及标签保持绑定。" }),
							newImageIds: event.request.context.images.filter(({ id }) =>
								!previous.request.context.images.some((frame) => frame.id === id)).map(({ id }) => id),
							...(event.request.instructions !== initialInstructions && {
								instructions: event.request.instructions.slice(initialInstructions.length),
							}),
						},
						images,
					};
				} finally {
					toolSignal.removeEventListener("abort", interrupt);
				}
			},
		}));
		const result = await runOpenCutPi({
			model: ready.model, modelRuntime: ready.modelRuntime, signal: live, resources,
			systemPrompt: initialInstructions + "\n每次只调用一个声明的业务工具，对照回执结果再决定下一步。使用工具参数表达原规则中的 action，不要用正文输出 JSON。回执 newImageIds 按本次图像顺序对应实际实帧，先前图像留在上下文中。仅收到完成回执后结束。" +
				"\n带 userCriteriaRevision 的画面目标已经按用户补答更新。以该目标当前 description 判断画面是否合格；采用稿仍用于理解上下文和保留原字幕，不要根据原稿重新加回用户已取消的画面要求。仍用实际帧核对采用区间和播放时长。",
			message: JSON.stringify(first.request.context), images: newImages(first.request),
			tools, initialStage: stageFor(first.request), terminalStage: "resolved",
			limits: { modelRounds: 25, toolCalls: 24, concurrency: 1, maxCost: 25, activeMs: 5 * 60 * 1000 },
			onEvent(event) {
				if (event.type === "model_request") {
					actionTaken = false;
					onModelStage?.(event.stage);
				}
				events.push(event);
			},
		});
		if (!finished && current) {
			const code = result.reason.includes("budget") ? "SELECTION_BUDGET" : "PI_SELECTION_INTERRUPTED";
			current.reject(problem(code, result.error ?? `Pi 查片未收到最终宿主回执（${result.reason}）。`));
		}
		return { ...await engine, pi: { reason: result.reason, error: result.error, events, used: result.used } };
	} finally {
		live.removeEventListener("abort", stop);
		driver.abort();
		current?.reject(driver.signal.reason);
	}
}

type LocalLibrary = {
	selectSegmentWithOrchestration(options: {
		request: Request;
		body: Record<string, unknown>;
		projectId: string;
		signal: AbortSignal;
		orchestration: {
			skill: ReturnType<typeof readPiSegmentSkill | typeof readProjectAssetSearchSkill>;
			storyboardVersion?: string;
			decisionIdentity: string[];
			drive: (run: DriveSelection) => ReturnType<typeof drivePiSegment>;
		};
	}): Promise<Awaited<ReturnType<typeof drivePiSegment>> & { mediaModel: unknown }>;
};

export function readPiSegmentRules(body: Record<string, unknown>, expectedSkillFingerprint?: string) {
	// The marker belongs to project queries only. A pinned legacy selection
	// keeps its original rule package and checkpoint identity.
	if (body.selectionPurpose === "project_search_assets" && body.selectionMode === "adjust") {
		const skill = readProjectAssetSearchSkill();
		if (!expectedSkillFingerprint || expectedSkillFingerprint === skill.fingerprint)
			return { skill, resources: undefined };
	}
	const skill = readPiSegmentSkill(expectedSkillFingerprint);
	return { skill, resources: readPiResources("segment", skill) };
}

export async function selectPiSegment({ request, body, projectId, signal = request.signal, expectedSkillFingerprint }: {
	request: Request;
	body: Record<string, unknown>;
	projectId: string;
	signal?: AbortSignal;
	expectedSkillFingerprint?: string;
}) {
	const route = await localAiSettings().aiRouteForRequest(request);
	const target = body.segment as { id?: string } | undefined;
	const logScope = {
		projectId, taskId: typeof body.productionTaskId === "string" ? body.productionTaskId : typeof body.taskId === "string" ? body.taskId : undefined,
		segmentId: target?.id,
	};
	const { skill, resources } = readPiSegmentRules(body, expectedSkillFingerprint);
	const selectionTrace = modelTraceForRequest(request, { ...logScope, node: resources ? "N4 查片与读帧" : "工程素材查证" });
	const rewordTrace = resources && modelTraceForRequest(request, { ...logScope, node: "N3 局部检索条件" });
	let modelStage: string;
	const ready = await resolvePiModel(mediaRoute(route), {
		requireActiveTool: true,
		trace: selectionTrace && ((event) => (modelStage === "n3_reword" ? rewordTrace : selectionTrace)?.(event)),
	});
	if (ready.status !== "ready")
		throw Object.assign(problem("PI_MODEL_UNAVAILABLE", ready.reason), { status: 409 });
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	const library: LocalLibrary = nodeModule.createRequire(resolve(process.cwd(), "package.json"))(
		"../../script/ad-library/local-library.mjs",
	);
	const result = await library.selectSegmentWithOrchestration({
		request, body, projectId, signal,
		orchestration: {
			skill,
			storyboardVersion: resources?.skills.find((item) => item.name === "storyboard")?.version,
			decisionIdentity: ["pi", ready.model.provider, ready.model.id, skill.fingerprint, ...(resources?.skills ?? []).map(({ fingerprint }) => fingerprint)],
			drive: (run) => drivePiSegment({ run, ready, signal, resources, onModelStage: (stage) => { modelStage = stage; } }),
		},
	});
	return {
		...result,
		skillFingerprint: skill.fingerprint,
		...(expectedSkillFingerprint && expectedSkillFingerprint !== skill.fingerprint && { previousSkillFingerprint: expectedSkillFingerprint }),
		mediaModel: { id: ready.model.id, provider: ready.model.provider, revision: route.revision },
	};
}
