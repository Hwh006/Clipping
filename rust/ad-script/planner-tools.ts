import { toolRegistry, type ToolName } from "./tool-registry";
export const plannerTools = [
	"project_get_context",
	"product_list",
	"product_lookup",
	"storyboard_get",
	"timeline_get",
] as const satisfies readonly ToolName[];
export function declarations() {
	return plannerTools.map((name) => ({ name, ...toolRegistry[name] }));
}
