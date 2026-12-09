import type { EditorCore } from "@/core";
import { runEditorTool, type StoredOperation } from "@/lib/ad-runtime/host";
import { projectOperations } from "@/lib/ad-runtime/storage";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { storageService } from "@/services/storage/service";
import { editRecoveryOutcome, type EditWorkerBaseline } from "../../../../../../rust/ad-script/edit-recovery";
import { isProjectObjectRef, matchesProjectRef, projectVersionRef } from "../../../../../../rust/ad-script/project-facts";
import type { DeliveryRef } from "../../../../../../rust/ad-script/project-turn";
import type { WorkerExecution } from "../../../../../../rust/ad-script/worker-execution";
import type { ProjectTurnMemory } from "./project-agent";
import { readLatestSemanticVersion, readProjectEditRecords, readSemanticVersion, type SemanticCard } from "./semantic-ledger";
import { readSemanticEditChanges } from "./semantic-edit-history";
import { recordSavedSemanticRevision } from "./semantic-revision-run";
import { saveEditSupplementReceipt } from "./worker-executions";
import type { Chat } from "./chat-sidebar";

export function pendingEditWorkerQuestions(chat: Chat) {
	const resumed = new Set(chat.messages.flatMap(({ queryTask }) => {
		const receipt = queryTask?.receipt;
		return !receipt?.result?.delivery && ["failed", "blocked", "skipped"].includes(receipt?.state ?? "")
			? [] : queryTask?.task.editQuestionId ?? [];
	}));
	return chat.messages.flatMap(row => {
		const query = row.queryTask;
		const clarification = row.projectTurn?.clarification;
		return query?.task.handoffAction === "edit_video" && query.receipt?.state === "waiting" && clarification &&
			!resumed.has(clarification.id) ? [{
				questionId: clarification.id, projectId: row.projectId, taskId: row.projectTurn?.taskId,
				operationId: row.sourceMessageId, question: clarification.question, request: query.task.user_request,
			}] : [];
	});
}

export async function readEditWorkerBaseline(editor: EditorCore, projectId: string, taskId: string) {
	const saved = await readLatestSemanticVersion({ projectId, taskId });
	const scene = editor.scenes.getActiveSceneOrNull();
	if (saved && scene?.id === saved.sceneId && editor.project.getActiveOrNull()?.metadata.id === projectId)
		return { version: projectVersionRef(saved), workingRevision: timelineRevision(scene.tracks) };
}

export async function reconcileEditWorker({
	worker, chatId, taskId: requestedTask, turn, editor, signal,
}: {
	worker: WorkerExecution;
	chatId: string;
	taskId?: string;
	turn?: ProjectTurnMemory;
	editor: EditorCore;
	signal: AbortSignal;
}): Promise<{ state: ReturnType<typeof editRecoveryOutcome> | "unavailable"; deliveries: DeliveryRef[]; baseline?: EditWorkerBaseline }> {
	const { projectId, operationId } = worker;
	if (!projectId || worker.chatIds[0] !== chatId) return { state: "unavailable", deliveries: [] };
	const [stored, operations] = await Promise.all([
		storageService.loadProject({ id: projectId }),
		projectOperations<StoredOperation<SemanticCard>>(projectId),
	]);
	if (!stored) return { state: "unavailable", deliveries: [] };
	const journal = operations.filter(row => row.projectId === projectId && row.operationId.startsWith("semantic-revision/") &&
		row.receipt.confirmationSource?.id === operationId && row.input?.projectMessageId === operationId);
	const tasks = new Set([worker.taskId, requestedTask, turn?.taskId, ...journal.map(row => row.input?.taskId)]
		.filter((id): id is string => typeof id === "string" && !!id));
	const [taskId] = tasks;
	if (tasks.size !== 1 || (turn && turn.projectId !== projectId))
		return { state: "unavailable", deliveries: [] };
	const scope = { projectId, taskId, chatId, operationId };
	const { runs, versions } = await readProjectEditRecords(scope);
	const deliveries = new Map<string, DeliveryRef>();
	for (const version of versions) {
		try {
			const actual = readSemanticTimeline({ scene: version.snapshot.scene, arrangement: version.arrangement, operationId: version.operationId });
			if (version.snapshot.scene.id === version.sceneId && actual.revision === version.revision)
				deliveries.set(version.operationId, { projectId, taskId, sceneId: version.sceneId, number: version.number, operationId: version.operationId });
		} catch { /* Invalid version snapshots remain pending. */ }
	}
	const attempts = new Map(journal.map(row => [row.receipt.runId, row]));
	const scenes = stored.project.scenes.filter(scene => {
		const marker = scene.tracks.main.adSemanticGeneration;
		return marker?.projectId === projectId && marker.taskId === taskId &&
			(marker.operationId.startsWith(operationId + "/edit/") || attempts.has(marker.operationId) ||
				runs.some(run => run.operationId === marker.operationId));
	});
	for (const run of runs) {
		signal.throwIfAborted();
		const row = attempts.get(run.operationId);
		const saved = deliveries.get(run.operationId);
		const scene = scenes.find(item => item.id === run.sceneId && item.tracks.main.adSemanticGeneration?.operationId === run.operationId);
		if ((!saved && !scene) || (saved && row?.receipt.status === "completed") || !row?.input || row.input.sceneId !== run.sceneId ||
			row.input.projectStepSignature !== run.edit?.projectStep?.signature || row.operationId !== "semantic-revision/" + run.operationId) continue;
		const receipt = await runEditorTool({
			...row.receipt, input: row.input, operationId: row.operationId,
			execute: async () => { throw new Error("恢复仅核对原工作轨。"); },
			reconcile: async () => {
				signal.throwIfAborted();
				if (saved?.sceneId === run.sceneId) return { result: "success", value: saved };
				const current = (await storageService.loadProject({ id: projectId }))?.project.scenes.find(item => item.id === run.sceneId);
				if (!current) return;
				const value = await recordSavedSemanticRevision(run, current, editor.media.getAssets());
				return { result: "success", value };
			},
		});
		if (receipt.status === "completed" && receipt.value?.operationId === run.operationId &&
			receipt.value.sceneId === run.sceneId && receipt.value.taskId === taskId)
			deliveries.set(run.operationId, { projectId, ...receipt.value });
	}
	for (const delivery of deliveries.values()) {
		const version = await readSemanticVersion({ projectId, taskId, number: delivery.number });
		const edit = version?.operationId === delivery.operationId ? version.edit : undefined;
		if (!edit?.editSupplement) continue;
		const changes = await readSemanticEditChanges({ projectId, taskId }, { operationId: delivery.operationId,
			version: delivery.number, baselineVersion: edit.baselineVersion }).catch(() => undefined);
		if (changes?.changes.length) await saveEditSupplementReceipt(edit.editSupplement, { ...delivery, version: delivery.number }).catch(() => undefined);
	}
	const unverifiedWrites = versions.some(version => !deliveries.has(version.operationId)) ||
		journal.some(row => !deliveries.has(row.receipt.runId)) ||
		scenes.some(scene => !deliveries.has(scene.tracks.main.adSemanticGeneration!.operationId));
	let baseline: EditWorkerBaseline | undefined;
	let serverInactive = false;
	if (!unverifiedWrites && !deliveries.size) {
		const latest = await readLatestSemanticVersion({ projectId, taskId });
		const priorRefs = runs.flatMap(({ edit }) => edit ? [{
			projectId, taskId, version: edit.baselineVersion, sceneId: edit.baselineSceneId, revision: edit.baselineRevision,
		}] : []);
		const recorded = priorRefs[0];
		const oldBaseline = latest && (recorded && priorRefs.every(ref => matchesProjectRef(latest, ref)) ? recorded :
			!recorded && turn?.references.filter(isProjectObjectRef).find(ref => !ref.segmentId && matchesProjectRef(latest, ref)));
		const original = turn?.editRecoveryBaseline ?? (oldBaseline && { version: oldBaseline, workingRevision: oldBaseline.revision });
		const live = editor.scenes.getActiveSceneOrNull();
		const persisted = original && stored.project.scenes.find(item => item.id === original.version.sceneId);
		const originalTargetCurrent = !!original && !!latest && !!persisted && !!live &&
			editor.project.getActiveOrNull()?.metadata.id === projectId && stored.project.currentSceneId === live.id &&
			live.id === persisted.id && matchesProjectRef(latest, original.version) &&
			timelineRevision(live.tracks) === original.workingRevision && timelineRevision(persisted.tracks) === original.workingRevision;
		if (originalTargetCurrent) {
			baseline = original;
			const params = new URLSearchParams({ projectId, chatId, editOperationId: operationId });
			const response = await fetch("/api/ad-runtime/pi?" + params, { cache: "no-store", signal });
			serverInactive = response.ok && (await response.json()).editExecutionActive === false;
		}
	}
	const lastEditTool = turn?.receipts.findLast(receipt => receipt.name === "project_edit" || receipt.name === "project_search_assets");
	return {
		state: editRecoveryOutcome({ savedVersions: deliveries.size, unverifiedWrites,
			executionFinished: worker.state === "finished" && (!lastEditTool || lastEditTool.status === "completed"),
			originalTargetCurrent: !!baseline, serverInactive }),
		deliveries: [...deliveries.values()].sort((a, b) => a.number - b.number),
		baseline,
	};
}
