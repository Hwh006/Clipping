import type { ProjectMemorySource } from "../../../../../../rust/ad-script/project-memory";
import type { ProjectSlotRevision, ProjectSlots } from "../../../../../../rust/ad-script/project-slots";
import { chatDb } from "./chat-store";

interface SlotRecord { projectId: string; history: ProjectSlotRevision[] }

export async function readProjectSlots(projectId: string) {
	if (!projectId) return;
	const db = await chatDb();
	return new Promise<ProjectSlotRevision | undefined>((resolve, reject) => {
		const req: IDBRequest<SlotRecord | undefined> = db.transaction("projectSlots").objectStore("projectSlots").get(projectId);
		req.onsuccess = () => resolve(req.result?.history.at(-1));
		req.onerror = () => reject(req.error);
	});
}

export async function saveProjectSlots(projectId: string, revision: number, slots: ProjectSlots, source: ProjectMemorySource) {
	const db = await chatDb();
	return new Promise<ProjectSlotRevision | undefined>((resolve, reject) => {
		const tx = db.transaction("projectSlots", "readwrite");
		const store = tx.objectStore("projectSlots");
		const req: IDBRequest<SlotRecord | undefined> = store.get(projectId);
		let result: ProjectSlotRevision | undefined;
		req.onsuccess = () => {
			const history = req.result?.history ?? [];
			const current = history.at(-1);
			if (current?.source.chatId === source.chatId && current.source.messageId === source.messageId &&
				JSON.stringify([current.productId, current.skuId, current.assetScope]) === JSON.stringify([slots.productId, slots.skuId, slots.assetScope])) {
				result = current;
				return;
			}
			if ((current?.revision ?? 0) !== revision) return;
			result = { ...slots, revision: revision + 1, source };
			store.put({ projectId, history: [...history, result] });
		};
		tx.oncomplete = () => resolve(result);
		tx.onabort = () => reject(tx.error);
	});
}
