export interface WorkerMessage {
	id: string;
	chatId: string;
	messageId: string;
	text: string;
	scope: string;
	state: "recorded" | "delivered" | "applied";
	tool?: { id: string; state: "cancelled" | "completed" | "unsupported" | "unknown" };
}

export interface WorkerExecution {
	id: string;
	chatIds: string[];
	projectId?: string;
	taskId?: string;
	productionId?: string;
	operationId: string;
	kind: "production" | "edit" | "copy";
	state: "starting" | "running" | "finished" | "interrupted" | "unknown" | "failed";
	updatedAt: number;
	closed?: boolean;
	resumedAt?: number;
	writeStarted?: boolean;
	stateDetail?: string;
	currentTool?: { id: string; name: string };
	messages: WorkerMessage[];
}

export function recordWorkerMessage(run: WorkerExecution, message: WorkerMessage): WorkerExecution {
	if (run.messages.some(item => item.id === message.id)) return run;
	return {
		...run, chatIds: [...new Set([...run.chatIds, message.chatId])],
		messages: [...run.messages, message],
	};
}

export function needsWorkerRecovery(execution: WorkerExecution, active: boolean) {
	return !active && !execution.closed && !execution.resumedAt && ["starting", "running", "interrupted", "unknown"].includes(execution.state);
}
