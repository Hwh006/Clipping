export type ModelLogScope = {
	projectId: string;
	runId: string;
	taskId?: string;
	segmentId?: string;
	node: string;
};

export type ModelLogEvent = {
	callId: string;
	phase: "input" | "reasoning" | "output" | "error";
	model: string;
	provider: string;
	text: string;
	partial?: boolean;
};

export type ModelLogRow = ModelLogScope & ModelLogEvent & { seq: number; timestamp: number };
export type ModelTrace = (event: ModelLogEvent) => void;
