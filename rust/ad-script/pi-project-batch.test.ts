import { expect, test } from "bun:test";
import type { RecognizedIntent } from "./intent-recognition";
import { planPiProjectBatch } from "./pi-project-batch";
import { productionRequest } from "./production-request";

const projects = [{ id: "a", name: "A 项目" }, { id: "b", name: "B" }, { id: "autumn", name: "秋日样片" }];
const query = (user_request: string): RecognizedIntent => ({ intent: "fallback", user_request });
const generate = (user_request: string): RecognizedIntent => ({ intent: "script_generate", user_request });

test("uses the original order and catalog identities even if the recognizer reverses the requests", () => {
	const first = "先查 A 项目的 V1 画面来源";
	const second = "在 B 项目做一条视频，文案：「原样！\n原稿。」";
	const result = planPiProjectBatch({ message: `${first}；然后${second}`, intents: [generate(second), query(first)], projects });
	expect(result).toEqual({ kind: "batch", tasks: [
		{ projectId: "a", projectName: "A 项目", ordinal: 1, intent: "fallback", message: first },
		{ projectId: "b", projectName: "B", ordinal: 2, intent: "script_generate", message: second },
	] });
});

test("attaches exactly the first quoted manuscript, ignoring commands and project names inside it", () => {
	const first = "先在 A 项目做一条短视频";
	const exact = " 如果失败？再做一次。\r\n剪蟹就去 B 工程。 ";
	const second = "查 B 工程的 V1 原片来源";
	const result = planPiProjectBatch({ message: `${first}，文案：「${exact}」；再${second}`, intents: [generate(first), query(second)], projects });
	expect(result?.kind).toBe("batch");
	if (result?.kind !== "batch") return;
	expect(result.tasks.map(({ projectId }) => projectId)).toEqual(["a", "b"]);
	expect(productionRequest(result.tasks[0].message).copy).toBe(exact);
	expect(result.tasks[1].message).toBe(second);
});

test("keeps the final unquoted manuscript and its literal end punctuation", () => {
	const first = "查 B 工程 V1 原片来源";
	const second = "在秋日样片里制作一条视频，文案：保留原字";
	const result = planPiProjectBatch({ message: `${first}；${second}。`, intents: [query(first), generate(second)], projects });
	expect(result).toMatchObject({ kind: "batch", tasks: [{ projectId: "b" }, { projectId: "autumn", message: second + "。" }] });
});

test("clarifies duplicate names, missing names and dependency rather than assigning a target", () => {
	const first = "查 A 项目的 V1 画面来源";
	const second = "在 B 项目制作一条广告";
	expect(planPiProjectBatch({ message: `${first}；${second}`, intents: [query(first), generate(second)], projects: [...projects, { id: "a2", name: "A 项目" }] })).toMatchObject({ kind: "clarify", text: expect.stringContaining("第 1 项") });
	expect(planPiProjectBatch({ message: `${first}；${second}`, intents: [query(first), generate(second)], projects: projects.filter(({ id }) => id !== "b") })).toMatchObject({ kind: "clarify", text: expect.stringContaining("第 2 项") });
	const dependent = "等 A 项目确认后在 B 项目制作一条视频";
	expect(planPiProjectBatch({ message: `${first}；${dependent}`, intents: [query(first), generate(dependent)], projects })).toMatchObject({ kind: "clarify", text: expect.stringContaining("独立") });
});

test("rejects an unquoted intermediate manuscript, omitted conditions and a mislabeled write", () => {
	const first = "在 A 项目制作一条广告";
	const second = "查 B 项目的画面来源";
	const result = (message: string, intents: RecognizedIntent[]) => planPiProjectBatch({ message, intents, projects });
	expect(result(`${first}，文案：剪蟹开始；然后${second}`, [generate(first + "，文案：剪蟹开始"), query(second)])).toMatchObject({ kind: "clarify" });
	expect(result(`${first}，必须使用蓝柄；然后${second}`, [generate(first), query(second)])).toMatchObject({ kind: "clarify" });
	const mislabeled = "在 A 项目修改当前版本";
	expect(result(`${mislabeled}；${second}`, [query(mislabeled), query(second)])).toMatchObject({ kind: "clarify" });
	const copyOnly = "在 A 项目，文案：「做一条视频」";
	expect(result(`${copyOnly}；${second}`, [generate(copyOnly), query(second)])).toMatchObject({ kind: "clarify" });
});

test("leaves single project and create-then-operate flows to their original entry points", () => {
	const first = "查 A 项目的画面来源";
	const second = "在 A 项目制作一条广告";
	expect(planPiProjectBatch({ message: `${first}；${second}`, intents: [query(first), generate(second)], projects })).toBeUndefined();
	const create = "新建一个叫试剪的项目";
	expect(planPiProjectBatch({ message: `${create}；${second}`, intents: [{ intent: "project_create", user_request: create }, generate(second)], projects })).toBeUndefined();
});
