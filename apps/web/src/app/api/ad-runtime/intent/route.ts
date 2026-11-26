import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import {
	intentOutputSchema,
	intentSystemPrompt,
	parseIntentRecognition,
} from "../../../../../../../rust/ad-script/intent-recognition";

export const runtime = "nodejs";

const inputSchema = z.object({
	current_message: z.string().min(1).max(22000),
	conversation_history: z.array(z.object({
		role: z.enum(["user", "assistant"]),
		text: z.string().max(22000),
	})).max(8),
	pending_question: z.string().max(2000).nullable(),
});

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const input = inputSchema.parse(await readJson(request));
		const route = await localAiSettings().aiRouteForRequest(request);
		const raw = await runModel({
			systemPrompt: intentSystemPrompt,
			prompt: JSON.stringify(input),
			outputSchema: intentOutputSchema,
			signal: request.signal,
			route,
		});
		return Response.json(parseIntentRecognition(raw, input.current_message), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (cause) {
		return Response.json({
			error: cause instanceof Error ? cause.message : "未能完成意图识别。",
		}, { status: 422 });
	}
}
