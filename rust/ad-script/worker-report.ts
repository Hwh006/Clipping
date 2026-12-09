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

type HandoffState = "recorded" | "delivered" | "applied" | "waiting-user" | "waiting" | "failed" | "interrupted" | "saved" | "completed";
type Observation = { name: string; value: unknown; status?: string; args?: Record<string, unknown> };

export function shortWorkerCause(value: unknown) {
	const data = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
	const issue = data?.placementIssue;
	const text = [data?.reason, data?.detail, data?.message, issue, value]
		.find((part): part is string => typeof part === "string" && !!part.trim());
	if (!text) return;
	const sentence = text.trim().split(/(?<=[。！？；])|\r?\n/u, 1)[0];
	return sentence.length > 120 ? sentence.slice(0, 119) + "…" : sentence;
}

export function editFailureFromReceipts(observations: readonly Observation[]) {
	const last = observations.findLast(entry => entry.name === "project_edit" || entry.name === "project_search_assets");
	if (!last || last.status === "completed") return;
	const summary = shortWorkerCause(last.value);
	const prefix = last.name === "project_search_assets" ? "查片未完成。" : "未取得本次修改的保存回执。";
	if (last.status === "no-match") return `本次未换片。${summary ?? "没有找到满足要求的画面。"}`;
	if (last.status === "cancelled") return `${prefix}已中止。`;
	return prefix + (summary ?? "工具未返回可用结果。");
}

export function editWorkerOutcome({ saved, question, proposal, preview, complete, endReason, endDetail, failure }: {
	saved: boolean; question: boolean; proposal: boolean; preview: boolean; complete: boolean;
	endReason?: string; endDetail?: string; failure?: string;
}): { turnState: "done" | "error" | "stopped"; state: "succeeded" | "waiting" | "failed" | "blocked"; detail?: string } {
	if (saved && !question && !failure) return { turnState: "done", state: "succeeded" };
	if (question || proposal) return { turnState: "done", state: "waiting" };
	if (endReason === "model-error")
		return { turnState: "error", state: "failed", detail: failure ?? ("未取得保存回执。" + (shortWorkerCause(endDetail) ?? "剪辑 Agent 调用失败。")) };
	if (endReason && endReason !== "complete" && endReason !== "incomplete")
		return { turnState: "stopped", state: "blocked", detail: failure ??
			(endReason === "timeout" ? "剪辑超时，保存结果待核对。" : "剪辑中断，保存结果待核对。") };
	if (preview && complete && !failure) return { turnState: "done", state: "succeeded" };
	return { turnState: "done", state: "failed", detail: failure ?? "剪辑 Agent 未返回保存回执。" };
}

/** A later undelivered supplement does not supersede an earlier reported blocker. */
export function workerHandoffFeedback(observations: readonly Observation[]) {
	const updates = new Map<string, { state: HandoffState; detail: string; blocker?: string; questionId?: string }>();
	const dispatchFailures = new Map<string, string>();
	for (const observation of observations) {
		if (observation.name === "task_handoff" && ["edit_video", "resume", "apply_pending", "update_conditions"].includes(String(observation.args?.action))) {
			const args = observation.args;
			const key = JSON.stringify([args?.action, args?.projectId, args?.questionId, args?.request ?? args?.stepId]);
			const state = observation.value && typeof observation.value === "object" && "state" in observation.value
				? observation.value.state : undefined;
			if (state === "failed" || state === "blocked" || observation.status !== "completed" && observation.status !== "waiting") {
				dispatchFailures.set(key, "未能交接剪辑任务。" + (shortWorkerCause(observation.value) ?? "缺少有效的交接回执。"));
			} else dispatchFailures.delete(key);
		}
		if (observation.name === "task_handoff" && observation.status === "completed" &&
			observation.args?.action === "edit_video" && typeof observation.args.questionId === "string") {
			for (const [id, update] of updates)
				if (update.questionId === observation.args.questionId) updates.delete(id);
		}
		if (observation.name !== "worker_control" || !observation.value || typeof observation.value !== "object") continue;
		const { executionId, handoffState, detail, result, questionId } = observation.value as {
			executionId?: string; handoffState?: HandoffState; detail?: string; result?: string; questionId?: string;
		};
		if (!executionId || !handoffState) continue;
		const previous = updates.get(executionId);
		const blocker = handoffState === "recorded" ? previous?.blocker :
			["waiting-user", "waiting", "failed", "interrupted"].includes(handoffState) ? shortWorkerCause(result || detail) : undefined;
		updates.set(executionId, { state: handoffState, detail: detail ?? "", blocker, questionId: questionId ?? previous?.questionId });
	}
	const feedback = [...updates.values()].flatMap(({ state, detail, blocker }) => {
		if (state === "recorded") return [detail || "补充信息已记录，剪辑 Agent 尚未收到。", ...(blocker ? [blocker] : [])];
		if (state === "waiting-user") return ["剪辑任务已暂停，等待答复。", ...(blocker ? [blocker] : [])];
		if (state === "waiting") return ["剪辑任务仍在等待，尚未返回保存结果。", ...(blocker ? [blocker] : [])];
		if (state === "failed" || state === "interrupted") return [
			state === "failed" ? "剪辑执行失败，尚未返回保存结果。" : "剪辑执行中断，尚未返回保存结果。",
			...(blocker ? [blocker] : []),
		];
		return [];
	});
	return [...feedback, ...new Set(dispatchFailures.values())].join("\n\n");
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
