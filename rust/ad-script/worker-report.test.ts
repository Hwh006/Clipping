import { expect, test } from "bun:test";
import { editFailureFromReceipts, editWorkerOutcome, workerHandoffFeedback, workerReportKey, workerReportText, type WorkerReport } from "./worker-report";

const report: WorkerReport = { projectId: "A", taskId: "cut-a", operationId: "op-a", sourceId: "row-a",
	state: "waiting", detail: "缺少画面", question: { id: "q-a", prompt: "请补充目标素材。" } };

test("review keeps the addressed question and exact manuscript, including line breaks", () => {
	expect(workerReportText(report, "项目 A 在等素材。")).toBe("项目 A 在等素材。\n\n请补充目标素材。");
	expect(workerReportText({ ...report, question: undefined, state: "completed", manuscriptRef: "draft-a", detail: "稿件甲\n\n下一行" },
		"文案已写好。")).toBe("文案已写好。\n\n稿件甲\n\n下一行");
	expect(workerReportKey(report)).not.toEqual(workerReportKey({ ...report, question: { ...report.question!, id: "q-b" } }));
});

test("recording a supplement still reports the resumed worker's unresolved blocker", () => {
	const receipt = (handoffState: string, extra = {}) => ({
		name: "worker_control", value: { executionId: "original-worker", handoffState, ...extra },
	});
	const waiting = receipt("waiting-user", { result: "剪辑 Agent 未找到可核验的镜头。" });
	const recorded = receipt("recorded", { detail: "已记录，尚未送达。" });
	expect(workerHandoffFeedback([waiting])).toContain("等待答复");
	expect(workerHandoffFeedback([waiting, recorded])).toBe("已记录，尚未送达。\n\n剪辑 Agent 未找到可核验的镜头。");
	expect(workerHandoffFeedback([waiting, recorded, receipt("saved")])).toBe("");
	expect(workerHandoffFeedback([receipt("waiting-user", { questionId: "old-question" }), {
		name: "task_handoff", status: "completed", args: { action: "edit_video", questionId: "old-question" }, value: { state: "accepted" },
	}])).toBe("");
});

test("failed handoff reports the short cause, and a later acceptance clears it", () => {
	const args = { action: "edit_video", projectId: "p", request: "还是换成 IMG5079 吧" };
	const failure = { name: "task_handoff", status: "retryable", args,
		value: { detail: "未找到目标镜头。较长的内部说明。", code: "target_missing" } };
	const accepted = { ...failure, status: "completed", value: { state: "accepted" } };
	expect(workerHandoffFeedback([failure])).toBe("未能交接剪辑任务。未找到目标镜头。");
	expect(workerHandoffFeedback([failure, accepted])).toBe("");
});

test("a completed turn is failed when the named source cannot fill the shot", () => {
	const base = { saved: false, question: false, proposal: false, preview: false, complete: true, endReason: "complete" };
	const foundNoMatch = { name: "project_search_assets", status: "no-match",
		value: { reason: "只找到 3.2 秒，镜头需要连续 4.48 秒。完整画面检查记录请见工具回执。" } };
	const failure = editFailureFromReceipts([foundNoMatch]);
	expect(failure).toBe("本次未换片。只找到 3.2 秒，镜头需要连续 4.48 秒。");
	expect(editWorkerOutcome({ ...base, failure })).toEqual({ turnState: "done", state: "failed", detail: failure });
	expect(editWorkerOutcome({ ...base, saved: true, failure }).state).toBe("failed");
	const saved = { name: "project_edit", status: "completed", value: { semanticCard: { number: 4 } } };
	expect(editFailureFromReceipts([foundNoMatch, saved])).toBeUndefined();
	expect(editWorkerOutcome({ ...base, saved: true }).state).toBe("succeeded");
	expect(editWorkerOutcome({ ...base, question: true }).state).toBe("waiting");
	expect(editWorkerOutcome({ ...base, proposal: true }).state).toBe("waiting");
	expect(editWorkerOutcome({ ...base, preview: true }).state).toBe("succeeded");
	expect(editWorkerOutcome({ ...base, endReason: "timeout" })).toMatchObject({ turnState: "stopped", state: "blocked" });
});
