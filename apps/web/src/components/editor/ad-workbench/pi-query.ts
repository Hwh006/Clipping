import type { EditorCore } from "@/core";
import { appendRunEvent } from "@/lib/ad-runtime/events";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import { semanticEditRequest } from "../../../../../../rust/ad-script/semantic-edit-request";
import { readProductionContext } from "./production-context";
import type { ChatTurn } from "./chat-sidebar";
import { readWorkbenchTimeline } from "./timeline-read";
import { formatTimelineSourceReceipt } from "./timeline-source-chat";

export async function readWithPi({
	turn,
	editor,
	signal,
}: {
	turn: Pick<ChatTurn, "message" | "chatId" | "messageId" | "productionId" |
		"projectProductions" | "targetProjectId" | "semanticCards">;
	editor: EditorCore;
	signal: AbortSignal;
}) {
	const { message, targetProjectId: projectId, chatId, productionId, messageId } = turn;
	const taskId = turn.projectProductions?.find(({ id }) => id === productionId)?.taskId;
	const context = { projectId, conversationId: chatId, productionId, taskId, runId: messageId };
	const intent = semanticEditRequest(message);
	const event = (summary: string, callId?: string) => appendRunEvent({
		projectId,
		runId: messageId,
		event: { type: "tool_finished", name: "timeline_get", callId, summary },
	}).catch(() => {});
	let sourceReply: { text: string } | undefined;
	const outcome = await runPiWorkbench({
		kind: "query",
		context,
		message,
		signal,
		execute: async ({ stage, name, args, callId }) => {
			signal.throwIfAborted();
			if (stage !== "query") return { status: "retryable", value: "阶段不符。" };
			if (name === "production_get_context") {
				const value = await readProductionContext({ ...context, signal });
				return { status: "completed", value };
			}
			if (name !== "timeline_get") return { status: "retryable", value: "工具未开放。" };
			const hintedTask = taskId ?? (new Set(turn.semanticCards?.map(({ taskId }) => taskId)).size === 1
				? turn.semanticCards?.[0]?.taskId : undefined);
			const forcedSelector = intent?.kind === "sources"
				? (intent.sourceVersion !== undefined ? "version" : intent.selector) : undefined;
			const override = forcedSelector && args.selector !== "available"
				? { selector: forcedSelector, version: intent?.kind === "sources" ? intent.sourceVersion : undefined,
					sceneId: undefined, taskId: args.taskId ?? hintedTask }
				: {};
			const input = Object.fromEntries(Object.entries({ ...args, ...override, projectId })
				.filter(([, value]) => value !== undefined));
			const receipt = await readWorkbenchTimeline({
				projectId,
				input,
				editor,
				cards: turn.semanticCards,
				allowedTaskId: taskId,
				location: intent?.kind === "sources" ? intent.target : undefined,
				signal,
			});
			const { result, value } = receipt;
			if (intent?.kind === "sources" && args.selector !== "available")
				sourceReply = formatTimelineSourceReceipt(receipt, intent.target);
			await event("Pi 时间线读取：" + result, callId);
			return { status: result === "success" || result === "partial" ? "completed" : result === "empty" ? "no-match" : "retryable", value };
		},
	});
	if (!outcome) return;
	if (outcome.type === "fallback") {
		await event(outcome.reason);
		return;
	}
	if (intent?.kind === "sources" && sourceReply) return sourceReply;
	if (outcome.reason !== "complete")
		throw new Error("Pi 查询已停止（" + outcome.reason + "），请重试或明确版本。");
	if (intent?.kind === "sources")
		throw new Error("Pi 未取得保存版本的来源回执，请重试查询。");
	if (!outcome.text.trim()) throw new Error("Pi 查询没有返回答复。");
	return { text: outcome.text };
}
