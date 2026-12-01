import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import { queryBusinessContextSchema } from "@/lib/ad-runtime/query-rewrite-schema";
import {
	intentOutputSchema,
	intentSystemPrompt,
	parseIntentPlan,
} from "../../../../../../../rust/ad-script/intent-recognition";

export const runtime = "nodejs";

const inputSchema = z.object({
	original_query: z.string().min(1).max(66000),
	rewritten_query: z.string().min(1).max(22000),
	business_context: queryBusinessContextSchema,
});

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const input = inputSchema.parse(await readJson(request));
		const route = await localAiSettings().aiRouteForRequest(request);
		const { current_project, open_project } = input.business_context;
		const raw = await runModel({
			systemPrompt: intentSystemPrompt,
			prompt: JSON.stringify(input),
			outputSchema: intentOutputSchema,
			signal: request.signal,
			route,
			trace: modelTraceForRequest(request, {
				projectId: (current_project ?? open_project)?.projectId,
				node: "N0 意图识别",
			}),
		});
		return Response.json(parseIntentPlan(raw, input.original_query), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (cause) {
		return Response.json({
			error: cause instanceof Error ? cause.message : "未能完成意图识别。",
		}, { status: 422 });
	}
}
