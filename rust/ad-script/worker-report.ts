export interface WorkerReport {
	projectId: string;
	taskId?: string;
	productionId?: string;
	executionId?: string;
	operationId: string;
	sourceId: string;
	state: "completed" | "waiting" | "failed" | "interrupted";
	detail: string;
	question?: { id: string; prompt: string };
	delivery?: { taskId: string; sceneId: string; number: number; operationId: string };
	manuscriptRef?: string;
}

export function workerReportKey(report: WorkerReport) {
	return JSON.stringify([
		report.sourceId, report.taskId, report.operationId, report.state,
		report.question?.id, report.delivery?.operationId, report.manuscriptRef, report.detail,
	]);
}

export function workerReportText(report: WorkerReport, review: string) {
	if (!review.trim()) return report.detail || report.question?.prompt || "";
	if (report.question?.prompt && !review.includes(report.question.prompt))
		return [review, report.question.prompt].join("\n\n");
	// Draft text is a deliverable with exact wording, so keep the original copy in the chat.
	if (report.manuscriptRef && !report.delivery && report.detail && !review.includes(report.detail))
		return [review, report.detail].join("\n\n");
	return review;
}
