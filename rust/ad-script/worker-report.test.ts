import { expect, test } from "bun:test";
import { workerReportKey, workerReportText, type WorkerReport } from "./worker-report";

const report: WorkerReport = { projectId: "A", taskId: "cut-a", operationId: "op-a", sourceId: "row-a",
	state: "waiting", detail: "缺少画面", question: { id: "q-a", prompt: "请补充目标素材。" } };

test("review keeps the addressed question and exact manuscript, including line breaks", () => {
	expect(workerReportText(report, "项目 A 在等素材。")).toBe("项目 A 在等素材。\n\n请补充目标素材。");
	expect(workerReportText({ ...report, question: undefined, state: "completed", manuscriptRef: "draft-a", detail: "稿件甲\n\n下一行" },
		"文案已写好。")).toBe("文案已写好。\n\n稿件甲\n\n下一行");
	expect(workerReportKey(report)).not.toEqual(workerReportKey({ ...report, question: { ...report.question!, id: "q-b" } }));
});
