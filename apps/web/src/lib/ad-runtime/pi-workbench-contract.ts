import { z } from "zod";

export const piProductionTimeoutMs = 30 * 60 * 1000;
export const piTurnScopeLimit = 16_000;

const id = z.string().min(1).max(250);
export const piContextSchema = z.strictObject({
	projectId: id.optional(),
	conversationId: id,
	productionId: id.optional(),
	taskId: id.optional(),
	runId: id,
	sequence: z.number().int().positive().optional(),
	ownerId: id.optional(),
});

export const piRequestSchema = z.strictObject({
	kind: z.enum(["query", "production", "adjustment", "project"]),
	resuming: z.boolean().optional(),
	actor: z.literal("editor").optional(),
	message: z.string().min(1).max(22_000),
	initialStage: z.enum(["manuscript", "analysis", "selection", "assembly", "generate", "adopt", "analyze", "narration", "align", "search", "write", "decision", "save", "verify"]).optional(),

	turn: z.strictObject({
		currentMessageId: id.optional(),
		history: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), sourceMessageId: id.optional(), text: z.string().max(6000) })).max(30).optional(),
		scope: z.string().max(piTurnScopeLimit).optional(),
		references: z.array(z.unknown()).max(64).optional(),
		constraints: z.array(z.string().max(1000)).max(16).optional(),
	}).optional(),
	context: piContextSchema,
}).refine((request) => request.kind === "project" && !request.actor || Boolean(request.context.projectId), "已有流程需要绑定工程。")
	.refine((request) => !request.actor || request.kind === "project", "剪辑调整角色只用于项目执行。");

export const piSteerSchema = z.strictObject({
	token: z.uuid(),
	context: piContextSchema,
	messageId: id,
	text: z.string().min(1).max(22_000),
	scope: z.string().min(1).max(1000),
	tool: z.strictObject({ id, state: z.enum(["cancelled", "completed", "unsupported", "unknown"]) }).optional(),
});

export const piReplySchema = z.strictObject({
	token: z.uuid(),
	requestId: z.uuid(),
	context: piContextSchema,
	status: z.enum(["completed", "waiting", "no-match", "expired", "retryable", "cancelled", "unresolved"]),
	value: z.unknown(),
	nextStage: z.enum(["analysis", "selection", "assembly", "generate", "delivered", "proposal", "adopt", "analyze", "narration", "align", "search", "write", "decision", "save", "verify"]).optional(),
});

export type PiWorkbenchRequest = z.infer<typeof piRequestSchema>;
export type PiWorkbenchContext = z.infer<typeof piContextSchema>;
export type PiWorkbenchReply = Pick<z.infer<typeof piReplySchema>, "status" | "value" | "nextStage">;
export type PiWorkbenchCommand = {
	type: "tool";
	token: string;
	requestId: string;
	context: PiWorkbenchContext;
	stage: string;
	callId: string;
	name: string;
	args: Record<string, unknown>;
};
export type PiWorkbenchFrame =
	| PiWorkbenchCommand
	| { type: "session"; context: PiWorkbenchContext; sessionRef: string }
	| { type: "done"; text: string; reason: string; calls: number; trace?: { events: unknown[]; used: unknown; error?: string; reason: string } }
	| { type: "error"; message: string };

export function samePiContext(a: PiWorkbenchContext, b: PiWorkbenchContext) {
	return (Object.keys(piContextSchema.shape) as (keyof PiWorkbenchContext)[]).every((key) => a[key] === b[key]);
}
