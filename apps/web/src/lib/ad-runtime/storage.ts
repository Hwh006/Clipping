const DB_NAME = "opencut-ad-runtime";
let database: Promise<IDBDatabase> | undefined;
export function runtimeDatabase() {
	return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 2);
		request.onupgradeneeded = ({ oldVersion }) => {
			if (oldVersion === 0) {
				request.result.createObjectStore("operations", {
					keyPath: ["projectId", "operationId"],
				});
				request.result
					.createObjectStore("events", {
						keyPath: ["projectId", "runId", "seq"],
					})
					.createIndex("project", "projectId");
			}
			request.transaction!.objectStore("events").createIndex("run", "runId");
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
