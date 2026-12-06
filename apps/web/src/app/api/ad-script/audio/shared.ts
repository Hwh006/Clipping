import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { rejectsRemoteRequest } from "@/lib/ad-runtime/model-server";
import { SpeechServiceError } from "../../../../../../../rust/ad-script/audio/dashscope";

export function audioJson(data: unknown, status = 200) {
	return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function audioResponse(
	request: Request,
	handler: (credential: Awaited<ReturnType<ReturnType<typeof localAiSettings>["dashscopeCredential"]>>) => Response | Promise<Response>,
	requiresService = true,
) {
	if (rejectsRemoteRequest(request)) return audioJson({ error: "仅支持本机工作台调用。" }, 403);
	try {
		const credential = await localAiSettings().dashscopeCredential();
		if (requiresService && !credential.key) {
			return audioJson({ code: "NOT_CONFIGURED", error: "请先在 AI 服务设置中配置百炼 API Key。" }, 422);
		}
		return await handler(credential);
	} catch (error) {
		if (error instanceof SpeechServiceError) {
			return audioJson({ code: error.code, error: error.message }, error.status);
		}
		return audioJson({ code: "AUDIO_FAILED", error: "工作台无法处理该音频请求。" }, 500);
	}
}
