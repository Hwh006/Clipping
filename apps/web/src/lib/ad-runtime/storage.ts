const DB_NAME = "opencut-ad-runtime";
let database: Promise<IDBDatabase> | undefined;
export function runtimeDatabase() {
	return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 4);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains("operations"))
				db.createObjectStore("operations", { keyPath: ["projectId", "operationId"] });
			const events = db.objectStoreNames.contains("events") ? request.transaction!.objectStore("events")
				: db.createObjectStore("events", { keyPath: ["projectId", "runId", "seq"] });
			if (!events.indexNames.contains("project")) events.createIndex("project", "projectId");
			if (!events.indexNames.contains("run")) events.createIndex("run", "runId");
			if (!db.objectStoreNames.contains("draftCheckpoints"))
				db.createObjectStore("draftCheckpoints", { keyPath: "messageId" });
			if (!db.objectStoreNames.contains("pausedTurns"))
				db.createObjectStore("pausedTurns", { keyPath: "messageId" });
		};
		request.onsuccess = () => {
			request.result.onversionchange = () => {
				request.result.close();
				database = undefined;
			};
			resolve(request.result);
		};
		request.onerror = () => {
			database = undefined;
			reject(request.error);
		};
	}));
}
export async function readOperation<T>(
	key: IDBValidKey,
): Promise<T | undefined> {
	const db = await runtimeDatabase();
	return new Promise((resolve, reject) => {
		const request = db
			.transaction("operations")
			.objectStore("operations")
			.get(key);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
export async function storeOperation(value: unknown): Promise<void> {
	const db = await runtimeDatabase();
	await new Promise<void>((resolve, reject) => {
		const transaction = db.transaction("operations", "readwrite");
		transaction.objectStore("operations").put(value);
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error);
	});
}
export async function projectOperations<T>(projectId: string): Promise<T[]> {
	const db = await runtimeDatabase();
	return new Promise((resolve, reject) => {
		const request = db
			.transaction("operations")
			.objectStore("operations")
			.getAll(IDBKeyRange.bound([projectId], [projectId, []]));
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}


export interface DraftCheckpoint {
	messageId: string;
	conversationId: string;
	projectId: string;
	draftId: string;
	revision: number;
	engine: "local" | "codex";
	brief: import("../../../../../rust/ad-script/chat").PendingAdBrief;
	trial?: { queryId: string; skuId: string; criteria: string; clipIds: string[]; searchedAssetIds: string[]; pendingAssetIds: string[] };
	adoptedCopy?: import("../../../../../rust/ad-script/copy").AdoptedCopy;
	result?: import("../../../../../rust/ad-script/types").DraftResult;
	completed: Record<string, import("../../../../../rust/ad-script/types").AdShot>;
	reply?: { taskId: string; text: string };
}

export async function readDraftCheckpoint(messageId: string): Promise<DraftCheckpoint | undefined> {
	const db = await runtimeDatabase();
	return new Promise((resolve, reject) => {
		const req = db.transaction("draftCheckpoints").objectStore("draftCheckpoints").get(messageId);
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

export async function updateDraftCheckpoint({ messageId, update }: { messageId: string; update: (prior?: DraftCheckpoint) => DraftCheckpoint }) {
	const db = await runtimeDatabase();
	return new Promise<DraftCheckpoint>((resolve, reject) => {
		const tx = db.transaction("draftCheckpoints", "readwrite");
		const store = tx.objectStore("draftCheckpoints");
		const req = store.get(messageId);
		let saved: DraftCheckpoint;
		req.onsuccess = () => {
			saved = update(req.result);
			store.put(saved);
		};
		tx.oncomplete = () => resolve(saved);
		tx.onabort = () => reject(tx.error ?? Error("未能保存单镜进度。"));
	});
}

export async function pauseTurn(messageId: string) {
	const db = await runtimeDatabase();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("pausedTurns", "readwrite");
		tx.objectStore("pausedTurns").put({ messageId, at: Date.now() });
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error);
	});
}

/** A new explicit click may continue this same operation after a user stop. */
export async function continueTurn(messageId: string) {
	const db = await runtimeDatabase();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("pausedTurns", "readwrite");
		const store = tx.objectStore("pausedTurns");
		const read = store.get(messageId);
		read.onsuccess = () => {
			if (read.result && !read.result.continuedAt) store.put({ ...read.result, continuedAt: Date.now() });
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error);
	});
}

export async function pausedAt(messageId: string): Promise<number | undefined> {
	const db = await runtimeDatabase();
	return new Promise((resolve, reject) => {
		const req = db.transaction("pausedTurns").objectStore("pausedTurns").get(messageId);
		req.onsuccess = () => resolve(req.result?.continuedAt ? undefined : req.result?.at);
		req.onerror = () => reject(req.error);
	});
}
