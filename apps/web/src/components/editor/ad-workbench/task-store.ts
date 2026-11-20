import type { AdClip, AdShot } from "@/lib/ad-script";
import type { AdTimelineReceipt } from "@/lib/ad-timeline";

export type Focus = "使用演示" | "外观展示";
export type Engine = "local" | "codex";
export type QueryFailures = Record<
	string,
	{ attempts: number; reason: string }
>;
export interface Storyboard {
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
	receipt?: AdTimelineReceipt;
	pendingOrder?: string[];
	pendingShotIds?: string[];
	replacementTargets?: Record<string, string>;
}

let opening: Promise<IDBDatabase> | undefined;
function database() {
	if (!opening) {
		opening = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-storyboards", 1);
			request.onupgradeneeded = () => {
				const store = request.result.createObjectStore("tasks", {
					keyPath: "id",
				});
				store.createIndex("project", "projectId");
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
	const db = await database();
	return new Promise((resolve, reject) => {
		const request = db
			.transaction("tasks")
			.objectStore("tasks")
			.index("project")
			.getAll(projectId);
		request.onsuccess = () =>
			resolve(
				(request.result as AdTask[]).sort((a, b) => b.updatedAt - a.updatedAt),
			);
		request.onerror = () => reject(request.error);
	});
}

export async function saveTask(task: AdTask): Promise<AdTask> {
	const db = await database();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("tasks", "readwrite");
		const store = tx.objectStore("tasks");
		const prior = store.get(task.id);
		let conflict = false;
		const next = {
			...task,
			revision: task.revision + 1,
			updatedAt: Date.now(),
		};
		prior.onsuccess = () => {
			if ((prior.result?.revision ?? 0) !== task.revision) {
				conflict = true;
				tx.abort();
			} else store.put(next);
		};
		tx.oncomplete = () => resolve(next);
		tx.onabort = () =>
			reject(
				conflict
					? new Error("分镜已在另一处更新。请核对最新内容，再提交本次修改。")
					: (tx.error ?? new Error("脚本保存失败，请检查浏览器可用空间。")),
			);
	});
}
