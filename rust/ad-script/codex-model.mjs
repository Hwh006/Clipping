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

// Both chat review and footage selection can receive image evidence. Never
// publish prompts, private entries or other CLI configuration to the workbench.
export function codexModelChoices(catalog, current = codexModel, bundled = null, media = current) {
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
	// Keep both saved preferences readable during an offline restart.
	for (const id of [current, media]) {
		if (!choices.has(id) && isCodexModelId(id))
			choices.set(id, { id, label: codexModelLabel(id), efforts: ["default"] });
	}
	return [...choices.values()];
}

export function modelPreferences(saved, provider) {
	if (provider === "deepseek")
		return { reasoningEffort: saved.deepseekEffort ?? "off" };
	const chat = isCodexModelId(saved.codexModel) ? saved.codexModel : codexModel;
	// Before independent selection, a saved Codex model applied to both roles.
	const media = isCodexModelId(saved.codexMediaModel) ? saved.codexMediaModel : chat;
	return {
		codexModel: chat,
		mediaModel: media,
		reasoningEffort: saved.codexEffort ?? "default",
		mediaReasoningEffort: media !== chat ? saved.codexMediaEffort ?? "default" : undefined,
	};
}

/**
 * @template {{mediaModel: string, reasoningEffort?: string, mediaReasoningEffort?: string}} T
 * @param {T} route
 */
export function mediaRoute(route) {
	return { ...route, chatModel: route.mediaModel, reasoningEffort: route.mediaReasoningEffort ?? route.reasoningEffort };
}

// Preserve a provider's own preference when switching. A newly selected
// model may have a smaller set of efforts than the previously active one.
export function updateModelPreferences(saved, provider, change, choices) {
	const { codexModel: selected, mediaModel, reasoningEffort } = change;
	if (provider === "deepseek") {
		if (selected !== undefined || mediaModel !== undefined || !deepseekEfforts.includes(reasoningEffort))
			throw new Error("请选择 DeepSeek 支持的思考强度。");
		return { deepseekEffort: reasoningEffort };
	}
	const current = modelPreferences(saved, "codex");
	const model = choices.find(item => item.id === (selected === undefined ? current.codexModel : selected));
	const media = choices.find(item => item.id === (mediaModel === undefined ? current.mediaModel : mediaModel));
	if (!model || !media) throw new Error("所选模型不在本机 Codex 的可用列表中，请刷新后重试。");
	if (reasoningEffort !== undefined && !model.efforts.includes(reasoningEffort))
		throw new Error("所选 Codex 模型不支持此思考强度。");
	const codexEffort = reasoningEffort ?? (
		model.id === current.codexModel || model.efforts.includes(current.reasoningEffort) ? current.reasoningEffort : "default"
	);
	return {
		codexModel: model.id,
		codexEffort,
		codexMediaModel: media.id,
		codexMediaEffort: media.efforts.includes(codexEffort) ? codexEffort : "default",
	};
}
