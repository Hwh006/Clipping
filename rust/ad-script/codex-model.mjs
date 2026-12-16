export const codexModel = "gpt-5.6-sol";

const codexEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
export const deepseekEfforts = ["off", "low", "high", "max"];

/** @param {unknown} id @returns {id is string} */
export function isCodexModelId(id) {
	return typeof id === "string" && /^gpt-[a-z0-9][a-z0-9._-]{0,94}$/.test(id);
}

/** @param {string} [effort] */
export function codexEffortArgs(effort = "default") {
	if (effort === "default") return [];
	if (!codexEfforts.includes(effort)) throw new Error("Codex 思考强度无效。");
	return ["-c", 'model_reasoning_effort="' + effort + '"'];
}

/**
 * @param {string} [effort]
 * @returns {{thinking: {type: "enabled" | "disabled"}, reasoning_effort?: "low" | "high" | "max"}}
 */
export function deepseekThinking(effort = "off") {
	if (effort === "off") return { thinking: { type: "disabled" } };
	if (effort !== "low" && effort !== "high" && effort !== "max")
		throw new Error("DeepSeek 思考强度无效。");
	return { thinking: { type: "enabled" }, reasoning_effort: effort };
}

/** @param {ReturnType<typeof deepseekThinking>} thinking */
export function deepseekResponseLimit(thinking) {
	return thinking.thinking.type === "enabled" ? 32768 : 8192;
}

/** @param {string} id */
export function codexModelLabel(id) {
	return id.replace(/^gpt-/, "").split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

// One model handles both chat and image evidence. Never publish prompts,
// private model entries or other CLI configuration to the workbench.
export function codexModelChoices(catalog, current = codexModel, bundled = null) {
	const choices = new Map();
	function add(entry, fromBundle) {
		const id = entry?.slug;
		if (!isCodexModelId(id) || choices.has(id) || entry.visibility !== "list") return;
		if (!Array.isArray(entry.input_modalities) || !entry.input_modalities.includes("image")) return;
		const levels = Array.isArray(entry.supported_reasoning_levels) ? entry.supported_reasoning_levels : [];
		const efforts = ["default", ...codexEfforts.filter(effort => levels.some(level => level?.effort === effort))];
		choices.set(id, { id, label: codexModelLabel(id), efforts, ...(fromBundle && { bundled: true }) });
	}
	// The account catalog takes precedence, including its per-model effort limits.
	if (Array.isArray(catalog?.models)) for (const entry of catalog.models) add(entry, false);
	if (Array.isArray(bundled?.models)) for (const entry of bundled.models) add(entry, true);
	// Keep the active preference readable during an offline restart.
	if (!choices.has(current))
		choices.set(current, { id: current, label: codexModelLabel(current), efforts: ["default"] });
	return [...choices.values()];
}

export function modelPreferences(saved, provider) {
	if (provider === "deepseek")
		return { reasoningEffort: saved.deepseekEffort ?? "off" };
	return {
		codexModel: isCodexModelId(saved.codexModel) ? saved.codexModel : codexModel,
		reasoningEffort: saved.codexEffort ?? "default",
	};
}

// Preserve a provider's own preference when switching. A newly selected
// model may have a smaller set of efforts than the previously active one.
export function updateModelPreferences(saved, provider, change, choices) {
	const { codexModel: selected, reasoningEffort } = change;
	if (provider === "deepseek") {
		if (selected !== undefined || !deepseekEfforts.includes(reasoningEffort))
			throw new Error("请选择 DeepSeek 支持的思考强度。");
		return { deepseekEffort: reasoningEffort };
	}
	const current = modelPreferences(saved, "codex");
	const model = choices.find(item => item.id === (selected === undefined ? current.codexModel : selected));
	if (!model) throw new Error("所选模型不在本机 Codex 的可用列表中，请刷新后重试。");
	if (reasoningEffort !== undefined && !model.efforts.includes(reasoningEffort))
		throw new Error("所选 Codex 模型不支持此思考强度。");
	return {
		codexModel: model.id,
		codexEffort: reasoningEffort ?? (model.efforts.includes(current.reasoningEffort) ? current.reasoningEffort : "default"),
	};
}
