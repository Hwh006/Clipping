import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import { readJson, rejectsRemoteRequest, runModel } from "@/lib/ad-runtime/model-server";
import { rollingSkillPrompt } from "@/lib/ad-runtime/skills-server";
import { planRequest, readCurrentPlan } from "../../../../../../../rust/ad-script/rolling-plan";

export const runtime = "nodejs";

const id = z.string().min(1).max(200);
const range = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() });
const inputSchema = z.object({
	projectId: id, taskId: id, segmentId: id, revision: z.number().int().positive(),
	pictureScope: z.object({ range, segmentId: id.optional(), replace: z.boolean() }).optional(),
	cursor: z.number().int().nonnegative(), copy: z.object({
		text: z.string().min(1).max(20000), skuId: id, revision: z.number().int().nonnegative(),
		source: z.enum(["user", "compose", "optimize"]), retain: z.array(z.string()),
		visualNeeds: z.array(z.object({ line: z.string(), requirement: z.string(), clipId: z.string(), range: range.optional() })).optional(),
	}),
	instruction: z.string().max(22000), completed: z.array(z.object({
		id, range, timeline: z.object({ startSec: z.number(), endSec: z.number(), basis: z.enum(["estimated", "audio-aligned"]) }),
		pictures: z.array(z.object({ description: z.string(), assetId: id, publishedRunId: id, sourceIn: z.number(), sourceOut: z.number() })),
	})), constraints: z.unknown(), feedback: z.unknown(),
});

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const input = inputSchema.parse(await readJson(request));
		const { projectId, taskId, segmentId } = input;
		const output = await runModel({
			...planRequest(input, rollingSkillPrompt), signal: request.signal,
			route: await localAiSettings().aiRouteForRequest(request),
			trace: modelTraceForRequest(request, { projectId, taskId, segmentId, node: "剪辑 Agent · 当前段计划" }),
		});
		return Response.json(readCurrentPlan(input, output));
	} catch (cause) {
		return Response.json({ error: cause instanceof Error ? cause.message : "当前段规划失败。" }, { status: 422 });
	}
}
