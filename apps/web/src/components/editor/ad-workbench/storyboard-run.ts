import { appendRunEvent } from "@/lib/ad-runtime/events";
import { runEditorTool } from "@/lib/ad-runtime/host";

export async function storyboardStep<T>({
	config,
	perform,
}: {
	config: {
		name: "clip_search" | "storyboard_draft" | "storyboard_save";
		projectId: string;
		runId: string;
		callId: string;
		input: Record<string, unknown>;
		operationId?: string;
		reconcile?: () => Promise<T | undefined>;
	};
	perform: () => Promise<T>;
}) {
	const { name, projectId, runId, callId } = config;
	await appendRunEvent({
		projectId,
		runId,
		event: { type: "tool_started", name, callId, summary: "开始执行" },
	});
	const result = await runEditorTool({
		...config,
		entry: "chat",
		input: { ...config.input, projectId },
		execute: async () => ({ result: "success", value: await perform() }),
		reconcile:
			config.reconcile &&
			(async () => {
				const value = await config.reconcile!();
				return value === undefined
					? undefined
					: { result: "success" as const, value };
			}),
	});
	await appendRunEvent({
		projectId,
		runId,
		event: {
			type: "tool_finished",
			name,
			callId,
			summary:
				result.status === "completed"
					? "已完成"
					: (result.message ?? result.status),
		},
	});
	if (result.status !== "completed" || result.value === null)
		throw new Error(result.message || "工作台工具未完成：" + name);
	return result.value;
}
