import type { ProjectMemoryRef, ProjectMemoryRevision } from "./project-memory";

export type ProductionMemoryScope = {
	projectId: string;
	taskId: string;
	operationId: string;
	productionId?: string;
};

export type ProductionMemoryRequirement = ProjectMemoryRevision & { id: string; projectId: string };

export interface ProductionMemoryAnswerInput {
	questionId: string;
	decision: "task_exception" | "keep_requirement" | "use_updated_requirement";
	chatId: string;
	messageId: string;
	text: string;
	memoryRef: ProjectMemoryRef;
}

export interface ProductionMemoryAnswer extends ProductionMemoryAnswerInput {
	recordedAt: number;
	requirement: ProductionMemoryRequirement;
}

export interface ProductionMemoryConflict extends ProductionMemoryScope {
	questionId: string;
	memory: ProjectMemoryRef;
	requirement: ProductionMemoryRequirement;
	requestQuote: string;
	source: { chatId: string; messageId: string };
	prompt: string;
	reason: string;
	completedWork: string;
	reportedAt: number;
	sequence: number;
	ownerId: string;
	answer?: ProductionMemoryAnswer;
}

type VisualMemoryRule = ProjectMemoryRef & Pick<ProductionMemoryRequirement, "content" | "scope">;

export interface ProductionVisualMemory {
	taskId: string;
	effectiveRequirements: VisualMemoryRule[];
	confirmedDecisions: {
		questionId: string;
		decision: ProductionMemoryAnswerInput["decision"];
		requestQuote: string;
		answerText: string;
		requirement: VisualMemoryRule & Pick<ProductionMemoryRequirement, "status">;
	}[];
}

export function sameProductionMemoryScope(a: ProductionMemoryScope, b?: ProductionMemoryScope) {
	return b?.projectId === a.projectId && b.taskId === a.taskId && a.operationId === b.operationId && a.productionId === b.productionId;
}

export function sameProductionMemoryAnswer(a: ProductionMemoryAnswerInput, b: ProductionMemoryAnswerInput) {
	return a.questionId === b.questionId && a.decision === b.decision && a.chatId === b.chatId && a.messageId === b.messageId &&
		a.text === b.text && a.memoryRef.id === b.memoryRef.id && a.memoryRef.revision === b.memoryRef.revision;
}

export function validProductionMemoryAnswer({ scope, conflict, answer, current }: {
	scope: ProductionMemoryScope;
	conflict: ProductionMemoryConflict;
	answer: ProductionMemoryAnswerInput;
	current: ProductionMemoryRequirement | null;
}) {
	if (!sameProductionMemoryScope(scope, conflict) || answer.questionId !== conflict.questionId ||
		!answer.chatId.trim() || !answer.messageId.trim() || !answer.text.trim() || !current ||
		current.projectId !== scope.projectId || current.id !== conflict.memory.id || current.id !== answer.memoryRef.id ||
		current.revision !== answer.memoryRef.revision) return false;
	if (answer.decision === "use_updated_requirement") return current.revision > conflict.memory.revision;
	return (answer.decision === "task_exception" || answer.decision === "keep_requirement") &&
		current.revision === conflict.memory.revision && current.status === "effective";
}
