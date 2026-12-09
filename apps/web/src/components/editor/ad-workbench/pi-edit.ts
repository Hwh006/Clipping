import type { EditorCore } from "@/core";
import { appendRunEvent } from "@/lib/ad-runtime/events";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import {
	bindPiSemanticEdit,
	piEditMode,
	type PiEditVersion,
	type PiSemanticEditPlan,
} from "../../../../../../rust/ad-script/pi-edit";
import { semanticEditRequest } from "../../../../../../rust/ad-script/semantic-edit-request";
import { readSemanticEdits, readSemanticEditChanges, selectSemanticEdit, type SemanticEditRecord } from "./semantic-edit-history";
import { handleSemanticRevisionChat } from "./semantic-revision-chat";
import { readSemanticPublication } from "./semantic-ledger";
import { delivered } from "./semantic-io";
import type { ChatTurn } from "./chat-sidebar";
import { readWorkbenchTimeline } from "./timeline-read";

export async function planWithPiSemanticEdit({ turn, editor, signal, status, previewOnly, requestedVersion }: {
	turn: Pick<ChatTurn, "message" | "chatId" | "messageId" | "productionId" | "projectProductions" | "targetProjectId" | "semanticCards">;
	editor: EditorCore;
	signal: AbortSignal;
	status: (message: string) => void;
	previewOnly?: boolean;
	requestedVersion?: number;
}): Promise<{ plan: PiSemanticEditPlan } | Awaited<ReturnType<typeof handleSemanticRevisionChat>> > {
	const { message, targetProjectId: projectId, productionId, chatId, messageId, semanticCards = [] } = turn;
	const listOnly = /^(?:请|帮我)?(?:查看|查询|列出|看一下)(?:这(?:条|个)视频的)?(?:历次|历史)?(?:修改|调整)(?:记录|历史)[。？?]?$/u.test(message.trim());
	if (!semanticCards.length || (!piEditMode(message) && !listOnly)) return;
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
	const record = (name: "timeline_get" | "semantic_edit_propose" | "timeline_edit_list", summary: string, callId?: string) => appendRunEvent({
		projectId, runId: messageId, event: { type: "tool_finished", name: name === "semantic_edit_propose" ? undefined : name, summary: `${name} · ${summary}`, callId },
	}).catch(() => {});
	let baseline: PiEditVersion | undefined;
	let plan: PiSemanticEditPlan | undefined;
	let editRecords: SemanticEditRecord[] | undefined;
	let reply: Awaited<ReturnType<typeof handleSemanticRevisionChat>>;
	const parsed = semanticEditRequest(message);
	const list = async () => {
		editRecords = await readSemanticEdits({ projectId, taskId });
		return editRecords;
	};
	const listReply = (rows: SemanticEditRecord[]) => ({ text: rows.length ? rows.map((row) =>
		`第 ${row.ordinal} 次 · V${row.baselineVersion} → V${row.version} · ${row.instruction}${row.undoneBy ? "（已撤销）" : ""}`).join("\n")
		: "该制作任务尚无已保存的调整。" });
	const published = await readSemanticPublication({ projectId, operationId: messageId });
	if (published?.taskId === taskId) return delivered({ projectId, card: published });
	const history = new Map<number, PiEditVersion>();
	const readVersion = async (selector: "latest" | "version", version?: unknown, callId?: string) => {
		const { result, value } = await readWorkbenchTimeline({
			projectId, cards: semanticCards, allowedTaskId: taskId, editor, signal,
			input: { projectId, taskId, selector, ...(selector === "version" && { version }) },
		});
		if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "saved-version")
			return { status: "no-match" as const, value };
		const receipt = { projectId: value.projectId, taskId: value.taskId, sceneId: value.sceneId, version: value.version, revision: value.revision };
		if (selector === "latest") baseline = receipt;
		else history.set(receipt.version, receipt);
		await record("timeline_get", `已读取 V${receipt.version} 修订 ${receipt.revision}（${result}）`, callId);
		return { status: "completed" as const, value, ...(baseline && { nextStage: "proposal" as const }) };
	};
	const outcome = await runPiWorkbench({
		kind: "adjustment",
		context: scope,
		message,
		signal,
		execute: async ({ name, stage, args, callId }) => {
			signal.throwIfAborted();
			if ((stage !== "adjustment" && stage !== "proposal") || editor.project.getActiveOrNull()?.metadata.id !== projectId)
				return { status: "expired", value: "调整的工作台范围已改变。" };
			if (name === "timeline_edit_list") {
				if (args.taskId !== taskId) return { status: "no-match", value: "任务与本次操作不一致。" };
				const rows = await list();
				await record(name, `已读取 ${rows.length} 次调整`, callId);
				if (args.operationId !== undefined) {
					const selected = rows.find((row) => row.operationId === args.operationId);
					return selected ? { status: "completed", value: await readSemanticEditChanges({ projectId, taskId }, selected) } :
						{ status: "no-match", value: "该任务没有此操作记录。" };
				}
				return { status: "completed", value: rows };
			}
			if (name === "timeline_get") {
				if (args.taskId !== undefined && args.taskId !== taskId)
					return { status: "no-match", value: "该制作任务不属于本次调整。" };
				return readVersion(args.selector === "version" ? "version" : "latest", args.version, callId);
			}
			if (!["semantic_edit_propose", "timeline_revise_copy", "timeline_write_segment", "timeline_undo_edit"].includes(name))
				return { status: "no-match", value: "该工具不属于当前调整。" };
			if (plan || reply) return { status: "no-match", value: "本轮已有一个候选调整，请结束工具调用。" };
			if (!baseline) await readVersion("latest");
			if (!baseline) return { status: "no-match", value: "没有可调整的保存版。" };
			let candidate: PiSemanticEditPlan | undefined;
			if (name === "timeline_undo_edit") {
				const original = parsed?.kind === "undo" && selectSemanticEdit(editRecords ?? await list(), parsed.ordinal, parsed.filter);
				if (!original || !parsed || parsed.kind !== "undo" || original.undoneBy ||
					(args.editId !== undefined && original.operationId !== args.editId) || (args.taskId !== undefined && args.taskId !== taskId) ||
					(args.sceneId !== undefined && args.sceneId !== baseline.sceneId) || (args.version !== undefined && args.version !== baseline.version) ||
					(args.expectedRevision !== undefined && args.expectedRevision !== baseline.revision))
					return { status: "no-match", value: "请核对原话、调整记录与最新视频修订。" };
				candidate = { originalMessage: message, productionId, scope: baseline, reviewOnly: parsed.preview,
					request: { ...parsed, operationId: original.operationId } };
			} else {
				const sourceVersion = (args.edit as { sourceVersion?: unknown } | undefined)?.sourceVersion;
				if (typeof sourceVersion === "number" && !history.has(sourceVersion)) await readVersion("version", sourceVersion);
				candidate = bindPiSemanticEdit({ message, candidate: args, baseline, history });
			}
			if (!candidate) return { status: "no-match", value: "请求与已读取的版本、原始委托或历史来源不匹配。" };
			if (name === "semantic_edit_propose") {
				plan = { ...candidate, productionId };
				await record(name, `已核对 V${baseline.version} ${candidate.request.kind} 提案`, callId);
				return { status: "completed", value: { scope: baseline, kind: candidate.request.kind, status: previewOnly || candidate.request.preview ? "awaiting_host_preview" : "awaiting_host_write" } };
			}
			if (previewOnly || candidate.reviewOnly || candidate.request.preview ||
				(name === "timeline_write_segment" && !["replace","fill","reference"].includes(candidate.request.kind)) ||
				(name === "timeline_revise_copy" && candidate.request.kind !== "copy"))
				return { status: "no-match", value: "本轮许可或调整方式与请求工具不符。可提交预览或补问具体范围。" };
			reply = await handleSemanticRevisionChat({ turn: { ...turn, signal }, editor, engine: "codex", status,
				piEdit: { ...candidate, productionId }, previewOnly, requestedVersion });
			if (!reply) return { status: "no-match", value: "当前时间线缺少可操作的目标。" };
				if ("semanticCard" in reply && reply.semanticCard) {
					const card = await readSemanticPublication({ projectId, operationId: messageId });
					if (!card || card.taskId !== taskId)
						return { status: "waiting", value: "正在核对本次调整的实际保存记录。" };
					const edit = await readSemanticEditChanges({ projectId, taskId }, {
						operationId: card.operationId, version: card.number, baselineVersion: baseline.version,
					});
					return { status: "completed", value: { ...reply, edit } };
				}
				return { status: "waiting", value: reply };

		},
	}).catch(async (error: unknown) => {
		if (!reply) {
			const card = await readSemanticPublication({ projectId, operationId: messageId });
			if (card?.taskId !== taskId) throw error;
			reply = await delivered({ projectId, card });
		}
		return undefined;
	});
	signal.throwIfAborted();
	if (reply) return reply;
	if (listOnly && (editRecords || !outcome || outcome.type === "fallback"))
		return listReply(editRecords ?? await list());
	if (!outcome) return;
	if (outcome.type === "fallback") {
		await record("semantic_edit_propose", outcome.reason);
		return;
	}
	if (plan && (outcome.reason === "complete" || outcome.reason === "model-budget")) return { plan };
	if (outcome.reason !== "complete") return { text: `本次调整提案未完成（${outcome.reason}）。请重试。` };
	return { text: "这次还不能定位调整。请指出要修改的文案段、成片秒数或历史版本，并说明改动。" };
}
