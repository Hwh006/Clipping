import { slotChangeProduct, type ProductionSlotChange } from "../../../../../../rust/ad-script/project-slots";
import { readWorkTrack } from "@/lib/ad-timeline/production-track";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import type { EditorCore } from "@/core";
import { storyboardDatabase } from "./task-store";
import { readSemanticRun, type SemanticRun } from "./semantic-ledger";
import { readProjectSlots } from "./project-slot-store";
import { workerExecutions } from "./worker-executions";

export async function affectedProductionSlots(projectId: string) {
	const byOperation = new Map<string, Awaited<ReturnType<typeof workerExecutions>>[number]>();
	for (const row of await workerExecutions({ projectId })) {
		if (row.kind !== "production" || !row.productionId || !row.taskId) continue;
		const previous = byOperation.get(row.operationId);
		if (!previous || row.live && !previous.live || row.live === previous.live &&
			(row.startedAt ?? row.updatedAt) > (previous.startedAt ?? previous.updatedAt)) byOperation.set(row.operationId, row);
	}
	const records = await Promise.all([...byOperation.values()].map(async row => {
		const run = await readSemanticRun({ projectId, operationId: row.operationId });
		if (run?.taskId !== row.taskId || !run || run.productionId !== row.productionId || run.edit) return;
		return { executionId: row.id, chatId: run.chatId, projectId, taskId: run.taskId, productionId: run.productionId,
			operationId: run.operationId, live: row.live, closed: row.closed, state: row.state, skuId: run.skuId,
			currentRevision: run.projectSlots?.revision, savedVersion: run.track?.verifiedVersion,
			pendingWrite: Boolean(run.track?.pending || run.track?.finalizing), goal: run.instruction.slice(0, 240) };
	}));
	return records.flatMap(record => record ? [record] : []);
}

const key = ({ projectId, operationId }: Pick<SemanticRun, "projectId" | "operationId">) =>
	["production-slot-change", projectId, operationId];

export async function readProductionSlotChange(run: Pick<SemanticRun, "projectId" | "operationId" | "taskId" | "productionId" | "slotChangeId" | "rejectedSlotChangeId">) {
	const db = await storyboardDatabase();
	const pending = await new Promise<ProductionSlotChange | undefined>((resolve, reject) => {
		const request = db.transaction("storyboardWrites").objectStore("storyboardWrites").get(key(run));
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	return pending && pending.id !== run.slotChangeId && pending.id !== run.rejectedSlotChangeId &&
		pending.taskId === run.taskId && pending.productionId === run.productionId
		? pending : undefined;
}

export async function recordProductionSlotChange(change: ProductionSlotChange) {
	const db = await storyboardDatabase();
	return new Promise<ProductionSlotChange>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const previous = store.get(key(change));
		let result: ProductionSlotChange;
		previous.onsuccess = () => {
			const existing: ProductionSlotChange | undefined = previous.result;
			const duplicate = existing && existing.taskId === change.taskId && existing.slots.revision === change.slots.revision &&
				existing.confirmation.messageId === change.confirmation.messageId && existing.mode === change.mode;
			result = duplicate || existing && existing.slots.revision > change.slots.revision ? existing : change;
			if (result === change) store.put(change, key(change));
		};
		tx.oncomplete = () => resolve(result);
		tx.onabort = () => reject(tx.error);
	});
}

export async function applyProductionSlotChange(run: SemanticRun, change: ProductionSlotChange, editor: EditorCore, savedVersion?: number) {
	const head = await readProjectSlots(run.projectId);
	if (head?.revision !== change.slots.revision) throw new Error("项目槽位已再次变化，请核对当前修订和调整范围。");
	const product = slotChangeProduct(change, run);
	if (!product.skuId || (product.different && change.mode === "remaining"))
		throw new Error("按新商品规格调整需选定实际规格，确认按新规格重剪为新版本。");
	if (run.track?.pending || run.track?.finalizing || run.track?.decision)
		return false;
	if (change.mode === "remaining" && (savedVersion || run.track?.verifiedVersion || !run.track && run.arrangement))
		throw new Error("这项任务已保存。请指定是否按项目新要求调整原作品，并保留原版本。");
	const previous = await readWorkTrack({ editor, projectId: run.projectId, sceneId: run.sceneId });
	const lastWrite = run.track?.writes.at(-1);
	if (change.mode === "remaining" && lastWrite &&
		(!previous || previous.tracks.main.adSemanticGeneration?.revision !== lastWrite.revision ||
			timelineRevision(previous.tracks) !== lastWrite.revision))
		throw new Error("项目工作轨与原写入回执不同，请核对实际保存状态。");
	if (change.mode === "new_version") {
		run.priorSlotScenes = [...(run.priorSlotScenes ?? []), { sceneId: run.sceneId, slotChangeId: run.slotChangeId,
			productId: run.productId, skuId: run.skuId, version: savedVersion ?? run.track?.verifiedVersion,
			mediaTaskId: run.mediaTaskId, revision: previous?.tracks.main.adSemanticGeneration?.revision }];
		run.sceneId = crypto.randomUUID();
		run.track = undefined;
		run.rolling = undefined;
		run.arrangement = undefined;
		run.prepared = undefined;
		run.generationApproval = undefined;
		run.narrationSource = undefined;
		run.narrationFingerprint = undefined;
		run.n4SkillFingerprint = undefined;
		run.n4SkillVersion = undefined;
		run.selectionTraces = undefined;
		run.selections = undefined;
		run.executor = undefined;
		if (product.different) {
			run.mediaTaskId = run.taskId + "/slots/" + change.id;
			if (run.manuscript) run.manuscript = { ...run.manuscript,
				copy: { ...run.manuscript.copy, skuId: product.skuId, visualNeeds: undefined } };
			if (run.request.mode === "adopt") run.request = { ...run.request,
				copy: { ...run.request.copy, visualNeeds: undefined } };
		}
	} else {
		const written = new Set(run.track?.writes.map(row => row.segmentId));
		run.selections = run.selections?.filter(row => written.has(row.segmentId));
		if (run.track) {
			run.track.gap = undefined;
			run.track.repair = undefined;
		}
	}
	run.projectSlots = change.slots;
	run.productId = product.productId;
	run.skuId = product.skuId;
	run.slotChangeId = change.id;
	run.workbenchWait = undefined;
	return true;
}
