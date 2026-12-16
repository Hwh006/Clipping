import { z } from "zod";
import { readJson, rejectsRemoteRequest } from "@/lib/ad-runtime/model-server";
import { runRollingAgent } from "@/lib/ad-runtime/pi/rolling";
import type { RollingRequest } from "../../../../../../../../rust/ad-script/rolling-agent";

export const runtime = "nodejs";

const id = z.string().min(1).max(256);
const range = z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() });
const revision = z.number().int().nonnegative();
const frame = z.object({
	id: revision, assetId: id, publishedRunId: id, requestedAtSec: z.number().nonnegative(),
	frameAtSec: z.number().nonnegative(), frameRef: z.string().min(1),
}).passthrough();
const budget = z.record(z.string(), revision);
const coverage = z.discriminatedUnion("status", [
	z.object({ targetId: id, status: z.literal("covered"), pictureIds: z.array(id) }).passthrough(),
	z.object({ targetId: id, status: z.literal("partial"), pictureIds: z.array(id), detail: z.string() }).passthrough(),
	z.object({ targetId: id, status: z.literal("pending") }).passthrough(),
	z.object({ targetId: id, status: z.literal("omitted"), detail: z.string() }).passthrough(),
	z.object({ targetId: id, status: z.literal("missing"), detail: z.string() }).passthrough(),
	z.object({ targetId: id, status: z.literal("blocked"), code: z.string(), detail: z.string() }).passthrough(),
]);
const input = z.object({
	projectId: id, taskId: id, runId: id, skuId: id, mediaTaskId: id.optional(), attempt: revision,
	planId: id, revision, copyRevision: revision, mode: z.enum(["generate", "adjust"]), instruction: z.string(),
	allowedAssetIds: z.array(id).optional(), excludedAssetIds: z.array(id).optional(),
	segment: z.object({
		id, criteriaRevision: revision, range, text: z.string(), meaning: z.string(),
		targets: z.array(z.object({ id, description: z.string(), level: z.enum(["must", "support", "flexible"]), tags: z.array(z.string()) }).passthrough()),
	}).passthrough(),
	state: z.object({
		sessionId: id, scope: z.string().optional(), budget: z.object({ main: budget, editor: budget }),
		events: z.array(z.object({
			role: z.enum(["main", "editor"]), planId: id, revision, attempt: revision,
			name: z.string(), status: z.enum(["started", "completed", "error", "decision", "renewed", "exhausted"]),
		}).passthrough()),
		documents: z.array(z.string()), frames: z.array(frame), searches: z.array(z.object({
			queryId: id, targetId: id, terms: z.array(z.string()), publishRevision: id,
			candidates: z.array(z.object({
				assetId: id, publishedRunId: id, ranges: z.array(z.object({ rangeId: id }).passthrough()),
			})),
		}).passthrough()),
	}).optional(),
}).passthrough();
const body = z.discriminatedUnion("role", [
	z.object({ role: z.literal("editor"), input }),
	z.object({ role: z.literal("main"), input: input.extend({
		fingerprint: id,
		proposal: z.unknown().refine(value => value != null),
		timeline: z.unknown().refine(value => value != null),
		selection: z.object({
			projectId: id, taskId: id, segmentId: id, criteriaRevision: revision, copyRevision: revision,
			pictures: z.array(z.object({
				id, source: z.object({ assetId: id, skuId: id, publishedRunId: id, sourceFingerprint: id,
					clipId: id, sourceName: z.string(), sourceIn: z.number().nonnegative(), sourceOut: z.number().positive() }).passthrough(),
				targetIds: z.array(id), description: z.string(), reason: z.string(),
				evidence: z.array(frame),
			}).passthrough()).min(1),
			coverage: z.array(coverage),
		}).passthrough(),
	}) }),
]);

/** Stream dispatch and tool checkpoints while Pi is still active, including before long media reads. */
export async function POST(request: Request) {
	if (rejectsRemoteRequest(request)) return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	let command: RollingRequest;
	try {
		command = body.parse(await readJson(request));
	} catch (error) {
		return Response.json({ error: error instanceof z.ZodError
			? "当前段请求字段无效：" + error.issues[0]?.path.join(".") : "当前段请求无效。" }, { status: 422 });
	}
	const cancel = new AbortController();
	const signal = AbortSignal.any([request.signal, cancel.signal]);
	const encoder = new TextEncoder();
	const stream = new ReadableStream({
		async start(controller) {
			let closed = false;
			const send = (value: object) => {
				if (!closed && !signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
			};
			try {
				const result = await runRollingAgent({ request, command, signal, checkpoint: checkpoint => send({ checkpoint }) });
				send({ result });
			} catch (error) {
				send({ error: error instanceof Error ? error.message : "当前段交接中断。" });
			} finally {
				closed = true;
				if (!cancel.signal.aborted) controller.close();
			}
		},
		cancel() { cancel.abort(); },
	});
	return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
