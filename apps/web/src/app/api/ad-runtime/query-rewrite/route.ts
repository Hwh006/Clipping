import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import { queryRewriteInputSchema } from "@/lib/ad-runtime/query-rewrite-schema";
import {
	parseQueryRewrite,
	queryRewriteOutputSchema,
	queryRewriteSystemPrompt,
} from "../../../../../../../rust/ad-script/query-rewrite";

export const runtime = "nodejs";

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const input = queryRewriteInputSchema.parse(await readJson(request));
		const route = await localAiSettings().aiRouteForRequest(request);
		const { current_project, open_project } = input.business_context;
		const raw = await runModel({
			systemPrompt: queryRewriteSystemPrompt,
			prompt: JSON.stringify(input),
			outputSchema: queryRewriteOutputSchema,
			signal: request.signal,
			route,
			trace: modelTraceForRequest(request, {
				projectId: (current_project ?? open_project)?.projectId,
				runId: input.business_context.source_message_id,
				node: "N0 请求改写",
			}),
		});
		return Response.json(parseQueryRewrite(raw, input.query), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (cause) {
		return Response.json({ error: cause instanceof Error ? cause.message : "未能改写 Query。" }, { status: 422 });
	}
}
