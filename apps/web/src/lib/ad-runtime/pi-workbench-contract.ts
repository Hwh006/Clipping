import { z } from "zod";

export const piProductionTimeoutMs = 20 * 60 * 1000;

const id = z.string().min(1).max(250);
export const piContextSchema = z.strictObject({
	projectId: id,
	conversationId: id,
	productionId: id.optional(),
	taskId: id.optional(),
	runId: id,
	sequence: z.number().int().positive().optional(),
	ownerId: id.optional(),
});

export const piRequestSchema = z.strictObject({
	kind: z.enum(["query", "production", "adjustment"]),
	resuming: z.boolean().optional(),
	message: z.string().min(1).max(22_000),
	initialStage: z.enum(["manuscript", "analysis", "selection", "assembly", "generate", "adopt", "analyze", "search", "write", "decision", "save", "verify"]).optional(),

	context: piContextSchema,
});

export const piReplySchema = z.strictObject({
	token: z.uuid(),
	requestId: z.uuid(),
	context: piContextSchema,
	status: z.enum(["completed", "waiting", "no-match", "expired", "retryable", "cancelled", "unresolved"]),
	value: z.unknown(),
	nextStage: z.enum(["analysis", "selection", "assembly", "generate", "delivered", "proposal", "adopt", "analyze", "search", "write", "decision", "save", "verify"]).optional(),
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
	| { type: "done"; text: string; reason: string; calls: number; trace?: { events: unknown[]; used: unknown; error?: string; reason: string } }
	| { type: "error"; message: string };
