import { nextTrackSegment } from "../../../../../../rust/ad-script/production-track";
import type { TaskCheckpoint } from "../../../../../../rust/ad-script/query-rewrite";
import type { Chat } from "./chat-sidebar";
import { readSemanticRun } from "./semantic-ledger";

/** Rebuild routing facts from the owning operation even after a Pi session or tab disappears. */
export async function conversationCheckpoints(chat: Chat, projects: { id: string; name: string }[]) {
	const rows = chat.messages.filter(row => row.role === "assistant" && !row.continuedBy && row.sourceMessageId &&
		(row.semanticWaiting || row.semanticQueued || row.state === "stopped" || row.state === "error"));
	const checkpoints: TaskCheckpoint[] = [];
	const seen = new Set<string>();
	for (const row of rows.reverse()) {
		const project = projects.find(p => p.id === row.projectId);
		if (!project) continue;
		const run = await readSemanticRun({ projectId: project.id, operationId: row.sourceMessageId! });
		if (!run?.track || run.chatId !== chat.id || run.track.verifiedVersion || run.edit ||
			(row.productionId && row.productionId !== run.productionId)) continue;
		const owner = JSON.stringify([project.id,run.taskId]);
		if (seen.has(owner)) continue;
		seen.add(owner);
		const track = run.track;
		const segment = nextTrackSegment(run.prepared?.segments ?? [], track);
		const selection = run.selections?.find(s => s.segmentId === segment?.id);
		const targetId = track.gap?.targetId ?? selection?.resume?.[0]?.targetId ??
			segment?.targets.find(t => !selection?.coverage.some(c => c.targetId === t.id && c.status === "covered"))?.id ??
			(run.workbenchWait?.reason === "index-or-frames" && segment?.targets.length === 1 ? segment.targets[0].id : undefined);
		const stage = track.pending || track.finalizing ? "reconcile" : track.gap ? "footage" : run.workbenchWait?.reason ?? "paused";
		checkpoints.push({ projectId: project.id, projectName: project.name, taskId: run.taskId, productionId: run.productionId, operationId: run.operationId,
			messageId: row.id, stage, reason: run.workbenchWait?.detail ?? row.text, copyRevision: run.copyRevision,
			written: track.writes.length, segmentId: segment?.id, segmentText: segment?.text, targetId,
			targetDescription: segment?.targets.find(t => t.id === targetId)?.description, criteriaRevision: segment?.criteriaRevision });
	}
	return checkpoints;
}
