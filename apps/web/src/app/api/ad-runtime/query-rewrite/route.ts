import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import { skillRegistry } from "@/lib/ad-runtime/skills-server";
import { runRequestSkill } from "../../../../../../../rust/ad-script/request-skill";
import { queryRewriteInputSchema } from "@/lib/ad-runtime/query-rewrite-schema";
import { parseQueryRewrite } from "../../../../../../../rust/ad-script/query-rewrite";

export const runtime = "nodejs";

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const input = queryRewriteInputSchema.parse(await readJson(request));
		const route = await localAiSettings().aiRouteForRequest(request);
		const { current_project, open_project } = input.business_context;
		const context = {
			prompt: JSON.stringify(input),
			signal: request.signal,
			route,
			trace: modelTraceForRequest(request, {
				projectId: (current_project ?? open_project)?.projectId,
				runId: input.business_context.source_message_id,
				node: "N0 请求改写",
			}),
		};
		const raw = await runRequestSkill("query-rewrite", skillRegistry(), request.signal,
			(options) => runModel({ ...context, ...options }));
		return Response.json(parseQueryRewrite(raw, input.query), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (cause) {
		return Response.json({ error: cause instanceof Error ? cause.message : "未能改写 Query。" }, { status: 422 });
	}
}
