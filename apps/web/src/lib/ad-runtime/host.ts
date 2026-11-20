import {
	acceptsConfirmation,
	canonical,
	inputError,
	toolRegistry,
	type ToolName,
	type BusinessResult,
	type ToolEntry,
	type ToolStatus,
} from "../../../../../rust/ad-script/tool-registry";
import { readOperation, storeOperation, projectOperations } from "./storage";

interface Identity {
	name: ToolName;
	entry: ToolEntry;
	runId: string;
	projectId: string;
	input: Record<string, unknown>;
}
interface Authorization extends Identity {
	source: { kind: "button" | "user-message"; id: string; text?: string };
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
		!acceptsConfirmation(request.name, request.entry, request.source)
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
	operationId?: string;
	confirmation?: string;
	execute: () => Promise<ToolOutcome<T>>;
	reconcile?: () => Promise<ToolOutcome<T> | undefined>;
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
	input?: Record<string, unknown>;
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
	if (tool.effect === "read") {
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
				const result = await call.reconcile?.();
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
		try {
			return await remember(completed({ call, outcome: await call.execute() }));
		} catch (error) {
			return remember(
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
	};
	if (!navigator.locks)
		return failed({ call, message: "浏览器未提供写入所需的互斥锁。" });
	const resource = String(call.input[tool.resource]);
	return navigator.locks.request("ad-operation:" + canonical(key), () =>
		navigator.locks.request(
			"ad-resource:" + canonical([tool.host, call.projectId, resource]),
			apply,
		),
	);
}

/** A remounted editor can acknowledge an existing native effect without executing one. */
export async function reconcileSavedGenerations({
	projectId,
	drafts,
}: {
	projectId: string;
	drafts: ReadonlyArray<{
		projectId: string;
		id: string;
		sceneId?: string;
		generationOperationId?: string;
		receipt?: { sceneId: string; revision: string };
	}>;
}) {
	const pending = (
		await projectOperations<StoredOperation<unknown>>(projectId)
	).filter(
		(row) =>
			row.receipt.name === "timeline_generate" &&
			(row.receipt.status === "unknown" || row.receipt.status === "running"),
	);
	for (const row of pending) {
		const input = row.input;
		if (!input || !row.receipt.confirmationSource) continue;
		const draft = drafts.find(
			(item) =>
				item.id === input.storyboardId &&
				item.projectId === projectId &&
				item.generationOperationId === row.operationId &&
				item.sceneId &&
				item.receipt?.sceneId === item.sceneId,
		);
		if (!draft?.receipt) continue;
		const saved = draft.receipt;
		const call = row.receipt;
		const result = await runEditorTool({
			...call,
			input,
			execute: async () => {
				throw Error("本次仅核对已有场景。");
			},
			reconcile: async () => ({ result: "success", value: saved }),
		});
		if (result.status === "completed") {
			const { appendRunEvent } = await import("./events");
			await appendRunEvent({
				projectId,
				runId: call.runId,
				event: {
					type: "tool_finished",
					callId: call.callId,
					name: call.name,
					summary: "已核对原初剪，场景修订 " + saved.revision,
				},
			});
		}
	}
}
