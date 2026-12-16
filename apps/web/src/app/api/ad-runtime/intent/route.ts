import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import { skillRegistry } from "@/lib/ad-runtime/skills-server";
import { runRequestSkill } from "../../../../../../../rust/ad-script/request-skill";
import { queryBusinessContextSchema } from "@/lib/ad-runtime/query-rewrite-schema";
import { parseIntentPlan } from "../../../../../../../rust/ad-script/intent-recognition";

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
		const context = {
			prompt: JSON.stringify(input),
			signal: request.signal,
			route,
			trace: modelTraceForRequest(request, {
				projectId: (current_project ?? open_project)?.projectId,
				runId: input.business_context.source_message_id,
				node: "N0 意图识别",
			}),
		};
		const raw = await runRequestSkill("intent-recognition", skillRegistry(), request.signal,
			(options) => runModel({ ...context, ...options }));
		return Response.json(parseIntentPlan(raw, input.original_query), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (cause) {
		return Response.json({
			error: cause instanceof Error ? cause.message : "未能完成意图识别。",
		}, { status: 422 });
	}
}
