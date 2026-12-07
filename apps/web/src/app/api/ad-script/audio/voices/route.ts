import { audioJson, audioResponse } from "../shared";
import { QWEN_REALTIME_VOICES } from "../../../../../../../../rust/ad-script/audio/voices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
	return audioResponse(request, ({ key }) => audioJson({
		voices: QWEN_REALTIME_VOICES,
		configured: Boolean(key),
		...(!key ? { unavailableReason: "请在 AI 服务设置中配置百炼 API Key。" } : {}),
	}), false);
}
