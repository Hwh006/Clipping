import { z } from "zod";
import { readJson } from "@/lib/ad-runtime/model-server";
import { audioJson, audioResponse } from "../shared";
import { maxNarrationTextLength, synthesizeNarration } from "../../../../../../../../rust/ad-script/audio/dashscope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const payload = z.object({
	text: z.string().max(maxNarrationTextLength).refine((value) => Boolean(value.trim())),
	voice: z.string().min(1).max(64),
});

export function POST(request: Request) {
	return audioResponse(request, async ({ key, region }) => {
		if (!request.headers.get("content-type")?.startsWith("application/json")) {
			return audioJson({ error: "请发送有效的配音请求。" }, 415);
		}
		const parsed = payload.safeParse(await readJson(request).catch(() => null));
		if (!parsed.success) return audioJson({ error: "请提供有效的音色和 1 至 20000 字的配音文案。" }, 422);
		const { wav, durationSeconds } = await synthesizeNarration({
			...parsed.data, apiKey: key, region, signal: request.signal,
		});
		return new Response(wav, {
			headers: {
				"Content-Type": "audio/wav",
				"Cache-Control": "no-store",
				"X-Audio-Duration": String(durationSeconds),
			},
		});
	});
}
