import { z } from "zod";
import type { QueryBusinessContext, QueryRewriteInput } from "../../../../../rust/ad-script/query-rewrite";

const queryText = z.string().min(1).max(22000);
const project = z.object({ projectId: z.string().min(1), projectName: z.string().min(1) });
const task = project.extend({
	taskId: z.string().optional(),
	productionId: z.string().optional(),
	version: z.number().int().positive().optional(),
	request: z.string().optional(),
});
export const queryBusinessContextSchema = z.object({
	source_message_id: z.string().optional(),
	shown_question_id: z.string().optional(),
	manuscripts: z.array(z.object({taskId:z.string(),messageId:z.string(),revision:z.number().int(),projectId:z.string().optional()})).optional(),
	pending_tasks: z.array(project.extend({
		taskId: z.string(), operationId: z.string(), messageId: z.string(), stage: z.string(), reason: z.string(),
		copyRevision: z.number().int(), written: z.number().int(), segmentId: z.string().optional(),
		segmentText: z.string().optional(), targetId: z.string().optional(), targetDescription: z.string().optional(),
		criteriaRevision: z.number().int().optional(),
	})).optional(),
	project_references: z.array(project.extend({ start: z.number().int().nonnegative(), end: z.number().int().positive() })).max(100).optional(),
	current_project: task.optional(),
	open_project: project.optional(),
	previous_task: task.optional(),
	pending_question: z.object({
		question: z.string().min(1).max(2000),
		field: z.string().optional(),
		request: z.string().optional(),
		choices: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
	}).optional(),
}) satisfies z.ZodType<QueryBusinessContext>;

export const queryRewriteInputSchema = z.object({
	query: z.string().min(1).max(66000),
	conversation_history: z.array(z.object({ user: queryText, assistant: z.array(queryText) })).max(5),
	business_context: queryBusinessContextSchema,
}) satisfies z.ZodType<QueryRewriteInput>;
