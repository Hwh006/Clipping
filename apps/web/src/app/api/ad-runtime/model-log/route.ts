import { rejectsRemoteRequest } from "@/lib/ad-runtime/model-server";
import { localModelLog, modelLogId } from "@/lib/ad-runtime/model-log-server";

export const runtime = "nodejs";

export function GET(request: Request) {
	if (rejectsRemoteRequest(request)) return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	const { searchParams } = new URL(request.url);
	const projectId = modelLogId(searchParams.get("projectId"));
	const runId = modelLogId(searchParams.get("runId"));
	const after = Number(searchParams.get("after") ?? 0);
	if (!projectId || !runId || !Number.isSafeInteger(after) || after < 0)
		return Response.json({ error: "缺少有效的日志任务或位置。" }, { status: 422 });
	try {
		return Response.json(localModelLog().readModelLog({ projectId, runId, after }), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch {
		return Response.json({ error: "任务日志暂时无法读取。" }, { status: 503 });
	}
}
