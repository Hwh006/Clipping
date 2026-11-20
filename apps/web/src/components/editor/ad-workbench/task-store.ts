import type { AdClip, AdShot, DraftResult } from "@/lib/ad-script";
import type { AdTimelineReceipt } from "@/lib/ad-timeline";

export type Focus = "使用演示" | "外观展示";
export type Engine = "local" | "codex";
export type QueryFailures = Record<
	string,
	{ attempts: number; reason: string }
>;
export interface Storyboard {
	adoptedCopy?: DraftResult["adoptedCopy"];
	timing?: DraftResult["timing"];
	shots: AdShot[];
	focus: Focus;
	focusSuggested: boolean;
	method: string;
	coverage?: { goal: string; candidateCount: number }[];
}
export interface AdTask extends Storyboard {
	id: string;
	projectId: string;
	revision: number;
	updatedAt: number;
	query: string;
	existingScript?: string;
	productId: string;
	productName: string;
	skuId: string;
	skuName: string;
	engine: Engine;
	clips: Record<string, AdClip>;
	failures: QueryFailures;
	initial?: Storyboard & { clips: Record<string, AdClip> };
	sceneId?: string;
	generationOperationId?: string;
	draftOperationId?: string;
	receipt?: AdTimelineReceipt;
	trial?: {
		queryId: string;
		skuId: string;
		criteria: string;
		clipIds: string[];
		searchedAssetIds: string[];
		pendingAssetIds: string[];
	};
	pendingOrder?: string[];
	pendingCaption?: { rowId: string; elementId: string; text: string };
	pendingShotIds?: string[];
	replacementTargets?: Record<string, string>;
}

let opening: Promise<IDBDatabase> | undefined;
export function storyboardDatabase() {
	if (!opening) {
		opening = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-storyboards", 3);
			request.onupgradeneeded = () => {
				const db = request.result;
				const tasks = db.objectStoreNames.contains("tasks")
					? request.transaction!.objectStore("tasks")
					: db.createObjectStore("tasks", { keyPath: "id" });
				if (!tasks.indexNames.contains("project"))
					tasks.createIndex("project", "projectId");
				if (!db.objectStoreNames.contains("projectQueues"))
					db.createObjectStore("projectQueues", { keyPath: "messageId" });
				if (!db.objectStoreNames.contains("storyboardWrites"))
					db.createObjectStore("storyboardWrites");
			};
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					opening = undefined;
				};
				resolve(db);
			};
			request.onerror = () => {
				opening = undefined;
				reject(request.error);
			};
		});
	}
	return opening;
}

export async function loadTasks(projectId: string): Promise<AdTask[]> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const request: IDBRequest<AdTask[]> = db
			.transaction("tasks")
			.objectStore("tasks")
			.index("project")
			.getAll(projectId);
		request.onsuccess = () =>
			resolve(request.result.sort((a, b) => b.updatedAt - a.updatedAt));
		request.onerror = () => reject(request.error);
	});
}

export async function saveTask({
	task,
	operationId,
}: {
	task: AdTask;
	operationId?: string;
}): Promise<AdTask> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(["tasks", "storyboardWrites"], "readwrite");
		const store = tx.objectStore("tasks");
		const receipts = tx.objectStore("storyboardWrites");
		const key = operationId && [task.projectId, task.id, operationId];
		let error: Error | undefined;
		let saved: AdTask;
		function write() {
			const prior: IDBRequest<AdTask | undefined> = store.get(task.id);
			prior.onsuccess = () => {
				const existing: AdTask | undefined = prior.result;
				if (
					(existing && existing.projectId !== task.projectId) ||
					(existing?.revision ?? 0) !== task.revision
				) {
					error = new Error(
						"分镜已在另一处更新，当前修订 " +
							(existing?.projectId === task.projectId ? existing.revision : 0) +
							"。请核对最新内容。",
					);
					tx.abort();
					return;
				}
				saved = { ...task, revision: task.revision + 1, updatedAt: Date.now() };
				store.put(saved);
				if (key) receipts.add(saved, key);
			};
		}
		if (key) {
			const replay = receipts.get(key);
			replay.onsuccess = () => {
				if (replay.result) saved = replay.result;
				else write();
			};
		} else write();
		tx.oncomplete = () => resolve(saved);
		tx.onabort = () =>
			reject(
				error ?? tx.error ?? new Error("脚本保存失败，请检查浏览器可用空间。"),
			);
	});
}
