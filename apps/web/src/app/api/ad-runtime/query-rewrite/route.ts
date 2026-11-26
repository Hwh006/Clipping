import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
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
		const raw = await runModel({
			systemPrompt: queryRewriteSystemPrompt,
			prompt: JSON.stringify(input),
			outputSchema: queryRewriteOutputSchema,
			signal: request.signal,
			route,
		});
		return Response.json(parseQueryRewrite(raw, input.query), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (cause) {
		return Response.json({ error: cause instanceof Error ? cause.message : "未能改写 Query。" }, { status: 422 });
	}
}
