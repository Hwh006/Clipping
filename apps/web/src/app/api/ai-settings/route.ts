import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import { readJson, rejectsRemoteRequest } from "@/lib/ad-runtime/model-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const payload = z.discriminatedUnion("action", [
	z.object({ action: z.literal("operation"), operationId: z.string().uuid().optional() }),
	z.object({ action: z.literal("checkCodex") }),
	z.object({
		action: z.literal("save"),
		provider: z.enum(["codex", "deepseek"]).optional(),
		codexModel: z.string().min(1).max(100).optional(),
		mediaModel: z.string().min(1).max(100).optional(),
		reasoningEffort: z.string().min(1).max(20).optional(),
		deepseekKey: z.string().max(512).optional(),
		dashscopeKey: z.string().max(512).optional(),
		dashscopeRegion: z.enum(["beijing", "singapore"]).optional(),
		defaultVoice: z.string().max(100).nullable().optional(),
		revision: z.string().max(64),
	}),
]);

function denied() {
	return Response.json(
		{ error: "仅支持本机工作台访问 AI 服务设置。" },
		{ status: 403 },
	);
}

function failed(error: unknown) {
	const status =
		typeof error === "object" &&
		error &&
		"status" in error &&
		typeof error.status === "number"
			? error.status
			: 500;
	const code =
		typeof error === "object" &&
		error &&
		"code" in error &&
		typeof error.code === "string"
			? error.code
			: undefined;
	return Response.json(
		{
			error:
				status !== 500 && error instanceof Error
					? error.message
					: "无法读取或保存本机 AI 服务设置。",
			code,
		},
		{ status },
	);
}

export async function GET(request: Request) {
	if (rejectsRemoteRequest(request)) return denied();
	try {
		return Response.json(await localAiSettings().readAiSettings(), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		return failed(error);
	}
}

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request)) return denied();
	if (
		!(request.headers.get("content-type") ?? "").startsWith("application/json")
	)
		return Response.json({ error: "请发送有效的设置请求。" }, { status: 415 });
	const parsed = payload.safeParse(await readJson(request).catch(() => null));
	if (!parsed.success)
		return Response.json({ error: "设置请求无效。" }, { status: 422 });
	try {
		const settings = localAiSettings();
		const input = parsed.data;
		const result =
			input.action === "operation"
				? await settings.beginAiOperation(request, input.operationId)
				: input.action === "checkCodex"
					? { status: await settings.codexLoginStatus() }
					: await settings.updateAiSettings(input, request.signal);
		return Response.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		return failed(error);
	}
}
