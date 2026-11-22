import type { LoopEvent } from "../../../../../rust/ad-script/turn-loop";
import { runtimeDatabase } from "./storage";
export interface RunEvent extends LoopEvent {
	projectId: string;
	runId: string;
	seq: number;
	timestamp: number;
}
export const runtimeEventName = "opencut-runtime-event";

export async function readTurnEvents(turnId: string): Promise<RunEvent[]> {
	const db = await runtimeDatabase();
	return new Promise((resolve, reject) => {
		const request = db
			.transaction("events")
			.objectStore("events")
			.index("run")
			.getAll(turnId);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
export async function appendRunEvent({
	projectId,
	runId,
	event,
}: {
	projectId: string;
	runId: string;
	event: LoopEvent;
}) {
	const db = await runtimeDatabase();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("events", "readwrite");
		const store = tx.objectStore("events");
		const rows = IDBKeyRange.bound(
			[projectId, runId, 0],
			[projectId, runId, Number.MAX_SAFE_INTEGER],
		);
		const prev = store.openCursor(rows, "prev");
		let row: RunEvent;
		prev.onsuccess = () => {
			row = {
				projectId,
				runId,
				seq: (prev.result?.value.seq ?? 0) + 1,
				timestamp: Date.now(),
				...event,
			};
			store.add(row);
		};
		tx.oncomplete = () => {
			window.dispatchEvent(new CustomEvent(runtimeEventName, { detail: row }));
			if (typeof BroadcastChannel !== "undefined") {
				const channel = new BroadcastChannel(runtimeEventName);
				channel.postMessage({ projectId, runId, seq: row.seq });
				channel.close();
			}
			resolve();
		};
		tx.onabort = () => reject(tx.error);
	});
}
export async function readRunEvents({
	projectId,
	runId,
	after = 0,
}: {
	projectId: string;
	runId?: string;
	after?: number;
}): Promise<RunEvent[]> {
	const db = await runtimeDatabase();
	return new Promise((resolve, reject) => {
		const store = db.transaction("events").objectStore("events");
		const request = runId
			? store.getAll(
					IDBKeyRange.bound(
						[projectId, runId, after],
						[projectId, runId, Number.MAX_SAFE_INTEGER],
						true,
					),
				)
			: store.index("project").getAll(projectId);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
