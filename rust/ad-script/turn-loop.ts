import { parsePlan, planSchema, type ChatPlan } from "./chat";
import { isToolName, type ToolName } from "./tool-registry";

export const turnSchema = {
	type: "object",
	additionalProperties: false,
	required: ["kind", "intent", "calls", "missing", "plan"],
	properties: {
		intent: { enum: ["script_generate", "script_adjust", "fallback"] },
		kind: { enum: ["tool_calls", "need_input", "final"] },
		missing: { type: "string" },
		plan: planSchema,
		calls: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["callId", "name", "arguments"],
				properties: {
					callId: { type: "string" },
					name: { type: "string" },
					arguments: { type: "string" },
				},
			},
		},
	},
};
export interface ModelCall {
	callId: string;
	name: ToolName;
	input: Record<string, unknown>;
}
export interface Turn {
	intent: "script_generate" | "script_adjust" | "fallback";
	kind: "tool_calls" | "need_input" | "final";
	calls: ModelCall[];
	missing: string;
	plan: ChatPlan;
}
function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function parseTurn(raw: unknown): Turn {
	if (
		!record(raw) ||
		!["tool_calls", "need_input", "final"].some((kind) => kind === raw.kind) ||
		typeof raw.missing !== "string" ||
		!Array.isArray(raw.calls) ||
		raw.calls.length > 32
	)
		throw new Error("决策结构无效。");
	const intent = raw.intent;
	if (
		intent !== "script_generate" &&
		intent !== "script_adjust" &&
		intent !== "fallback"
	)
		throw new Error("意图无效。");
	const kind = raw.kind;
	if (kind !== "tool_calls" && kind !== "need_input" && kind !== "final")
		throw new Error("未知决策。");
	const ids = new Set<string>();
	const calls = raw.calls.map((item): ModelCall => {
		if (
			!record(item) ||
			typeof item.callId !== "string" ||
			!item.callId.trim() ||
			ids.has(item.callId) ||
			typeof item.name !== "string" ||
			!isToolName(item.name) ||
			typeof item.arguments !== "string"
		)
			throw new Error("调用身份或名称无效。");
		ids.add(item.callId);
		const input: unknown = JSON.parse(item.arguments);
		if (!record(input)) throw new Error("调用参数无效。");
		return { callId: item.callId, name: item.name, input };
	});
	if (
		(kind === "tool_calls") !== Boolean(calls.length) ||
		(kind === "need_input" && !raw.missing.trim())
	)
		throw new Error("决策与待办不一致。");
	const plan = parsePlan(raw.plan);
	if (kind === "need_input" && plan.action !== "answer")
		throw new Error("追问不能执行修改。");
	return { kind, intent, calls, missing: raw.missing, plan };
}
/** A transport may interleave argument deltas. Only the matching response and explicit end frame can release a call. */
export class CallArguments {
	private fragments = new Map<string, string>();
	constructor(private readonly responseId: string) {}
	push({
		responseId,
		callId,
		delta,
		done,
	}: {
		responseId: string;
		callId: string;
		delta: string;
		done: boolean;
	}) {
		if (responseId !== this.responseId || !callId) return;
		const json = (this.fragments.get(callId) ?? "") + delta;
		if (json.length > 50000) throw new Error("工具参数过长。");
		if (!done) {
			this.fragments.set(callId, json);
			return;
		}
		this.fragments.delete(callId);
		const input: unknown = JSON.parse(json);
		if (!record(input)) throw new Error("工具参数无效。");
		return input;
	}
}
export interface Limits {
	modelRounds: number;
	toolCalls: number;
	concurrency: number;
	activeMs: number;
	maxCost: number;
	costPerRound: number;
}
export const developmentLimits: Limits = {
	modelRounds: 5,
	toolCalls: 12,
	concurrency: 3,
	activeMs: 180000,
	maxCost: 5,
	costPerRound: 1,
};
export interface LoopEvent {
	type:
		| "model_task_started"
		| "model_task_finished"
		| "tool_started"
		| "tool_finished"
		| "wait_changed"
		| "run_finished";
	summary: string;
	callId?: string;
	name?: ToolName;
}
interface ToolReply {
	callId: string;
	name: ToolName;
	status: string;
	businessResult: string | null;
	value: unknown;
}
export interface TurnEvidence {
	responseId: string;
	receipts: ToolReply[];
	error?: string;
}
interface Runner {
	limits: Limits;
	signal?: AbortSignal;
	model: (history: TurnEvidence[], signal: AbortSignal) => Promise<unknown>;
	tool: (call: ModelCall, signal: AbortSignal) => Promise<ToolReply>;
	event: (event: LoopEvent) => Promise<void>;
}
export async function runTurns({ limits, signal, model, tool, event }: Runner) {
	const history: TurnEvidence[] = [];
	const seen = new Set<string>();
	const used = { modelRounds: 0, toolCalls: 0, cost: 0 };
	const timer = AbortSignal.timeout(limits.activeMs);
	const live = signal ? AbortSignal.any([signal, timer]) : timer;
	const check = () => live.throwIfAborted();
	const finish = async (
		state: string,
		summary: string,
		plan?: ChatPlan,
		missing?: string,
		intent?: Turn["intent"],
	) => {
		await event({
			type: state === "waiting_input" ? "wait_changed" : "run_finished",
			summary,
		});
		return { state, summary, plan, missing, intent, used, history };
	};
	try {
		while (true) {
			check();
			if (
				used.modelRounds >= limits.modelRounds ||
				used.cost + limits.costPerRound > limits.maxCost
			)
				return finish("budget", "已达到本次模型轮数或费用预算。");
			used.modelRounds++;
			used.cost += limits.costPerRound;
			const responseId = crypto.randomUUID();
			await event({ type: "model_task_started", summary: "判断下一步" });
			const raw = await model(history, live);
			check();
			let turn: Turn;
			try {
				turn = parseTurn(raw);
			} catch {
				history.push({
					responseId,
					receipts: [],
					error: "决策无效，请修正完整决策与调用参数。",
				});
				await event({ type: "model_task_finished", summary: "决策需要修正" });
				continue;
			}
			await event({ type: "model_task_finished", summary: "已收到完整决策" });
			if (turn.kind === "need_input")
				return finish(
					"waiting_input",
					turn.plan.text,
					turn.plan,
					turn.missing,
					turn.intent,
				);
			if (turn.kind === "final")
				return finish(
					"completed",
					turn.plan.text,
					turn.plan,
					undefined,
					turn.intent,
				);
			const calls = turn.calls;
			if (calls.some((call) => seen.has(call.callId))) {
				history.push({
					responseId,
					receipts: [],
					error: "调用身份已使用，请根据之前回执作答。",
				});
				continue;
			}
			if (used.toolCalls + calls.length > limits.toolCalls)
				return finish("budget", "已达到本次工具调用预算。");
			const evidence: TurnEvidence = { responseId, receipts: [] };
			history.push(evidence);
			for (
				let offset = 0;
				offset < calls.length;
				offset += limits.concurrency
			) {
				check();
				const inflight = await Promise.allSettled(
					calls.slice(offset, offset + limits.concurrency).map(async (call) => {
						check();
						seen.add(call.callId);
						used.toolCalls++;
						await event({
							type: "tool_started",
							name: call.name,
							callId: call.callId,
							summary: "开始核对",
						});
						check();
						const reply = await tool(call, live);
						evidence.receipts.push(reply);
						await event({
							type: "tool_finished",
							name: call.name,
							callId: call.callId,
							summary: reply.businessResult ?? reply.status,
						});
					}),
				);
				for (const item of inflight)
					if (item.status === "rejected") throw item.reason;
			}
		}
	} catch (error) {
		return finish(
			live.aborted ? (timer.aborted ? "budget" : "cancelled") : "failed",
			live.aborted
				? timer.aborted
					? "已达到运行时长预算。"
					: "已停止本次运行。"
				: error instanceof Error
					? error.message
					: "模型运行失败。",
		);
	}
}

/** The CLI returns a whole decision. The HTTP transport separately frames each tool's arguments. */
export function decisionFrames(value: unknown, responseId: string): string[] {
	if (
		!record(value) ||
		value.kind !== "tool_calls" ||
		!Array.isArray(value.calls)
	)
		return [JSON.stringify({ responseId, type: "decision", value }) + "\n"];
	const { calls, ...header } = value;
	const frames: unknown[] = [{ responseId, type: "start", header }];
	for (const call of calls) {
		if (!record(call) || typeof call.arguments !== "string")
			return [JSON.stringify({ responseId, type: "decision", value }) + "\n"];
		const step = 256;
		for (let i = 0; i < Math.max(1, call.arguments.length); i += step)
			frames.push({
				responseId,
				type: "arguments",
				callId: call.callId,
				name: call.name,
				delta: call.arguments.slice(i, i + step),
				done: i + step >= call.arguments.length,
			});
	}
	frames.push({ responseId, type: "end" });
	return frames.map((frame) => JSON.stringify(frame) + "\n");
}
export async function readDecisionFrames(response: Response) {
	const reader = response.body
		?.pipeThrough(new TextDecoderStream())
		.getReader();
	if (!reader) throw new Error("决策流为空。");
	let pending = "",
		responseId = "",
		header: Record<string, unknown> | undefined,
		parts: CallArguments | undefined;
	const calls: unknown[] = [];
	try {
		while (true) {
			let chunk: Awaited<ReturnType<typeof reader.read>>;
			try {
				chunk = await reader.read();
			} catch (error) {
				if (calls.length) break;
				throw error;
			}
			if (chunk.done) break;
			pending += chunk.value;
			let newline: number;
			while ((newline = pending.indexOf("\n")) >= 0) {
				const line = pending.slice(0, newline);
				pending = pending.slice(newline + 1);
				if (!line.trim()) continue;
				const frame: unknown = JSON.parse(line);
				if (!record(frame) || typeof frame.responseId !== "string") continue;
				if (!responseId) responseId = frame.responseId;
				if (frame.responseId !== responseId) continue;
				if (frame.type === "decision") return frame.value;
				if (frame.type === "start" && !header && record(frame.header)) {
					header = frame.header;
					parts = new CallArguments(responseId);
				}
				if (
					frame.type === "arguments" &&
					parts &&
					typeof frame.callId === "string" &&
					typeof frame.delta === "string" &&
					typeof frame.done === "boolean"
				) {
					const input = parts.push({
						responseId,
						callId: frame.callId,
						delta: frame.delta,
						done: frame.done,
					});
					if (input)
						calls.push({
							callId: frame.callId,
							name: frame.name,
							arguments: JSON.stringify(input),
						});
				}
				if (frame.type === "end") return { ...header, calls };
			}
		}
		if (header && calls.length) return { ...header, calls };
		throw new Error("决策流中断，尚无完整工具调用。");
	} finally {
		reader.releaseLock();
	}
}
