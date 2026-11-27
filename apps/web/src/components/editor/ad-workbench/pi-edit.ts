import type { EditorCore } from "@/core";
import { appendRunEvent } from "@/lib/ad-runtime/events";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import {
	bindPiSemanticEdit,
	piEditMode,
	type PiEditVersion,
	type PiSemanticEditPlan,
} from "../../../../../../rust/ad-script/pi-edit";
import type { ChatTurn } from "./chat-sidebar";
import { readWorkbenchTimeline } from "./timeline-read";

export async function planWithPiSemanticEdit({ turn, editor, signal }: {
	turn: Pick<ChatTurn, "message" | "chatId" | "messageId" | "productionId" | "projectProductions" | "targetProjectId" | "semanticCards">;
	editor: EditorCore;
	signal: AbortSignal;
}): Promise<{ plan: PiSemanticEditPlan } | { text: string } | undefined> {
	const { message, targetProjectId: projectId, productionId, chatId, messageId, semanticCards = [] } = turn;
	if (!semanticCards.length || !piEditMode(message)) return;
	if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
		return { text: "请先打开目标项目的时间线，再调整其中的视频版本。" };
	const activeSceneId = editor.scenes.getActiveSceneOrNull()?.id;
	const productionTask = turn.projectProductions?.find(({ id }) => id === productionId)?.taskId;
	const activeTask = semanticCards.find(({ sceneId }) => sceneId === activeSceneId)?.taskId;
	const tasks = [...new Set(semanticCards.map(({ taskId }) => taskId))];
	const taskId = productionTask ?? activeTask ?? (tasks.length === 1 ? tasks[0] : undefined);
	if (!taskId || !tasks.includes(taskId))
		return { text: "此对话有多个制作任务，请打开要调整的视频版本卡片。" };
	const scope = { projectId, conversationId: chatId, productionId, taskId, runId: messageId };
	const record = (name: "timeline_get" | "semantic_edit_propose", summary: string, callId?: string) => appendRunEvent({
		projectId, runId: messageId, event: { type: "tool_finished", name: name === "timeline_get" ? name : undefined, summary: `${name} · ${summary}`, callId },
	}).catch(() => {});
	let baseline: PiEditVersion | undefined;
	let plan: PiSemanticEditPlan | undefined;
	const history = new Map<number, PiEditVersion>();
	const outcome = await runPiWorkbench({
		kind: "adjustment",
		context: scope,
		message,
		signal,
		execute: async ({ name, stage, args, callId }) => {
			signal.throwIfAborted();
			if ((stage !== "adjustment" && stage !== "proposal") || editor.project.getActiveOrNull()?.metadata.id !== projectId)
				return { status: "expired", value: "调整的工作台范围已改变。" };
			if (name === "timeline_get") {
				if (args.taskId !== undefined && args.taskId !== taskId)
					return { status: "no-match", value: "该制作任务不属于本次调整。" };
				const selector = args.selector === "version" ? "version" : "latest";
				const { result, value } = await readWorkbenchTimeline({
					projectId, cards: semanticCards, allowedTaskId: taskId, editor, signal,
					input: { projectId, taskId, selector, ...(selector === "version" && { version: args.version }) },
				});
				if (value && typeof value === "object" && "kind" in value && value.kind === "saved-version") {
					const receipt = { projectId: value.projectId, taskId: value.taskId, sceneId: value.sceneId, version: value.version, revision: value.revision };
					if (selector === "latest") baseline = receipt;
					else history.set(receipt.version, receipt);
					await record(name, `已读取 V${receipt.version} 修订 ${receipt.revision}（${result}）`, callId);
					return { status: "completed", value, ...(baseline && { nextStage: "proposal" }) };
				}
				return { status: "no-match", value };
			}
			if (name !== "semantic_edit_propose" || !baseline)
				return { status: "no-match", value: "请先读取目标任务的最新保存版。" };
			if (plan) return { status: "no-match", value: "本轮已有一个候选调整，请结束工具调用。" };
			const candidate = bindPiSemanticEdit({ message, candidate: args, baseline, history });
			if (!candidate) return { status: "no-match", value: "提案与已读取的版本、原始请求或历史来源不匹配。" };
			plan = { ...candidate, productionId };
			await record(name, `已核对 V${baseline.version} ${candidate.request.kind} 提案`, callId);
			return { status: "completed", value: { scope: baseline, kind: candidate.request.kind, status: candidate.request.preview ? "awaiting_host_preview" : "authorized_target" } };
		},
	});
	if (!outcome) return;
	if (outcome.type === "fallback") {
		await record("semantic_edit_propose", outcome.reason);
		return;
	}
	if (outcome.reason !== "complete") return { text: `本次调整提案未完成（${outcome.reason}）。请重试。` };
	if (!plan) return { text: "这次还不能定位调整。请指出要修改的文案段、成片秒数或历史版本，并说明改动。" };
	return { plan };
}
