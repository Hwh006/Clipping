import type { SemanticCopy } from "../../../../../../rust/ad-script/semantic-cut";
import { storyboardDatabase } from "./task-store";

export interface ManuscriptRecord {
	projectId: string;
	chatId: string;
	messageId: string;
	revision: number;
	parentRevision?: number;
	productId: string;
	skuId: string;
	copy: SemanticCopy;
	sources: { productName: string; skuName: string; sellingPoints?: string; skuDescription?: string;
		clips: { id: string; assetId?: string; publishRevision?: string; from: number; to: number }[] };
}

type Identity = Pick<ManuscriptRecord, "projectId" | "chatId">;
async function read<T>(key: IDBValidKey): Promise<T | undefined> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const request = db.transaction("storyboardWrites").objectStore("storyboardWrites").get(key);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export function readManuscript({ projectId, chatId }: Identity, selector: number | "latest" | "adopted" | `operation/${string}` = "latest") {
	return read<ManuscriptRecord>(["chat-manuscript", projectId, chatId, selector]);
}

export async function saveManuscript(record: ManuscriptRecord, expectedLatest: number) {
	const db = await storyboardDatabase();
	const key = ["chat-manuscript", record.projectId, record.chatId];
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const prior = store.get([...key, record.revision]);
		const current = store.get([...key, "latest"]);
		current.onsuccess = () => {
			if (prior.result?.messageId === record.messageId) return;
			if (prior.result || (current.result?.revision ?? 0) !== expectedLatest || record.revision !== expectedLatest + 1) {
				tx.abort();
				return;
			}
			store.add(record, [...key, record.revision]);
			store.add(record, [...key, "operation/" + record.messageId]);
			store.put(record, [...key, "latest"]);
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error("会话稿已更新，请按最新稿件重试。"));
	});
	const saved = await readManuscript(record, record.revision);
	if (saved?.messageId !== record.messageId) throw new Error("稿件写入结果待核对。");
	return saved;
}

export async function adoptManuscript(record: ManuscriptRecord, userMessageId: string) {
	const db = await storyboardDatabase();
	const key = ["chat-manuscript", record.projectId, record.chatId];
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const saved = store.get([...key, record.revision]);
		saved.onsuccess = () => {
			if (saved.result?.messageId !== record.messageId) { tx.abort(); return; }
			store.put({ ...saved.result, adoptedBy: userMessageId }, [...key, "adopted"]);
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error("无法核对本次选定的会话稿。"));
	});
}
