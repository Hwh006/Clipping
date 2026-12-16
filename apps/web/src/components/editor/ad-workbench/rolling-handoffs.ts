import { retryableWrite, type RollingHandoff } from "../../../../../../rust/ad-script/rolling-chat";
import { readProjectEditRecords, readSemanticRun } from "./semantic-ledger";
import type { Chat } from "./chat-sidebar";

/** Chat messages own recovery. Project edits can have a distinct nested operation ID. */
export async function readRollingHandoffs({ chat, projects }: { chat: Chat; projects: { id: string; name: string }[] }) {
	const tasks: RollingHandoff[] = [];
	for (const row of chat.messages) {
		const project = projects.find(p => p.id === row.projectId);
		if (!project || row.role !== "assistant" || !row.sourceMessageId || row.continuedBy ||
			row.semanticCard && !row.semanticWaiting || row.state === "done" && !row.semanticWaiting &&
			!["failed", "waiting", "blocked"].includes(row.queryTask?.receipt?.state ?? "")) continue;
		const scope = { projectId: project.id, operationId: row.sourceMessageId };
		const direct = await readSemanticRun(scope);
		const taskId = row.projectTurn?.taskId ?? row.queryTask?.task.editTaskId;
		const candidates = direct ? [direct] : taskId && row.queryTask?.task.handoffAction === "edit_video"
			? (await readProjectEditRecords({ ...scope, taskId, chatId: chat.id })).runs : [];
		for (const run of candidates) {
			const core = run.rolling?.core;
			if (!core || core.phase === "completed" || core.projectId !== project.id || core.taskId !== run.taskId ||
				core.runId !== run.operationId || run.chatId !== chat.id || run.workflow !== "rolling-v3.6.2" ||
				!core.wait && !core.retry && !core.pending && row.state !== "stopped" && row.state !== "error") continue;
			tasks.push({
				chatId: chat.id, messageId: row.id, projectId: project.id, projectName: project.name,
				taskId: run.taskId, checkpointId: run.operationId, attempt: core.attempt,
				planId: core.plan?.id, revision: core.plan?.revision, stage: core.wait?.from ?? core.phase,
				reason: core.wait?.reason ?? row.text, kind: core.wait?.kind ?? "user",
				retry: retryableWrite(core),
			});
		}
	}
	return tasks;
}
