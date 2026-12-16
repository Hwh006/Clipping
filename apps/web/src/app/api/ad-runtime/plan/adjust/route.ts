import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import { rollingSkillPrompt } from "@/lib/ad-runtime/skills-server";
import { adjustmentPlanRequest } from "../../../../../../../../rust/ad-script/rolling-adjustment";

export const runtime = "nodejs";
const field = z.string().trim().min(1);
const response = z.object({ goal: field, tasks: z.array(field).min(1), acceptance: z.array(field).min(1) });

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const { projectId, taskId, ...data } = z.object({
			projectId: field, taskId: field, manuscript: z.string().max(20000).optional(),
			instruction: field, scope: z.unknown(), timeline: z.unknown(), feedback: z.string().optional(),
		}).parse(await readJson(request));
		const output = await runModel({
			...adjustmentPlanRequest(data, rollingSkillPrompt), signal: request.signal,
			route: await localAiSettings().aiRouteForRequest(request),
			trace: modelTraceForRequest(request, { projectId, taskId, node: "剪辑 Agent · 调整计划" }),
		});
		return Response.json(response.parse(output));
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "调整计划不可用。" }, { status: 422 });
	}
}
