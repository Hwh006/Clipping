import { expect, test } from "bun:test";
import { operationLabel, toolEventStatus } from "./runtime-labels";
import { isToolName, toolRegistry } from "./tool-registry";

test("execution uses the operation name and a short status instead of raw event text", () => {
	const name = "clip_search";
	const started = { type: "tool_started", name, summary: "内部参数" } as const;
	expect(operationLabel(started)).toBe("运行素材查询");
	expect(toolEventStatus(started)).toBe("执行中");
	const finished = {
		...started,
		type: "tool_finished",
		summary: toolRegistry[name].purpose + " · empty",
	} as const;
	expect(operationLabel(finished)).toBe("运行素材查询");
	expect(toolEventStatus(finished)).toBe("无匹配");
	expect(toolEventStatus({ ...finished, summary: "内部返回内容" })).toBe(
		"已返回结果",
	);
});

test("model output and clarifications never repeat as event details", () => {
	expect(
		operationLabel({ type: "model_task_started", summary: "文案拟写" }),
	).toBe("拟写广告文案");
	expect(
		operationLabel({ type: "model_task_started", summary: "模型内部内容" }),
	).toBe("分析本轮需求");
	expect(
		operationLabel({ type: "wait_changed", summary: "需要确认的详细信息" }),
	).toBe("等待补充信息");
	expect(
		operationLabel({ type: "run_finished", summary: "整段模型回复" }),
	).toBeUndefined();
	expect(
		operationLabel({ type: "model_task_finished", summary: "中间决策" }),
	).toBeUndefined();
});

test("retired button-only names can be shown in history but cannot be called", () => {
	for (const [name, label, purpose] of [
		["preview_show", "打开预览", "显示方案或工作台预览"],
		["export_prepare", "准备导出", "为工作台导出冻结快照"],
	]) {
		expect(isToolName(name)).toBe(false);
		const event = { name, type: "tool_finished", summary: purpose + " · success" } as const;
		expect(operationLabel(event)).toBe(label);
		expect(toolEventStatus(event)).toBe("已完成");
	}
	expect(isToolName("export_start")).toBe(true);
});
