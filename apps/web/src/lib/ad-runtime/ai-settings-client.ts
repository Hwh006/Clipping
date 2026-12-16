import { create } from "zustand";
import type { ModelLogScope } from "./model-log";

export type AiProvider = "codex" | "deepseek";
export type DashscopeRegion = "beijing" | "singapore";
export type AiSettingsChange = {
	provider?: AiProvider;
	codexModel?: string;
	mediaModel?: string;
	reasoningEffort?: string;
	deepseekKey?: string;
	dashscopeKey?: string;
	dashscopeRegion?: DashscopeRegion;
	defaultVoice?: string | null;
};
export type AiSettings = {
	provider: AiProvider;
	revision: string;
	chatModel: string;
	mediaModel: string;
	codexModels: { id: string; label: string; efforts: string[]; bundled?: boolean }[];
	reasoningEffort: string;
	deepseekSource: "saved" | "environment" | null;
	dashscopeSource: "saved" | "environment" | null;
	dashscopeRegion: DashscopeRegion;
	defaultVoice: string | null;
};

export const aiProviderLabel = {
	codex: "Codex",
	deepseek: "DeepSeek",
} as const;
export const AI_SETTINGS_EVENT = "opencut-ai-settings-change";
export const AI_PROVIDER_EVENT = "opencut-ai-provider-switch";
export const AI_SETTINGS_STORAGE = "opencut-ai-settings-revision";

export const useAiSettings = create<{
	settings?: AiSettings;
	open: boolean;
	switchToDeepSeek: boolean;
}>()(() => ({ open: false, switchToDeepSeek: false }));

export function openAiSettings(switchToDeepSeek = false) {
	useAiSettings.setState({ open: true, switchToDeepSeek });
}

export async function loadAiSettings() {
	const previous = useAiSettings.getState().settings;
	const response = await fetch("/api/ai-settings", { cache: "no-store" });
	const result = await response.json();
	if (!response.ok) throw new Error(result.error || "无法读取 AI 服务设置。");
	const settings: AiSettings = result;
	if (useAiSettings.getState().settings === previous)
		useAiSettings.setState({ settings });
	return settings;
}

export async function aiSettingsCommand<T>({
	input,
	headers,
	signal,
}: {
	input: object;
	headers?: Record<string, string>;
	signal?: AbortSignal;
}): Promise<T> {
	const response = await fetch("/api/ai-settings", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(input),
		signal,
	});
	const result = await response.json();
	if (response.status === 409) await loadAiSettings().catch(() => {});
	if (!response.ok) throw new Error(result.error || "AI 服务操作失败。");
	return result;
}

export async function saveAiSettings(input: AiSettingsChange) {
	const previous =
		useAiSettings.getState().settings ?? (await loadAiSettings());
	const settings = await aiSettingsCommand<AiSettings>({
		input: { action: "save", ...input, revision: previous.revision },
	});
	useAiSettings.setState({ settings });
	try {
		localStorage.setItem(AI_SETTINGS_STORAGE, settings.revision);
	} catch {
		// The current tab can still update if browser storage is unavailable.
	}
	notifyAiSettingsChange(previous.provider !== settings.provider);
	return settings;
}

export function notifyAiSettingsChange(switched: boolean) {
	window.dispatchEvent(new Event(AI_SETTINGS_EVENT));
	if (switched) window.dispatchEvent(new Event(AI_PROVIDER_EVENT));
}

const operations = new WeakMap<
	AbortSignal,
	{ operationId: string; revision?: string; pending?: Promise<{ token: string }> }
>();
const logs = new WeakMap<AbortSignal, Omit<ModelLogScope, "node" | "segmentId">>();

export function bindModelLog(signal: AbortSignal, scope: Omit<ModelLogScope, "node" | "segmentId">) {
	logs.set(signal, scope);
}

export function bindAiOperation({ signal, operationId = crypto.randomUUID() }: { signal: AbortSignal; operationId?: string }) {
	operations.set(signal, {
		operationId,
		revision: useAiSettings.getState().settings?.revision,
	});
}

export async function aiRequestHeaders(
	signal?: AbortSignal,
): Promise<Record<string, string>> {
	const result: Record<string, string> = { "Content-Type": "application/json" };
	const log = signal ? logs.get(signal) : undefined;
	if (log) {
		result["x-opencut-log-project"] = log.projectId;
		result["x-opencut-log-run"] = log.runId;
		if (log.taskId) result["x-opencut-log-task"] = log.taskId;
	}
	const operation = signal ? operations.get(signal) : undefined;
	const revision = operation
		? operation.revision
		: useAiSettings.getState().settings?.revision;
	const expected: Record<string, string> = revision
		? { "x-opencut-ai-revision": revision }
		: {};
	if (!operation) return { ...result, ...expected };
	operation.pending ??= aiSettingsCommand({
		input: { action: "operation", operationId: operation.operationId },
		headers: expected,
		signal,
	});
	const { token } = await operation.pending;
	return { ...result, "x-opencut-ai-operation": token };
}
