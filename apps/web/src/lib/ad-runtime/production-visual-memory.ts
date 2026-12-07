import { z } from "zod";
import type { ProductionVisualMemory } from "../../../../../rust/ad-script/production-memory-conflict";

const id = z.string().min(1).max(256);
const requirement = z.object({ id, revision: z.number().int().positive(), content: z.string().max(1000), scope: z.string().max(500) });

export const productionVisualMemorySchema = z.object({
	taskId: id,
	effectiveRequirements: z.array(requirement),
	confirmedDecisions: z.array(z.object({ questionId: id,
		decision: z.enum(["task_exception", "keep_requirement", "use_updated_requirement"]),
		requestQuote: z.string().min(1).max(1000), answerText: z.string().min(1).max(1000),
		requirement: requirement.extend({ status: z.enum(["effective", "inactive"]) }),
	})),
}) satisfies z.ZodType<ProductionVisualMemory>;
