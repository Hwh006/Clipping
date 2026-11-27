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
import { getCurrentTools, normalizeContext, type ImageContent } from "@earendil-works/pi-ai";

export type PiReceipt = {
	status: "completed" | "waiting" | "no-match" | "expired" | "retryable" | "cancelled" | "unresolved";
	value: unknown;
	images?: ImageContent[];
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

type ErrorReason = "cancelled" | "timeout" | "model-budget" | "tool-budget" | "cost-budget" | "model-error";
type RunReason = "complete" | "incomplete" | ErrorReason;
type CallIdentity = Pick<PiToolCall, "callId" | "name" | "stage">;
export type PiRunEvent =
	| { type: "model_request"; stage: string; round: number; tools: string[]; provider: string; model: string }
	| { type: "model_retry"; stage: string; attempt: number }
	| { type: "tool_started"; stage: string; callId: string; name: string }
	| { type: "tool_finished"; stage: string; callId: string; name: string; status: PiReceipt["status"] | "rejected" }
	| { type: "stage_changed"; stage: string; callId: string }
	| { type: "session_disposed" };

export type PiRunInput = {
	model: NonNullable<CreateAgentSessionOptions["model"]>;
	modelRuntime: ModelRuntime;
	systemPrompt: string;
	message: string;
	images?: ImageContent[];
	tools: readonly PiBusinessTool[];
	initialStage: string;
	terminalStage?: string;
	signal?: AbortSignal;
	limits?: Partial<PiRunLimits>;
	pauseActiveTimeoutDuringTools?: boolean;
	onEvent?: (event: PiRunEvent) => void;
};

export type PiRunResult = {
	reason: RunReason;
	stage: string;
	text: string;
	error?: string;
	provider: string;
	model: string;
	sdkVersion: string;
	used: { modelRounds: number; toolCalls: number; cost: number; autoRetries: number };
	receipts: Array<CallIdentity & { receipt: Omit<PiReceipt, "images"> }>;
};

const reservedToolNames = new Set([
	"bash", "shell", "powershell", "read", "write", "edit", "find", "grep", "ls",
	"codemode", "code_mode", "execute", "tool_search", "select_shot",
]);

function controlledResources(systemPrompt: string): ResourceLoader {
	const extensionRuntime = createExtensionRuntime();
	return {
		getExtensions: () => ({ extensions: [], errors: [], runtime: extensionRuntime }),
		getSkills: () => ({ skills: [], diagnostics: [] }),
		getPrompts: () => ({ prompts: [], diagnostics: [] }),
		getThemes: () => ({ themes: [], diagnostics: [] }),
		getAgentsFiles: () => ({ agentsFiles: [] }),
		getSystemPrompt: () => systemPrompt,
		getSystemPromptSource: () => undefined,
		getAppendSystemPrompt: () => [],
		getAppendSystemPromptSources: () => [],
		extendResources: () => {},
		reload: async () => {},
	};
}

/** Count actual SDK dispatches, including session retries. SDK transport retries are disabled. */
function interceptModelRequests(runtime: ModelRuntime, stream: ModelRuntime["streamSimple"]): ModelRuntime {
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

/** One active SDK prompt. OpenCut owns the durable task, each tool's validation, and its receipts. */
export async function runOpenCutPi(input: PiRunInput): Promise<PiRunResult> {
	const limits = runLimits(input.limits);
	const names = input.tools.map((tool) => tool.name);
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
	let text = "";
	const used = { modelRounds: 0, toolCalls: 0, cost: 0, autoRetries: 0 };
	const receipts: PiRunResult["receipts"] = [];
	const activeNames = () => input.tools.filter((tool) => tool.stages.includes(stage)).map((tool) => tool.name);
	const emit = (event: PiRunEvent) => input.onEvent?.(event);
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

	const customTools: ToolDefinition[] = input.tools.map((tool) => ({
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: tool.parameters,
		exposure: "direct",
		executionMode: tool.parallel ? "parallel" : "sequential",
		async execute(callId, args, agentSignal) {
			const call = { callId, name: tool.name, stage };
			const signal = agentSignal ? AbortSignal.any([stop.signal, agentSignal]) : stop.signal;
			signal.throwIfAborted();
			if (!tool.stages.includes(stage) || pendingStage) throw new Error("Tool is inactive for this model round");
			if (used.toolCalls >= limits.toolCalls || inFlight >= limits.concurrency) {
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
				emit({ type: "tool_started", ...call });
				signal.throwIfAborted();
				const { images, ...receipt } = await tool.execute({ ...call, args, signal });
				const content = [{ type: "text" as const, text: JSON.stringify(receipt) }, ...(images ?? [])];
				receipts.push({ ...call, receipt });
				if (!signal.aborted && receipt.status === "completed" && receipt.nextStage && receipt.nextStage !== stage) {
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
		const modelRuntime = interceptModelRequests(input.modelRuntime, (model, context, options) => {
			stop.signal.throwIfAborted();
			if (model.provider !== input.model.provider || model.id !== input.model.id || model.api !== input.model.api) {
				throw new Error("Pi selected a model different from the configured route");
			}
			if (used.modelRounds >= limits.modelRounds) stopRun("model-budget");
			else if (used.cost + limits.costPerRound > limits.maxCost) stopRun("cost-budget");
			stop.signal.throwIfAborted();
			used.modelRounds++;
			used.cost += limits.costPerRound;
			if (pendingRetry !== undefined) {
				used.autoRetries++;
				emit({ type: "model_retry", stage, attempt: pendingRetry });
				pendingRetry = undefined;
			}
			const tools = getCurrentTools(normalizeContext(context).messages).map(({ name }) => name);
			const allowed = new Set(activeNames());
			if (tools.length !== allowed.size || tools.some((name) => !allowed.has(name))) {
				throw new Error("Pi model tools do not match the current stage");
			}
			emit({ type: "model_request", stage, round: used.modelRounds, tools, provider: model.provider, model: model.id });
			stop.signal.throwIfAborted();
			const signal = options?.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
			return input.modelRuntime.streamSimple(model, context, { ...options, maxRetries: 0, signal });
		});
		({ session } = await createAgentSession({
			model: input.model,
			modelRuntime,
			resourceLoader: controlledResources(input.systemPrompt),
			sessionManager: SessionManager.inMemory(),
			settingsManager: SettingsManager.inMemory({
				compaction: { enabled: false },
				retry: { enabled: limits.autoRetries > 0, maxRetries: limits.autoRetries, provider: { maxRetries: 0 } },
				cacheWarming: "off",
				enableSkillCommands: false,
			}),
			customTools,
			tools: names,
		}));
		stop.signal.throwIfAborted();
		session.setActiveToolsByName(activeNames());
		unsubscribe = session.subscribe((event) => {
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
		const canContinue = () => {
			const answer = latest();
			const previous = receipts.at(-1)?.receipt.status;
			return input.terminalStage && stage !== input.terminalStage && !stop.signal.aborted &&
				answer?.stopReason === "stop" && (previous === undefined || previous === "completed");
		};
		// A partial visual finding may be a completed segment receipt. Continue in
		// the same SDK session and within the same runtime budget if work remains.
		for (let followups = 0; followups < 2 && canContinue(); followups++) {
			await session.prompt(
				"宿主仍有后续步骤，当前阶段为 " + stage +
				"。请根据最近的真实工具回执调用当前阶段工具。单段待补不代表可以结束整条制作。",
				{ expandPromptTemplates: false },
			);
		}
		const last = latest();
		if (!stop.signal.aborted && (last?.stopReason === "error" || last?.stopReason === "aborted" || last?.stopReason === "length")) {
			reason = "model-error";
			error = last.errorMessage ?? `Model stopped: ${last.stopReason}`;
		} else if (!stop.signal.aborted) {
			if (canContinue()) reason = "incomplete";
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
	return { reason, stage, text, error, provider: input.model.provider, model: input.model.id, sdkVersion: VERSION, used, receipts };
}
