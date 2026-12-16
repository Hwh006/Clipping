import {
	acceptsConfirmation,
	canonical,
	inputError,
	toolResource,
	toolRegistry,
	type ToolName,
	type BusinessResult,
	type ToolEntry,
	type ToolStatus,
} from "../../../../../rust/ad-script/tool-registry";
import { SEMANTIC_CUT_FORMAT } from "../../../../../rust/ad-script/semantic-cut";
import { projectTimelineWriteLock } from "@/lib/ad-timeline/write-lock";
import { readOperation, storeOperation, projectOperations, pausedAt } from "./storage";
import { appendRunEvent } from "./events";

interface Identity {
	name: ToolName;
	entry: ToolEntry;
	runId: string;
	projectId: string;
	input: Record<string, unknown>;
}
interface Authorization extends Identity {
	source: { kind: "button" | "user-message" | "project-turn" | "mcp-export"; id: string; text?: string };
}
type Confirmation = { binding: string; source: { kind: string; id: string } };
const confirmations = new Map<string, Confirmation>();
function binding({ name, entry, runId, projectId, input }: Identity) {
	return canonical({ name, entry, runId, projectId, input });
}
/** Called by the editor's actual event handlers. A model response has no access to this capability. */
export function issueEditorConfirmation(request: Authorization) {
	if (
		inputError(request.name, request.entry, request.projectId, request.input) ||
		!acceptsConfirmation(request.name, request.entry, request.source, request.input)
	)
		throw new Error("确认来源或目标无效。");
	const token = crypto.randomUUID();
	confirmations.set(token, {
		binding: binding(request),
		source: { kind: request.source.kind, id: request.source.id },
	});
	return token;
}
export interface ToolOutcome<T> {
	result: BusinessResult;
	value: T;
}
interface Invocation<T> extends Identity {
	callId: string;
	traceId?: string;
	operationId?: string;
	confirmation?: string;
	execute: () => Promise<ToolOutcome<T>>;
	reconcile?: () => Promise<ToolOutcome<T> | undefined>;
	/** The native host must prove this exact authorized operation has no saved effect. */
	resumeAfterReconcile?: () => Promise<ToolOutcome<T> | undefined>;
	/** Checked against current host state inside the resource lock, before a fresh write. */
	validateTarget?: () => Promise<ToolOutcome<T> | undefined>;
}
interface Receipt<T> {
	projectId: string;
	runId: string;
	callId: string;
	operationId?: string;
	name: ToolName;
	version: string;
	entry: ToolEntry;
	confirmationSource?: { kind: string; id: string };
	status: ToolStatus;
	businessResult: BusinessResult | null;
	value: T | null;
	message?: string;
}
function receipt<T>({
	call,
	status,
	outcome,
	message,
}: {
	call: Invocation<T>;
	status: ToolStatus;
	outcome?: ToolOutcome<T>;
	message?: string;
}): Receipt<T> {
	return {
		projectId: call.projectId,
		runId: call.runId,
		callId: call.callId,
		operationId: call.operationId,
		name: call.name,
		version: toolRegistry[call.name].version,
		entry: call.entry,
		confirmationSource: call.confirmation
			? confirmations.get(call.confirmation)?.source
			: undefined,
		status,
		businessResult: outcome?.result ?? null,
		value: outcome?.value ?? null,
		message,
	};
}
function failed<T>({
	call,
	message,
	result = "error",
}: {
	call: Invocation<T>;
	message: string;
	result?: BusinessResult;
}): Receipt<T> {
	return {
		...receipt({ call, status: "failed", outcome: undefined, message }),
		businessResult: result,
	};
}
function completed<T>({
	call,
	outcome,
}: {
	call: Invocation<T>;
	outcome: ToolOutcome<T>;
}) {
	return receipt({
		call,
		status: ["conflict", "error"].includes(outcome.result)
			? "failed"
			: "completed",
		outcome,
	});
}
export interface StoredOperation<T> {
	input?: Record<string, unknown> & { priorSettings?: import("@/project/types").TProjectSettings };
	projectId: string;
	operationId: string;
	signature: string;
	receipt: Receipt<T>;
}
export async function runEditorTool<T>(
	call: Invocation<T>,
): Promise<Receipt<T>> {
	const invalid = inputError(call.name, call.entry, call.projectId, call.input);
	if (invalid || !call.runId || !call.callId)
		return failed({ call, message: invalid ?? "缺少调用身份。" });
	const tool = toolRegistry[call.name];
	if (call.name === "timeline_generate" && call.input.format !== SEMANTIC_CUT_FORMAT)
		return failed({ call, message: "旧分镜仅可回读。请使用采用稿进行文案直剪。" });
	const trace = ({ type, summary }: {
		type: "tool_started" | "tool_finished";
		summary: string;
	}) =>
		call.traceId
			? appendRunEvent({
					projectId: call.projectId,
					runId: call.traceId,
					event: { type, name: call.name, callId: call.callId, summary },
				}).catch(() => {})
			: undefined;
	const track = async (perform: () => Promise<Receipt<T>>) => {
		await trace({ type: "tool_started", summary: "开始执行" });
		const result = await perform();
		await trace({ type: "tool_finished", summary: result.businessResult ?? result.status });
		return result;
	};
	if (tool.effect === "read") {
		return track(async () => {
			try {
				return completed({
					call,
					outcome: (await call.validateTarget?.()) ?? (await call.execute()),
				});
			} catch (error) {
				return failed({
					call,
					message: error instanceof Error ? error.message : "读取失败。",
				});
			}
		});
	}
	const { operationId } = call;
	if (!operationId) return failed({ call, message: "写入需要稳定操作 ID。" });
	const key = [call.projectId, operationId];
	const signature = canonical({ name: call.name, input: call.input });
	const remember = async (result: Receipt<T>) => {
		await storeOperation({
			projectId: call.projectId,
			operationId,
			signature,
			input: call.input,
			receipt: result,
		});
		return result;
	};
	const apply = async () => {
		const prior = await readOperation<StoredOperation<T>>(key);
		if (prior) {
			if (prior.signature !== signature)
				return failed({
					call,
					message: "同一操作的目标或参数已改变。",
					result: "conflict",
				});
			if (
				prior.receipt.status !== "running" &&
				prior.receipt.status !== "unknown"
			)
				return { ...prior.receipt, callId: call.callId, runId: call.runId };
			try {
				const confirmedResume =
					prior.receipt.confirmationSource &&
					prior.receipt.runId === call.runId &&
					prior.receipt.entry === call.entry;
				const result =
					(await call.reconcile?.()) ??
					(confirmedResume ? await call.resumeAfterReconcile?.() : undefined);
				if (result)
					return await remember({
						...completed({ call, outcome: result }),
						confirmationSource: prior.receipt.confirmationSource,
					});
			} catch {
				/* The original operation still has an unknown outcome. */
			}
			return remember({
				...receipt({
					call,
					status: "unknown",
					outcome: undefined,
					message: "原操作结果待核对。",
				}),
				confirmationSource: prior.receipt.confirmationSource,
			});
		}
		if (
			tool.confirmation &&
			(!call.confirmation ||
				confirmations.get(call.confirmation)?.binding !== binding(call))
		)
			return receipt({ call, status: "waiting_confirmation" });
		const invalidTarget = await call.validateTarget?.();
		if (invalidTarget) return completed({ call, outcome: invalidTarget });
		await remember(receipt({ call, status: "running" }));
		return track(async () => {
			try {
				return await remember(completed({ call, outcome: await call.execute() }));
			} catch (error) {
				return await remember(
					receipt({
						call,
						status: "unknown",
						outcome: undefined,
						message:
							error instanceof Error ? error.message : "工作台回执未送达。",
					}),
				);
			} finally {
				if (call.confirmation) confirmations.delete(call.confirmation);
			}
		});
	};
	if (!navigator.locks)
		return failed({ call, message: "浏览器未提供写入所需的互斥锁。" });
	const lock = tool.host === "editor"
		? projectTimelineWriteLock(call.projectId)
		: "ad-resource:" + canonical([
				tool.host,
				call.projectId,
				String(call.input[toolResource(call.name, call.input)]),
			]);
	return navigator.locks.request("ad-operation:" + canonical(key), () =>
		navigator.locks.request(lock, apply),
	);
}

export async function pendingTimelineOperations(projectId: string) {
	return (await projectOperations<StoredOperation<unknown>>(projectId)).filter(
		(row) =>
			["timeline_generate", "timeline_restore", "timeline_adjust", "timeline_rollback"].includes(row.receipt.name) &&
			row.input &&
			row.input.format !== SEMANTIC_CUT_FORMAT &&
			row.receipt.confirmationSource &&
			(row.receipt.status === "unknown" || row.receipt.status === "running"),
	);
}

/** Reconcile the original scene, or give the mounted host a chance to continue a still-valid confirmation. */
export async function reconcileSavedTimelineOperations<
	T extends { sceneId: string; revision: string; generation?: { operationId: string; revision: string } },
>({
	projectId,
	drafts,
	resumeMissing,
}: {
	projectId: string;
	drafts: ReadonlyArray<{
		projectId: string;
		id: string;
		sceneId?: string;
		generationOperationId?: string;
		receipt?: T;
	}>;
	resumeMissing?: (target: {
		projectId: string;
		name: ToolName;
		paused: boolean;
		input: Record<string, unknown>;
		operationId: string;
	}) => Promise<ToolOutcome<T | string> | undefined>;
}) {
	for (const row of await pendingTimelineOperations(projectId)) {
		const input = row.input;
		if (!input) continue;
		const draft = drafts.find(
			(item) =>
				item.id === input.storyboardId &&
				item.projectId === projectId &&
				item.generationOperationId === row.operationId &&
				item.sceneId &&
				item.receipt?.sceneId === item.sceneId,
		);
		const saved = ["timeline_generate", "timeline_restore"].includes(row.receipt.name) && draft?.receipt?.generation?.operationId === row.operationId &&
			draft.receipt.revision === draft.receipt.generation.revision ? draft.receipt : undefined;
		const paused = Boolean(await pausedAt(row.receipt.confirmationSource!.id));
		if (!saved && !resumeMissing) continue;
		const call = row.receipt;
		const result = await runEditorTool<T | string>({
			...call,
			input,
			execute: async () => {
				throw Error("本次只核对原有确认。");
			},
			reconcile: async () =>
				saved ? { result: "success", value: saved } : undefined,
			resumeAfterReconcile:
				resumeMissing &&
				(() =>
					resumeMissing({ projectId, input, operationId: row.operationId, name: call.name, paused })),
		});
		const summary =
			result.status === "completed" &&
			result.value &&
			typeof result.value !== "string"
				?  "已核对原操作，场景修订 " + result.value.revision
				: result.businessResult === "conflict" &&
					  typeof result.value === "string"
					? result.value
					: undefined;
		if (summary) {
			const { appendRunEvent } = await import("./events");
			await appendRunEvent({
				projectId,
				runId: call.runId,
				event: {
					type: "tool_finished",
					callId: call.callId,
					name: call.name,
					summary,
				},
			});
		}
	}
}

export async function lastPausedTimelineWrite({ projectId, taskId }: { projectId: string; taskId: string }) {
	const operations = (await projectOperations<StoredOperation<unknown>>(projectId)).filter((row) =>
		row.input?.storyboardId === taskId && row.receipt.confirmationSource?.id &&
		["timeline_generate", "timeline_restore", "timeline_adjust"].includes(row.receipt.name));
	const pairs = await Promise.all(operations.map(async (row) => ({ row, at: await pausedAt(row.receipt.confirmationSource!.id) })));
	return pairs.filter((pair) => pair.at).sort((a, b) => b.at! - a.at!)[0]?.row;
}

export async function editorTurnOperation({ projectId, messageId }: { projectId: string; messageId: string }) {
	const rows = await projectOperations<StoredOperation<unknown>>(projectId);
	return rows.find((row) => row.receipt.confirmationSource?.id === messageId &&
		["timeline_generate", "timeline_adjust", "timeline_restore", "timeline_rollback"].includes(row.receipt.name));
}
