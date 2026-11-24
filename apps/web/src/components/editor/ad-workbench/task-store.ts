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
export interface PublishedRef {
	number: number;
	operationId: string;
	sceneId: string;
	revision: string;
	createdAt: number;
}

export interface PublishedTimeline {
	scene: import("@/timeline/types").TScene;
	settings: import("@/project/types").TProjectSettings;
}
export interface PublishedStoryboard extends PublishedTimeline {
	task: AdTask;
	version: PublishedRef;
}

export interface AdTask extends Storyboard {
	conversationId?: string;
	versions?: PublishedRef[];
	unpublished?: boolean;
	parentVersion?: number;
	adjustments?: import("@/lib/ad-timeline/adjustments").TimelineAdjustment[];
	durationConstraint?: import("../../../../../../rust/ad-script/duration-constraint").DurationConstraint;
	conditions?: import("../../../../../../rust/ad-script/conditions").Conditions;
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

export function workingParent(task: AdTask) {
	const published = task.versions?.findLast((version) => version.sceneId === task.sceneId);
	return published?.number ?? task.parentVersion ?? task.versions?.at(-1)?.number;
}

export function detachDraft(task: AdTask) {
	return { ...task, parentVersion: workingParent(task), unpublished: true,
		sceneId: undefined, initial: undefined, receipt: undefined, generationOperationId: undefined,
		pendingOrder: undefined, pendingCaption: undefined, pendingShotIds: undefined, replacementTargets: undefined };
}

/** Only the creative inputs belong to a historical version. Identity, revision and ledgers belong to the current task. */
export function versionContent(task: AdTask) {
	const script = task.initial ?? task;
	return {
		query: task.query, existingScript: task.existingScript, engine: task.engine,
		productId: task.productId, productName: task.productName, skuId: task.skuId, skuName: task.skuName,
		conditions: task.conditions, durationConstraint: task.durationConstraint, trial: task.trial, failures: task.failures,
		adoptedCopy: script.adoptedCopy, timing: script.timing, shots: script.shots, clips: script.clips,
		focus: script.focus, focusSuggested: script.focusSuggested, method: script.method, coverage: script.coverage,
	};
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
	publication,
}: {
	task: AdTask;
	publication?: PublishedTimeline;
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
				if (publication) {
					const marker = publication.scene.tracks.main.adGeneration;
					if (!marker || !task.receipt || marker.operationId !== task.generationOperationId ||
						marker.revision !== task.receipt.revision || task.sceneId !== publication.scene.id) {
						error = new Error("生成回执与已保存场景不一致，版本尚未发布。");
						tx.abort();
						return;
					}
					const versions = existing?.versions ?? [];
					const version = { number: (versions.at(-1)?.number ?? 0) + 1, operationId: marker.operationId,
						sceneId: publication.scene.id, revision: marker.revision, createdAt: saved.updatedAt };
					saved = { ...saved, unpublished: false, versions: [...versions, version] };
					receipts.add({ ...publication, task: saved, version } satisfies PublishedStoryboard,
						["version", task.projectId, task.id, version.number]);
				}
				receipts.add(saved, ["draft", task.projectId, task.id, saved.revision]);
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

export async function readStoryboardSnapshot<T extends "version" | "draft">({
	kind, projectId, taskId, revision,
}: { kind: T; projectId: string; taskId: string; revision: number }): Promise<(T extends "version" ? PublishedStoryboard : AdTask) | undefined> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const read = db.transaction("storyboardWrites").objectStore("storyboardWrites")
			.get([kind, projectId, taskId, revision]);
		read.onsuccess = () => resolve(read.result);
		read.onerror = () => reject(read.error);
	});
}
