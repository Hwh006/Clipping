import { fixedChatPlan } from "./chat";
import { inputError, toolRegistry, type ToolName } from "./tool-registry";

export const plannerTools = [
	"project_get_context",
	"product_list",
	"product_lookup",
	"storyboard_get",
	"timeline_get",
	"asset_list",
	"asset_get",
] as const satisfies readonly ToolName[];

const phaseTools = {
	conversation: plannerTools,
	answer: [],
	segment_search: ["clip_search", "get_frames"],
} as const satisfies Record<string, readonly ToolName[]>;
export type PlannerPhase = keyof typeof phaseTools;

export function dialoguePhase(message: string): "answer" | "conversation" {
	const action = fixedChatPlan(message)?.action;
	return action === "export_guide" || action === "unsupported"
		? "answer"
		: "conversation";
}

export function plannerToolAllowed(phase: PlannerPhase, name: ToolName) {
	return phaseTools[phase].some((allowed) => allowed === name);
}

export function plannerToolError({
	phase,
	name,
	projectId,
	input,
}: {
	phase: PlannerPhase;
	name: ToolName;
	projectId: string;
	input: Record<string, unknown>;
}) {
	if (!plannerToolAllowed(phase, name)) return "此运行阶段未开放该工具。";
	return inputError(name, "chat", projectId, input);
}

export function declarations(phase: PlannerPhase = "conversation") {
	return phaseTools[phase].map((name) => {
		const tool = toolRegistry[name];
		if (phase === "segment_search" && name === "clip_search") {
			const fields = { projectId: "string" as const };
			return {
				name,
				...tool,
				fields,
				inputSchema: {
					...tool.inputSchema,
					required: ["projectId"],
					properties: {
						projectId: { type: fields.projectId },
						terms: { type: "array", items: { type: "string" } },
						tags: { type: "array", items: { type: "string" } },
					},
				},
			};
		}
		return { name, ...tool };
	});
}
