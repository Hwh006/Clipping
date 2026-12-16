import {
	createAgentSession,
	createExtensionRuntime,
	SessionManager,
	SettingsManager,
	VERSION,
	type AgentSession,
	type CreateAgentSessionOptions,
	type ModelRuntime,
	type ResourceLoader,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiResources } from "./resources";
import { Type, createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools, normalizeContext, type AssistantMessage, type ImageContent, type Message } from "@earendil-works/pi-ai";
import type { WorkContext } from "../../../../../../rust/ad-script/working-context";

export type RequestMetrics = {
	stage: string;
	sessionId: string;
	provider: string;
	toolChars: number;
	redeclaredToolChars: number;
	systemChars: number;
	fullHistoryChars: number;
	historyChars: number;
	images: number;
	schemaChars?: number;
	serializedChars?: number;
	inputTokens?: number;
	cachedTokens?: number;
	documentIds: string[];
	recalledDocIds?: string[];
	coveredEventIds: string[];
	summaryChars: number;
	estimatedTokens?: number;
	estimateBasis?: string;
	capacityShortfall?: number;
	binding?: Record<string, string | number>;
};

// Each dispatch gets a separate messages array. Keep measurements outside
// the transcript so the provider can report its actual serialized length.
const measurements = new WeakMap<Message[], RequestMetrics>();
export const requestMetrics = (messages: Message[]) => measurements.get(messages);

export function historyCost(messages: Message[]) {
	let images = 0;
	let chars = 0;
	for (const message of messages) {
		if (message.role === "system") continue;
		if (typeof message.content === "string") chars += message.content.length;
		else for (const block of message.content) {
			if (block.type === "image") images++;
			else if (block.type === "text") chars += block.text.length;
			else if (block.type === "thinking") chars += block.thinking.length;
			else chars += JSON.stringify(block).length;
		}
	}
	return { images, chars };
}

function measureRequest({ messages, stage, sessionId, provider, previous }: {
	messages: Message[]; stage: string; sessionId: string; provider: string; previous: Set<string>;
}): RequestMetrics {
	const tools = getCurrentTools(messages).map((tool) => JSON.stringify(tool));
	const { images, chars } = historyCost(messages);
	const metrics: RequestMetrics = {
		stage, sessionId, provider, systemChars: getCurrentSystemPrompt(messages).length,
		toolChars: tools.reduce((n, tool) => n + tool.length, 0),
		redeclaredToolChars: tools.reduce((n, tool) => n + (previous.has(tool) ? tool.length : 0), 0),
		historyChars: chars, fullHistoryChars: chars, images, documentIds: [], coveredEventIds: [], summaryChars: 0,
	};
	for (const tool of tools) previous.add(tool);
	measurements.set(messages, metrics);
	return metrics;
}

export type PiReceipt = {
	status: "completed" | "waiting" | "no-match" | "expired" | "retryable" | "cancelled" | "unresolved";
	value: unknown;
	images?: ImageContent[];
	progressKey?: string;
	nextStage?: string;
};

export type PiToolCall = {
	callId: string;
	name: string;
	stage: string;
	args: unknown;
	signal: AbortSignal;
};

export type PiBusinessTool = Pick<ToolDefinition, "name" | "label" | "description" | "parameters"> & {
	stages: readonly string[];
	parallel?: boolean;
	execute(call: PiToolCall): Promise<PiReceipt>;
};

export type PiRunLimits = {
	modelRounds: number;
	toolCalls: number;
	concurrency: number;
	activeMs: number;
	maxCost: number;
	costPerRound: number;
	autoRetries: number;
};

export const piDefaultLimits: PiRunLimits = {
	modelRounds: 5,
	toolCalls: 12,
	concurrency: 3,
	activeMs: 180_000,
	maxCost: 5,
	costPerRound: 1,
	autoRetries: 0,
};

type ErrorReason = "cancelled" | "timeout" | "model-budget" | "tool-budget" | "cost-budget" | "model-error" | "no-progress";
type RunReason = "complete" | "incomplete" | ErrorReason;
type CallIdentity = Pick<PiToolCall, "callId" | "name" | "stage">;
export type PiRunEvent =
	| { type: "model_request"; stage: string; round: number; tools: string[]; provider: string; model: string }
	| { type: "model_reply"; stage: string; round: number; category: string; detail?: string }
	| { type: "recovery"; stage: string; round: number; noProgress: number; remainingRounds: number; detail: string }
	| { type: "model_retry"; stage: string; attempt: number }
	| { type: "tool_started"; stage: string; callId: string; name: string; args: unknown }
	| { type: "tool_finished"; stage: string; callId: string; name: string; status: PiReceipt["status"] | "rejected" }
	| { type: "stage_changed"; stage: string; callId: string }
	| { type: "resources"; indexFingerprint: string; skills: { name: string; version: string; fingerprint: string }[] }
	| { type: "session_disposed" };

export type PiRunInput = {
	workContext?: WorkContext;
	model: NonNullable<CreateAgentSessionOptions["model"]>;
	modelRuntime: ModelRuntime;
	systemPrompt: string;
	resources?: PiResources;
	message: string;
	images?: ImageContent[];
	tools: readonly PiBusinessTool[];
	initialStage: string;
	terminalStage?: string;
	signal?: AbortSignal;
	limits?: Partial<PiRunLimits>;
	pauseActiveTimeoutDuringTools?: boolean;
	onEvent?: (event: PiRunEvent) => void;
	onSession?: (session: AgentSession) => void;
	/** One chance to reconsider a normal stop, inside the same session and budget. */
	reviewCompletion?: (receipts: readonly CallIdentity[]) => string | undefined;
};

export type PiRunResult = {
	reason: RunReason;
	stage: string;
	text: string;
	error?: string;
	provider: string;
	model: string;
	sdkVersion: string;
	used: { modelRounds: number; toolCalls: number; cost: number; autoRetries: number; elapsedMs: number; receiptBytes: number; requests: RequestMetrics[];
		tokens: { input: number; output: number; cached: number; total: number; measuredRounds: number } | null };
	receipts: Array<CallIdentity & { receipt: Omit<PiReceipt, "images"> }>;
};

const reservedToolNames = new Set([
	"bash", "shell", "powershell", "read", "write", "edit", "find", "grep", "ls",
	"codemode", "code_mode", "execute", "tool_search", "select_shot",
]);

function controlledResources({ systemPrompt, resources }: { systemPrompt: string; resources?: PiResources }): ResourceLoader {
	const extensionRuntime = createExtensionRuntime();
	return {
		getExtensions: () => ({ extensions: [], errors: [], runtime: extensionRuntime }),
		getSkills: () => ({ skills: (resources?.skills ?? []).map((skill) => ({
			name: skill.name, description: skill.description, filePath: skill.path, baseDir: "skills/" + skill.name,
			sourceInfo: { path: skill.path, source: "OpenCut", scope: "project", origin: "package" }, disableModelInvocation: false,
		})), diagnostics: [] }),
		getPrompts: () => ({ prompts: [], diagnostics: [] }),
		getThemes: () => ({ themes: [], diagnostics: [] }),
		getAgentsFiles: () => ({ agentsFiles: resources?.agentsFiles ?? [] }),
		getSystemPrompt: () => systemPrompt,
		getSystemPromptSource: () => undefined,
		getAppendSystemPrompt: () => [],
		getAppendSystemPromptSources: () => [],
		extendResources: () => {},
		reload: async () => {},
	};
}

/** Count actual SDK dispatches, including session retries. SDK transport retries are disabled. */
function interceptModelRequests({ runtime, stream }: { runtime: ModelRuntime; stream: ModelRuntime["streamSimple"] }): ModelRuntime {
	return new Proxy(runtime, {
		get(target, property) {
			if (property === "streamSimple") return stream;
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

function runLimits(overrides?: Partial<PiRunLimits>): PiRunLimits {
	const limits = { ...piDefaultLimits, ...overrides };
	for (const [name, value] of Object.entries(limits)) {
		if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid Pi limit: ${name}`);
	}
	if (!Number.isInteger(limits.modelRounds) || !Number.isInteger(limits.toolCalls) ||
		!Number.isInteger(limits.autoRetries) || !Number.isInteger(limits.concurrency) || limits.concurrency < 1 ||
		!Number.isInteger(limits.activeMs) || limits.activeMs > 2_147_483_647 || limits.activeMs < 1 || limits.costPerRound === 0) {
		throw new Error("Invalid Pi run limits");
	}
	return limits;
}

// Pi normally makes another provider request after the final tool. End that
// SDK turn locally when the rolling agent has already handed off its decision.
function endOfHandoff(model: PiRunInput["model"]) {
	const stream = createAssistantMessageEventStream();
	const message: AssistantMessage = {
		role: "assistant", content: [], api: model.api, model: model.id, provider: model.provider,
		timestamp: Date.now(), stopReason: "stop",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
	stream.push({ type: "done", reason: "stop", message });
	stream.end();
	return stream;
}

/** One active SDK prompt. OpenCut owns the durable task, each tool's validation, and its receipts. */
export async function runOpenCutPi(input: PiRunInput): Promise<PiRunResult> {
	const limits = runLimits(input.limits);
	const tools: PiBusinessTool[] = [...input.tools];
	const resources = input.resources;
	const loaded = new Set<string>();
	const skillId = ({ name, version, fingerprint }: PiResources["skills"][number]) =>
		JSON.stringify([name, version, fingerprint]);
	if (resources?.skills.length) tools.push({
		name: "skill_get", label: "读取当前 Skill 规则", description: "按已登记名称读取当前作用域的完整 Skill 及引用。",
		stages: [...new Set(input.tools.flatMap(({ stages }) => [...stages]))].filter((stage) => stage !== input.terminalStage),
		parameters: Type.Object({ name: Type.String() }, { additionalProperties: false }),
		async execute({ args }) {
			const name = args && typeof args === "object" && "name" in args ? args.name : undefined;
			const skill = resources.skills.find(item => item.name === name);
			if (skill && loaded.has(skillId(skill))) {
				const { name, version, fingerprint, path } = skill;
				return { status: "completed", value: { loaded: true, name, version, fingerprint, path }, progressKey: fingerprint };
			}
			if (skill) loaded.add(skillId(skill));
			return skill ? { status: "completed", value: skill, progressKey: skill.fingerprint } :
				{ status: "retryable", value: { available: resources.skills.map(({ name }) => name) } };
		},
	});
	const work = input.workContext;
	const archive = work ? await (await import("./work-context")).openWorkContext({ work, message: input.message }) : undefined;
	if (archive) tools.push(...archive.tools([...new Set(tools.flatMap(t => t.stages))]
		.filter(s => s !== input.terminalStage)));
	const names = tools.map((tool) => tool.name);
	if (new Set(names).size !== names.length || names.some((name) =>
		!/^\w+$/.test(name) || reservedToolNames.has(name) || name.startsWith("mcp__") || name.startsWith("storyboard_"))) {
		throw new Error("Invalid OpenCut Pi tool allowlist");
	}
	const stop = new AbortController();
	let session: AgentSession | undefined;
	let unsubscribe: (() => void) | undefined;
	let abortSession: Promise<void> | undefined;
	let pendingStage: { stage: string; callId: string } | undefined;
	let pendingRetry: number | undefined;
	let stage = input.initialStage;
	let reason: RunReason = "complete";
	let error: string | undefined;
	let inFlight = 0;
	let noProgress = 0;
	let progress = 0;
	let beforeRound = 0;
	const seenProgress = new Set<string>();
	let invalidReply: string | undefined;
	let text = "";
	const started = performance.now();
	const used: PiRunResult["used"] = { modelRounds: 0, toolCalls: 0, cost: 0, autoRetries: 0, elapsedMs: 0, receiptBytes: 0, tokens: null, requests: [] };
	const previousDefinitions = new Set<string>();
	const receipts: PiRunResult["receipts"] = [];
	const activeNames = () => tools.filter((tool) => tool.stages.includes(stage)).map((tool) => tool.name);
	const emit = (event: PiRunEvent) => input.onEvent?.(event);
	if (resources) emit({ type: "resources", indexFingerprint: resources.indexFingerprint,
		skills: resources.skills.map(({ name, version, fingerprint }) => ({ name, version, fingerprint })) });
	const stopRun = (why: ErrorReason) => {
		if (stop.signal.aborted) return;
		reason = why;
		stop.abort(new Error(why));
		abortSession = session?.abort().catch(() => {});
	};
	const cancel = () => stopRun("cancelled");
	let activeRemainingMs = limits.activeMs;
	let activeSince = performance.now();
	let timer = setTimeout(() => stopRun("timeout"), activeRemainingMs);
	input.signal?.addEventListener("abort", cancel, { once: true });
	if (input.signal?.aborted) cancel();

	const customTools: ToolDefinition[] = tools.map((tool) => ({
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: archive?.parameters(tool.parameters) ?? tool.parameters,
		exposure: "direct",
		executionMode: tool.parallel ? "parallel" : "sequential",
		async execute(...[callId, args, agentSignal]) {
			const callStage = pendingStage?.stage ?? stage;
			const call = { callId, name: tool.name, stage: callStage };
			const signal = agentSignal ? AbortSignal.any([stop.signal, agentSignal]) : stop.signal;
			signal.throwIfAborted();
			if (!tool.stages.includes(stage) || !tool.stages.includes(callStage))
				throw new Error("工具资格已变化，请在收到新的宿主回执后按可用工具重试。当前阶段 " + stage + "，可用 " + activeNames().join("、"));
			if ((!work && used.toolCalls >= limits.toolCalls) || inFlight >= limits.concurrency) {
				stopRun("tool-budget");
				throw stop.signal.reason;
			}
			used.toolCalls++;
			inFlight++;
			try {
				if (input.pauseActiveTimeoutDuringTools && inFlight === 1) {
					clearTimeout(timer);
					activeRemainingMs -= performance.now() - activeSince;
					if (activeRemainingMs <= 0) stopRun("timeout");
					else timer = setTimeout(() => stopRun("timeout"), limits.activeMs);
				}
				emit({ type: "tool_started", ...call, args });
				signal.throwIfAborted();
				const request = { ...call, args, signal };
				const result = archive ? await archive.execute({ tool, call: request }) : { receipt: await tool.execute(request) };
				const { images, ...receipt } = result.receipt;
				const receiptText = JSON.stringify(archive ?
					{ ...receipt, docId: result.docId, remainingBudget: work!.remainingBudget() } : receipt);
				const content = [{ type: "text" as const, text: receiptText }, ...(images ?? [])];
				used.receiptBytes += Buffer.byteLength(receiptText);
				receipts.push({ ...call, receipt });
				if (receipt.progressKey !== undefined) {
					if (!seenProgress.has(receipt.progressKey)) progress++;
					seenProgress.add(receipt.progressKey);
				} else if (receipt.status === "completed" && (receipt.nextStage && receipt.nextStage !== callStage ||
					!receipts.slice(0, -1).some((entry) => entry.name === call.name && entry.stage === callStage &&
						JSON.stringify(entry.receipt.value) === JSON.stringify(receipt.value)))) progress++;
				if (!signal.aborted && (receipt.status === "completed" || receipt.status === "retryable") && receipt.nextStage && receipt.nextStage !== callStage) {
					if (tool.parallel) throw new Error("Only sequential tools may advance a stage");
					pendingStage = { stage: receipt.nextStage, callId };
				}
				emit({ type: "tool_finished", ...call, status: receipt.status });
				return { content, details: receipt };
			} finally {
				inFlight--;
				if (input.pauseActiveTimeoutDuringTools && inFlight === 0 && !stop.signal.aborted) {
					clearTimeout(timer);
					activeSince = performance.now();
					timer = setTimeout(() => stopRun("timeout"), activeRemainingMs);
				}
			}
		},
	}));

	try {
		stop.signal.throwIfAborted();
		const modelRuntime = interceptModelRequests({ runtime: input.modelRuntime, stream: (model, context, options) => {
			stop.signal.throwIfAborted();
			if (model.provider !== input.model.provider || model.id !== input.model.id || model.api !== input.model.api) {
				throw new Error("Pi selected a model different from the configured route");
			}
			if (work && stage === input.terminalStage) return endOfHandoff(model);
			if (!work && used.modelRounds && input.terminalStage && stage !== input.terminalStage) {
				noProgress = progress === beforeRound ? noProgress + 1 : 0;
				// Two further decisions after the initial stall, all within the same run.
				if (noProgress >= 3) {
					error = invalidReply ?? "连续两次续跑仍无新增候选、实帧或业务状态。";
					stopRun("no-progress");
				}
			}
			beforeRound = progress;
			if (!work && used.modelRounds >= limits.modelRounds) stopRun("model-budget");
			else if (!work && used.cost + limits.costPerRound > limits.maxCost) stopRun("cost-budget");
			stop.signal.throwIfAborted();
			if (pendingRetry !== undefined) {
				used.autoRetries++;
				emit({ type: "model_retry", stage, attempt: pendingRetry });
				pendingRetry = undefined;
			}
			const { messages } = normalizeContext(context);
			if (resources) {
				const prompt = getCurrentSystemPrompt(messages);
				for (const skill of resources.skills) {
					// Legacy N4 removes the publishedRunId field from the embedded tool example.
					const body = skill.name === "clip-selection" ? skill.body.replaceAll("、`publishedRunId`", "") : skill.body;
					if (body && (prompt.includes(skill.body) || prompt.includes(body))) loaded.add(skillId(skill));
				}
			}
			const tools = getCurrentTools(messages).map(({ name }) => name);
			const allowed = new Set(activeNames());
			if (tools.length !== allowed.size || tools.some((name) => !allowed.has(name))) {
				throw new Error("Pi model tools do not match the current stage");
			}
			const signal = options?.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
			const outgoing = [...messages];
			const metrics = measureRequest({ messages: outgoing, stage, sessionId: session!.sessionId, provider: model.provider, previous: previousDefinitions });
			archive?.assemble({ messages: outgoing, metrics, model });
			signal.throwIfAborted();
			work?.onModelDispatch();
			used.modelRounds++;
			if (!work) used.cost += limits.costPerRound;
			used.requests.push(metrics);
			emit({ type: "model_request", stage, round: used.modelRounds,
				tools: getCurrentTools(outgoing).map(tool => tool.name), provider: model.provider, model: model.id });
			signal.throwIfAborted();
			return input.modelRuntime.streamSimple(model, { messages: outgoing }, { ...options, maxRetries: 0, signal });
		} });
		({ session } = await createAgentSession({
			model: input.model,
			modelRuntime,
			resourceLoader: controlledResources({ systemPrompt: input.systemPrompt + (archive?.prompt ?? ""), resources }),
			sessionManager: SessionManager.inMemory(),
			settingsManager: SettingsManager.inMemory({
				compaction: { enabled: false },
				retry: { enabled: !work && limits.autoRetries > 0, maxRetries: limits.autoRetries, provider: { maxRetries: 0 } },
				cacheWarming: "off",
				enableSkillCommands: false,
			}),
			customTools,
			tools: names,
		}));
		stop.signal.throwIfAborted();
		input.onSession?.(session);
		session.setActiveToolsByName(activeNames());
		unsubscribe = session.subscribe((event) => {
			if (event.type === "message_end" && event.message.role === "assistant" && !(work && stage === input.terminalStage)) {
				const answer = event.message;
				if (answer.usage?.totalTokens > 0) {
					const request = used.requests.at(-1);
					if (request) {
						request.inputTokens = answer.usage.input + answer.usage.cacheRead;
						request.cachedTokens = answer.usage.cacheRead;
					}
					const tokens = used.tokens ??= { input: 0, output: 0, cached: 0, total: 0, measuredRounds: 0 };
					tokens.input += answer.usage.input;
					tokens.output += answer.usage.output;
					tokens.cached += answer.usage.cacheRead;
					tokens.total += answer.usage.totalTokens;
					tokens.measuredRounds++;
				}
				invalidReply = answer.errorMessage?.includes("[PI_INVALID_REPLY]") ? answer.errorMessage : undefined;
				emit({ type: "model_reply", stage, round: used.modelRounds, category: invalidReply ? "invalid-provider-reply" : answer.stopReason,
					...(invalidReply && { detail: invalidReply }) });
			}
			if (event.type === "auto_retry_start") {
				pendingRetry = event.attempt;
			}
			if (event.type === "tool_execution_end" && event.isError) {
				emit({ type: "tool_finished", stage, callId: event.toolCallId, name: event.toolName, status: "rejected" });
			}
			if (event.type === "turn_end" && pendingStage && !stop.signal.aborted) {
				const next = pendingStage;
				pendingStage = undefined;
				stage = next.stage;
				session?.setActiveToolsByName(activeNames());
				emit({ type: "stage_changed", ...next });
			}
		});
		await session.prompt(input.message, { expandPromptTemplates: false, images: input.images });
		const latest = () => session?.state.messages.findLast((message) => message.role === "assistant");
		let review = input.reviewCompletion;
		const canContinue = () => {
			const answer = latest();
			const previous = receipts.at(-1)?.receipt.status;
			return !stop.signal.aborted && (invalidReply || input.terminalStage && stage !== input.terminalStage &&
				answer?.stopReason === "stop" && (previous === undefined || previous === "completed" || previous === "retryable"));
		};
		while (!stop.signal.aborted) {
			let detail: string | undefined;
			if (canContinue()) detail = invalidReply ?? "宿主仍有后续步骤，请依照最近的真实工具回执继续。";
			else if (review && latest()?.stopReason === "stop" && used.modelRounds < limits.modelRounds) {
				detail = review(receipts);
				review = undefined;
			}
			if (!detail) break;
			emit({ type: "recovery", stage, round: used.modelRounds, noProgress,
				remainingRounds: limits.modelRounds - used.modelRounds, detail });
			await session.prompt(detail + "\n当前阶段 " + stage + "，可用工具 " + activeNames().join("、") + "。请重新决策。",
				{ expandPromptTemplates: false });
		}
		const last = latest();
		if (!stop.signal.aborted && (last?.stopReason === "error" || last?.stopReason === "aborted" || last?.stopReason === "length")) {
			reason = "model-error";
			error = last.errorMessage ?? `Model stopped: ${last.stopReason}`;
		} else if (!stop.signal.aborted) {
			if (input.terminalStage && stage !== input.terminalStage) reason = "incomplete";
			text = session.getLastAssistantText() ?? "";
		}
	} catch (cause) {
		if (!stop.signal.aborted) {
			reason = "model-error";
			error = cause instanceof Error ? cause.message : String(cause);
		}
	} finally {
		clearTimeout(timer);
		input.signal?.removeEventListener("abort", cancel);
		await abortSession;
		unsubscribe?.();
		if (session) {
			session.dispose();
			emit({ type: "session_disposed" });
		}
	}
	used.elapsedMs = Math.round(performance.now() - started);
	return { reason, stage, text, error, provider: input.model.provider, model: input.model.id, sdkVersion: VERSION, used, receipts };
}
