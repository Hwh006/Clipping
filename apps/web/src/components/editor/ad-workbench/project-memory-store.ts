import { changeProjectMemory, currentProjectMemory, type ProjectMemory, type ProjectMemoryChange, type ProjectMemoryRef,
	type ProjectMemorySource } from "../../../../../../rust/ad-script/project-memory";
import { chatDb } from "./chat-store";

export async function readProjectMemory(projectId: string, { id, history, offset = 0 }: {
	id?: string; history?: boolean; offset?: number;
} = {}) {
	const db = await chatDb();
	const records = await new Promise<ProjectMemory[]>((resolve, reject) => {
		const request = db.transaction("projectMemory").objectStore("projectMemory").index("project").getAll(projectId);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	if (id) {
		const record = records.find(item => item.id === id);
		return record ? { memory: currentProjectMemory(record), ...(history && {
			history: record.revisions.slice(offset, offset + 25), nextOffset: offset + 25 < record.revisions.length ? offset + 25 : null,
		}) } : { memory: null };
	}
	const effective = records.map(currentProjectMemory).filter(item => item.status === "effective")
		.sort((a, b) => a.id.localeCompare(b.id));
	return { memories: effective.slice(offset, offset + 25), nextOffset: offset + 25 < effective.length ? offset + 25 : null };
}

export async function writeProjectMemory(projectId: string, change: ProjectMemoryChange, source: ProjectMemorySource) {
	const db = await chatDb();
	return new Promise((resolve: (value: ReturnType<typeof changeProjectMemory>) => void, reject) => {
		const tx = db.transaction("projectMemory", "readwrite");
		const store = tx.objectStore("projectMemory");
		const request = store.index("project").getAll(projectId);
		let result: ReturnType<typeof changeProjectMemory>;
		request.onsuccess = () => {
			result = changeProjectMemory({ projectId, records: request.result, change, source,
				id: crypto.randomUUID(), recordedAt: Date.now() });
			if ("record" in result && result.changed) store.put(result.record);
		};
		tx.oncomplete = () => resolve(result);
		tx.onabort = () => reject(tx.error);
	});
}

export async function selectedProjectMemory(projectId: string, references: readonly ProjectMemoryRef[] = []) {
	if (!projectId) return [];
	const selected = await Promise.all(references.map(async ref => {
		const result = await readProjectMemory(projectId, { id: ref.id });
		return "memory" in result && result.memory?.status === "effective" && result.memory.revision === ref.revision
			? result.memory : undefined;
	}));
	return selected.flatMap(memory => memory ? [{
		id: memory.id, revision: memory.revision, content: memory.content.slice(0, 250), scope: memory.scope.slice(0, 160),
		source: { chatId: memory.source.chatId, messageId: memory.source.messageId },
	}] : []);
}
