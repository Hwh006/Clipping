import { bindAiOperation } from "@/lib/ad-runtime/ai-settings-client";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import { piProductionTimeoutMs } from "@/lib/ad-runtime/pi-workbench-contract";
import type { PiWorkbenchReply, PiWorkbenchRequest } from "@/lib/ad-runtime/pi-workbench-contract";

import { readSemanticRun } from "./semantic-ledger";
import { legacyPiStage } from "../../../../../../rust/ad-script/pi-recovery";

const toolStage = {
	adopt_manuscript: "manuscript",
	analyze_manuscript: "analysis",
	select_semantic_segment: "selection",
	assemble_timeline: "assembly",
	timeline_generate: "generate",
} as const;

type Tool = keyof typeof toolStage;
type Stage = (typeof toolStage)[Tool];
const timeoutMessage = `本次制作已达到 ${piProductionTimeoutMs / 60_000} 分钟上限。已保存的进度可继续。`;

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((callback) => { resolve = callback; });
	return { promise, resolve };
}

export type ProductionGate = <T>(
	tool: Tool,
	run: () => Promise<T>,
	describe: (value: T) => unknown,
) => Promise<T>;

type Action = { tool: Tool; execute(): Promise<unknown> };
type Outcome<T> = { result: T } | { error: unknown };

/** The editor owns checkpointing and writes. Only the matching SDK request releases each step. */
export async function runPiProduction<T>({
	context,
	resuming,
	initialStage,
	message,
	signal,
	process,
	validate,
	readContext,
	onQueued,
}: {
	context: PiWorkbenchRequest["context"] & { projectId: string };
	initialStage: Stage;
	resuming: boolean;
	message: string;
	signal: AbortSignal;
	validate?: () => Promise<void>;
	readContext?: () => Promise<unknown>;
	onQueued?: (reason: string) => void;
	process: (gate: ProductionGate, signal: AbortSignal) => Promise<T>;
}) {
	const previous = await readSemanticRun({ projectId: context.projectId, operationId: context.runId });
	if (legacyPiStage(previous, context) !== initialStage)
		throw new Error("旧制作工具需要同一任务、操作和阶段的已保存记录。");
	await validate?.();
	const stop = new AbortController();
	const deadline = AbortSignal.timeout(piProductionTimeoutMs);
	const workSignal = AbortSignal.any([signal, stop.signal, deadline]);
	bindAiOperation({ signal: workSignal, operationId: context.runId });
	let next = deferred<Action | undefined>();
	let finished: Outcome<T> | undefined;
	let work: Promise<void> | undefined;
	const onAbort = () => next.resolve(undefined);
	workSignal.addEventListener("abort", onAbort);
	const gate: ProductionGate = (tool, run, describe) => {
		workSignal.throwIfAborted();
		return new Promise((resolve, reject) => {
			const cancelled = () => reject(workSignal.reason);
			workSignal.addEventListener("abort", cancelled, { once: true });
			next.resolve({
				tool,
				async execute() {
					try {
						workSignal.throwIfAborted();
						const value = await run();
						resolve(value);
						return describe(value);
					} catch (error) {
						reject(error);
						throw error;
					} finally {
						workSignal.removeEventListener("abort", cancelled);
					}
				},
			});
		});
	};
	try {
		const bridge = await runPiWorkbench({
			kind: "production",
			resuming: resuming || Boolean(previous?.arrangement || previous?.prepared),
			context,
			initialStage,
			message,
			signal: workSignal,
			onQueued,
			onAccepted() {
				work = process(gate, workSignal)
					.then((result) => { finished = { result }; }, (error) => { finished = { error }; })
					.finally(() => next.resolve(undefined));
			},
			async execute(command): Promise<PiWorkbenchReply> {
				if (command.name === "production_get_context" && command.stage === "manuscript" && readContext) {
					await validate?.();
					return { status: "completed", value: await readContext() };
				}
				const action = await next.promise;
				workSignal.throwIfAborted();
				await validate?.();
				if (!action)
					return { status: "waiting", value: finished && "result" in finished ? finished.result : "制作已停止。" };
				if (action.tool !== command.name || toolStage[action.tool] !== command.stage)
					return { status: "retryable", value: "当前宿主步骤只接受 " + action.tool };
				next = deferred<Action | undefined>();
				const value = await action.execute();
				const following = await next.promise;
				workSignal.throwIfAborted();
				await validate?.();
				if (finished && "error" in finished) throw finished.error;
				const nextStage = following ? toolStage[following.tool] : "delivered";
				if (!following && action.tool !== "timeline_generate")
					return { status: "waiting", value: finished && "result" in finished ? finished.result : value };
				return {
					status: "completed",
					value,
					...(nextStage !== "manuscript" && { nextStage }),
				};
			},
		});
		if (!bridge || bridge.type === "fallback") return bridge;
		if (finished && "error" in finished) throw finished.error;
		if (finished && "result" in finished) return { type: "processed" as const, result: finished.result };
		if (bridge.reason === "timeout") throw new Error(timeoutMessage);
		throw new Error("Pi 制作运行已停止（" + bridge.reason + "）。已核对的进度可继续。");
	} catch (error) {
		if (deadline.aborted && !signal.aborted)
			throw new Error(timeoutMessage);
		throw error;
	} finally {
		stop.abort(new Error("Pi 制作会话已结束。"));
		await work;
		workSignal.removeEventListener("abort", onAbort);
	}
}
