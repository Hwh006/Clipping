import { wasm } from "./rolling-core.generated";

export interface RollingInput {
	projectId: string;
	taskId: string;
	runId: string;
	sceneId: string;
	attempt: number;
	mode: "generate" | "adjust";
	/** Exact adopted manuscript, including whitespace. */
	manuscript?: string;
	copyRevision?: number;
	/** Ordered, authorized locations for adjustment. */
	targets?: string[];
}

export type RollingPhase = "planning" | "executing" | "reflecting" | "ready" |
	"writing" | "reconciling" | "waiting" | "finalizing" | "completed";
export type PauseKind = "missing" | "user" | "timeout" | "blocked" | "budget";
export type RollingVerdict = "passed" | "failed" | "needs_evidence";

interface RollingPlan {
	id: string;
	revision: number;
	segmentId: string;
	range?: { start: number; end: number };
	text?: string;
	detail: unknown;
	reason?: string;
}

interface RollingPatch {
	baseline: string;
	patch: unknown;
	/** Actual picture projections of both versions, required for adjustments. */
	beforePictures?: unknown[];
	afterPictures?: unknown[];
	evidence?: unknown;
}

interface RollingIntent {
	operationId: string;
	fingerprint: string;
	baseline: string;
	final: boolean;
	attempt: number;
}

interface RollingReview {
	actor: "main" | "runtime";
	result: RollingVerdict | "skipped";
	fingerprint: string;
	reason: string;
	attempt: number;
	evidence?: unknown;
}

export type RollingEvent =
	| ({ type: "plan" } & Omit<RollingPlan, "id" | "revision">)
	| ({ type: "submit" } & RollingPatch)
	| { type: "reflect"; actor: "main"; fingerprint: string; result: RollingVerdict;
		reason: string; evidence?: unknown }
	| { type: "write"; actor: "main"; operationId: string; fingerprint: string;
		baseline: string; patch: unknown }
	| { type: "withdraw"; reason: string }
	| { type: "receipt"; operationId: string; fingerprint: string;
		result: "success" | "unknown" | "absent"; revision?: string }
	| { type: "finalize"; operationId: string; baseline: string }
	| { type: "pause"; reason: string; kind: PauseKind }
	| { type: "resume"; answer?: string; attempt: number }
	| { type: "takeover"; attempt: number };

export interface RollingState extends RollingInput {
	format: "rolling-v3.6.2";
	phase: RollingPhase;
	/** UTF-16 text offset for generation, target index for adjustments. */
	cursor: number;
	plan?: RollingPlan;
	proposal?: RollingPatch & { visual: boolean; fingerprint: string };
	reflect?: RollingReview;
	pending?: RollingIntent;
	retry?: RollingIntent;
	wait?: { kind: PauseKind; reason: string; from: RollingPhase };
	receipts: (RollingIntent & { revision: string; segmentId?: string })[];
	history: { attempt: number; planId?: string; revision?: number; event: RollingEvent; reflect?: RollingReview }[];
}

export function startRolling(input: RollingInput): RollingState {
	return rollingCall("start", input);
}

export function stepRolling(state: RollingState, event: RollingEvent, attempt = state.attempt): RollingState {
	return rollingCall("step", { state, event, attempt });
}

export function chargeRollingBudget(budget: Record<string, number>, name: string, frames?: number) {
	return rollingCall<{
		budget: Record<string, number>;
		renewed: string[];
		exhausted: string[];
		rejected?: string;
	}>("charge", { budget, name, frames });
}

interface RollingModule {
	memory: WebAssembly.Memory;
	prepare: (length: number) => number;
	run: () => number;
	size: () => number;
}

let moduleExports: RollingModule | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The browser editor and server model adapters use the same isolated Rust module. */
export function rollingCall<T>(method: string, request: unknown): T {
	if (!moduleExports) {
		const bytes = Uint8Array.from(atob(wasm), c => c.charCodeAt(0));
		const module = new WebAssembly.Module(bytes);
		moduleExports = new WebAssembly.Instance(module).exports as unknown as RollingModule;
	}
	const core = moduleExports;
	const input = encoder.encode(JSON.stringify({ method, request }));
	const address = core.prepare(input.length);
	new Uint8Array(core.memory.buffer, address, input.length).set(input);
	const result = core.run();
	const bytes = new Uint8Array(core.memory.buffer, result, core.size());
	const response = JSON.parse(decoder.decode(bytes)) as { value: T } | { error: string };
	if ("error" in response) throw new Error(response.error);
	return response.value;
}
