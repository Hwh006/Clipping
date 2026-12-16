import { InMemoryCredentialStore, type Api, type Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { deepseekResponseLimit, deepseekThinking } from "../../../../../../rust/ad-script/codex-model.mjs";
import { localAiSettings, type AiRoute } from "../ai-settings-server";
import { createCodexPiModel } from "./codex-provider";
import type { ModelTrace } from "../model-log";
import { requestMetrics } from "./session";

export type PiModelResolution =
	| { status: "ready"; modelRuntime: ModelRuntime; model: Model<Api> }
	| { status: "unavailable"; provider: AiRoute["provider"]; reason: string };

const provider = "deepseek";
const chatEndpoint = "https://api.deepseek.com/chat/completions";

/** Build a model runtime for this operation without loading user Pi model or auth files. */
export async function createDeepSeekPiModel({
	modelId,
	key,
	reasoningEffort,
	request = globalThis.fetch,
}: {
	modelId: string;
	key: string;
	reasoningEffort?: AiRoute["reasoningEffort"];
	request?: typeof fetch;
}) {
	const credentials = new InMemoryCredentialStore();
	await credentials.modify(provider, async () => ({ type: "api_key", key }));
	const modelRuntime = await ModelRuntime.create({
		credentials,
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const model = modelRuntime.getModel(provider, modelId);
	if (!model || model.api !== "openai-completions" || !model.input.includes("image")) {
		throw new Error("当前 DeepSeek 模型未配置可用于查片的 Pi 图像通道。");
	}
	const thinking = deepseekThinking(reasoningEffort);
	const maxTokens = deepseekResponseLimit(thinking);
	modelRuntime.registerProvider(provider, {
		api: "openai-completions",
		streamSimple: (selected, context, options) => streamSimple(
			{ ...selected, api: "openai-completions" },
			context,
			{
				...options,
				// Pi session retry policy accounts for a new attempt above the transport.
				maxRetries: 0,
				// The native DeepSeek adapter also replays reasoning_content with tool calls.
				reasoning: thinking.reasoning_effort,
				maxTokens: Math.min(options?.maxTokens ?? maxTokens, maxTokens),
				fetch: Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
					const url = input instanceof Request ? input.url : String(input);
					if (url !== chatEndpoint) throw new Error("DeepSeek 模型端点不符合工作台配置。");
					const metrics = requestMetrics(context.messages);
					if (metrics && typeof init?.body === "string") {
						// Count the provider envelope separately from attached pixels.
						metrics.serializedChars = init.body.replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, "").length;
					}
					const response = await request(input, { ...init, redirect: "error" });
					if (response.ok) return response;
					await response.body?.cancel().catch(() => {});
					return new Response(null, { status: response.status });
				}, { preconnect: "preconnect" in request && typeof request.preconnect === "function"
					? request.preconnect.bind(request) : () => undefined }),
			},
		),
	});
	return { modelRuntime, model };
}

/** Resolve only the model and credential pinned to the accepted workbench operation. */
export async function resolvePiModel(route: AiRoute, options: { requireActiveTool?: boolean; trace?: ModelTrace } = {}): Promise<PiModelResolution> {
	const unavailable = (reason: string): PiModelResolution => ({
		status: "unavailable", provider: route.provider, reason,
	});
	if (route.provider === "codex") {
		try {
			return { status: "ready", ...await createCodexPiModel({ route: { ...route, provider: "codex" }, ...options }) };
		} catch {
			return unavailable("无法启动 Codex CLI 的工作台工具回合。");
		}
	}
	if (!route.chatModel || !route.credentialRef) {
		return unavailable("本次操作缺少已受理的 DeepSeek 模型或凭据。");
	}
	let key: string;
	try {
		({ key } = await localAiSettings().deepseekCredential(route.credentialRef));
	} catch {
		return unavailable("无法读取本次操作受理的 DeepSeek 凭据。");
	}
	if (!key) return unavailable("本次操作受理的 DeepSeek 凭据不可用。");
	try {
		return { status: "ready", ...await createDeepSeekPiModel({
			modelId: route.chatModel, key, reasoningEffort: route.reasoningEffort,
		}) };
	} catch {
		return unavailable("当前 DeepSeek 模型未配置可用于查片的 Pi 图像通道。");
	}
}
