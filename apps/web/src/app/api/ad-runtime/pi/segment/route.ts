import { z } from "zod";
import { readJson, rejectsRemoteRequest } from "@/lib/ad-runtime/model-server";
import { selectPiSegment } from "@/lib/ad-runtime/pi/segment";
import { productionVisualMemorySchema } from "@/lib/ad-runtime/production-visual-memory";

export const runtime = "nodejs";

const segmentRequest = z.object({
	projectId: z.string().trim().min(1).max(256),
	input: z.record(z.string(), z.unknown()),
	continuingAcceptedTask: z.boolean().optional(),
	expectedSkillFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request)) return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const { projectId, input, expectedSkillFingerprint, continuingAcceptedTask } = segmentRequest.parse(await readJson(request));
		if (input.visualMemory !== undefined) {
			const memory = productionVisualMemorySchema.parse(input.visualMemory);
			if (memory.taskId !== input.productionTaskId)
				return Response.json({ error: "画面记忆与当前制作任务不符。" }, { status: 422 });
			input.visualMemory = memory;
		}
		if (process.env.OPENCUT_AD_PI_NEW_TASKS !== "1" && !continuingAcceptedTask)
			return Response.json({ error: "Pi 工作台入口未开启。" }, { status: 409 });
		return Response.json(await selectPiSegment({ request, body: input, projectId, expectedSkillFingerprint }));
	} catch (error) {
		const failure = error as Error & { status?: number; code?: string; extra?: Record<string, unknown> };
		const status = error instanceof z.ZodError ? 422 : failure.status ?? 500;
		return Response.json({
			error: status === 422 ? "查片任务参数无效。" : failure.message || "Pi 查片未能完成。",
			...(failure.code && { code: failure.code }), ...failure.extra,
		}, { status });
	}
}
