import type { Module } from "node:module";
import { resolve } from "node:path";
import { repositoryRoot } from "./skills-server";
import type { AiProvider, AiSettings, AiSettingsChange, DashscopeRegion } from "./ai-settings-client";

export { codexModel } from "../../../../../rust/ad-script/codex-model.mjs";

export type AiRoute = {
	provider: AiProvider;
	revision: string;
	chatModel?: string;
	mediaModel: string;
	reasoningEffort?: string;
	mediaReasoningEffort?: string;
	legacyMedia: boolean;
	credentialRef?: string;
};

type LocalSettings = {
	aiRouteForRequest(request: Request): Promise<AiRoute>;
	readAiSettings(): Promise<AiSettings>;
	beginAiOperation(request: Request, operationId?: string): Promise<{ token: string }>;
	updateAiSettings(
		input: AiSettingsChange & { revision?: string },
		signal: AbortSignal,
	): Promise<AiSettings>;
	deepseekCredential(credentialRef?: string): Promise<{ key: string }>;
	dashscopeCredential(): Promise<{ key: string; source: AiSettings["dashscopeSource"]; region: DashscopeRegion }>;
	codexLoginStatus(): Promise<
		"ready" | "signed-out" | "missing" | "unavailable"
	>;
	deepseekBase: string;
	deepseekError(status: number): string;
};

export function localAiSettings(): LocalSettings {
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	return nodeModule.createRequire(resolve(repositoryRoot(), "package.json"))(
		"./script/ad-runtime/ai-settings.mjs",
	);
}
