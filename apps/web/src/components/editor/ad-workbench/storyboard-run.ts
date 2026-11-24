import { runEditorTool } from "@/lib/ad-runtime/host";

export async function storyboardStep<T>({
	config,
	perform,
}: {
	config: {
		name:
			| "clip_search"
			| "select_shot"
			| "storyboard_draft"
			| "storyboard_amend"
			| "storyboard_save";
		projectId: string;
		runId: string;
		traceId?: string;
		callId: string;
		input: Record<string, unknown>;
		operationId?: string;
		reconcile?: () => Promise<T | undefined>;
	};
	perform: () => Promise<T>;
}) {
	const { name, projectId, runId, traceId = runId } = config;
	const result = await runEditorTool({
		...config,
		traceId,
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
	if (result.status !== "completed" || result.value === null)
		throw new Error(result.message || "工作台工具未完成：" + name);
	return result.value;
}
