import { productionTarget, type ManuscriptReference } from "../../../../../../rust/ad-script/production";
import { suppliedCopyReply } from "../../../../../../rust/ad-script/production-request";
import type { SemanticCopy } from "../../../../../../rust/ad-script/semantic-cut";
import { semanticCutRequest } from "../../../../../../rust/ad-script/semantic-request";
import type { Chat } from "./chat-sidebar";
import { chatDb } from "./chat-store";
import { storyboardDatabase } from "./task-store";

export interface ManuscriptRecord {
	projectId: string;
	chatId: string;
	messageId: string;
	sourceMessageId?: string;
	adoptedBy?: string;
	/** Older numbered drafts acquire a stable source task when read. */
	taskId?: string;
	revision: number;
	parentRevision?: number;
	productId?: string;
	skuId?: string;
	request: string;
	copy: Omit<SemanticCopy, "skuId"> & { skuId?: string };
	sources: { productName?: string; skuName?: string; sellingPoints?: string; skuDescription?: string;
		clips: { id: string; assetId?: string; publishRevision?: string; from: number; to: number }[] };
}

type Identity = Pick<ManuscriptRecord, "projectId" | "chatId">;
type StoredReference = ManuscriptReference & Pick<ManuscriptRecord, "projectId">;
async function read<T>(key: IDBValidKey): Promise<T | undefined> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const request = db.transaction("storyboardWrites").objectStore("storyboardWrites").get(key);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function readConversationRef(chatId: string, selector: string) {
	const ref = await read<StoredReference>(["conversation-manuscript", chatId, selector]);
	if (!ref) return;
	const record = await read<ManuscriptRecord>(["chat-manuscript", ref.projectId, chatId, ref.revision]);
	return record?.messageId === ref.messageId ? record : undefined;
}

export async function readManuscript({ projectId, chatId }: Identity, selector: number | "latest" | "adopted" | `operation/${string}` = "latest") {
	const key = ["chat-manuscript", projectId, chatId];
	const record = await read<ManuscriptRecord>([...key, selector]);
	if (record || typeof selector !== "string" || !selector.startsWith("operation/")) return record;
	const crossProject = await readConversationRef(chatId, selector);
	if (crossProject) return crossProject;
	// Historical drafts have numbered revisions but no operation index.
	const messageId = selector.slice("operation/".length);
	const db = await storyboardDatabase();
	return new Promise<ManuscriptRecord | undefined>((resolve, reject) => {
		const store = db.transaction("storyboardWrites").objectStore("storyboardWrites");
		const request = store.openCursor(IDBKeyRange.bound([...key, 1], [...key, Number.MAX_SAFE_INTEGER]), "prev");
		request.onsuccess = () => {
			const entry = request.result;
			if (!entry || entry.value.messageId === messageId) return resolve(entry?.value);
			entry.continue();
		};
		request.onerror = () => reject(request.error);
	});
}

async function getConversation(chatId: string) {
	const db = await chatDb();
	return new Promise<Chat | undefined>((resolve, reject) => {
		const request = db.transaction("chats").objectStore("chats").get(chatId);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/** A message ref can cross projects within the same chat. Local version numbers alone are not global IDs. */
export async function conversationManuscript(chatId: string, selector: "latest" | number | `operation/${string}` = "latest") {
	if (typeof selector === "string") {
		const exact = await readConversationRef(chatId, selector);
		if (exact) return exact;
	}
	// Resolve old rows from this chat's actual reply references, most recent first.
	const chat = await getConversation(chatId);
	if (!chat) return;
	for (const message of [...chat.messages].reverse()) {
		const ref = message.manuscriptRef ?? message.queryTask?.receipt?.result?.manuscriptRef;
		if (!ref || typeof selector === "string" && selector !== "latest" && selector !== "operation/" + ref) continue;
		const draft = await readManuscript({ chatId, projectId: message.projectId ?? chat.projectId }, `operation/${ref}`);
		if (draft && (typeof selector !== "number" || draft.revision === selector)) return draft;
	}
}

export async function saveConversationManuscript({ chatId, sourceMessageId, rawText, text }: {
	chatId: string; sourceMessageId: string; rawText: string; text: string;
}) {
	const start = rawText.indexOf(text);
	if (!sourceMessageId || !text.trim() || text.length > 20000 || start === -1)
		throw new Error("无法在指定来源消息中核对完整稿件原文。");
	const canonical = semanticCutRequest(rawText).copy ?? suppliedCopyReply(rawText) ?? rawText;
	const source = `raw/${sourceMessageId}`;
	const messageId = text === canonical ? source : `${source}/${start}-${start + text.length}`;
	return writeManuscript({
		projectId: "", chatId, messageId, sourceMessageId,
		revision: 0, request: rawText, copy: { text, source: "user", retain: [], revision: 0 }, sources: { clips: [] },
	});
}

async function readOriginalsBySource(chatId: string) {
	const db = await storyboardDatabase();
	return new Promise<Map<string, ManuscriptRecord[]>>((resolve, reject) => {
		const store = db.transaction("storyboardWrites").objectStore("storyboardWrites");
		const range = IDBKeyRange.bound(["chat-manuscript", "", chatId, 1], ["chat-manuscript", "", chatId, Number.MAX_SAFE_INTEGER]);
		const request: IDBRequest<ManuscriptRecord[]> = store.getAll(range);
		request.onsuccess = () => {
			const originals = new Map<string, ManuscriptRecord[]>();
			for (const record of request.result) {
				if (!record.sourceMessageId) continue;
				const variants = originals.get(record.sourceMessageId) ?? [];
				variants.push(record);
				originals.set(record.sourceMessageId, variants);
			}
			resolve(originals);
		};
		request.onerror = () => reject(request.error);
	});
}

export async function resolveManuscriptReference({ chatId, projectIds, reference }: {
	chatId: string; projectIds: readonly string[]; reference: ManuscriptReference;
}) {
	const record = await conversationManuscript(chatId, `operation/${reference.messageId}`);
	return record?.chatId === chatId && record.revision === reference.revision &&
		(!record.projectId || projectIds.includes(record.projectId)) ? record : undefined;
}

/** Legacy drafts are linked by their actual chat rows, and identifiable old pasted originals can be recovered there. */
export async function conversationManuscriptCandidates({ chatId, projectIds, recentMessageIds, recentOnly = false }: {
	chatId: string; projectIds: readonly string[]; recentMessageIds?: readonly string[]; recentOnly?: boolean;
}) {
	const [chat, originals, legacyAdoptions] = await Promise.all([
		getConversation(chatId), readOriginalsBySource(chatId),
		Promise.all(projectIds.map(projectId => readManuscript({ chatId, projectId }, "adopted"))),
	]);
	if (!chat) return [];
	const messages = chat.messages;
	const rowsById = new Map(messages.map(row => [row.id, row]));
	const recent = new Set(recentMessageIds ?? messages.filter(row => row.role === "user" && !row.queryTask && !row.projectBatch).slice(-5).map(row => row.id));
	const drafts = new Map<string, { record: ManuscriptRecord; sourceMessageId: string; recent: boolean }>();
	let priorUserId: string | undefined;
	for (const row of messages) {
		if (row.role === "user" && !row.queryTask && !row.projectBatch) priorUserId = row.id;
		const sourceMessageId = row.sourceMessageId ?? row.queryTask?.parentId ?? row.projectBatch?.parent ?? priorUserId ?? row.id;
		const isRecent = recent.has(sourceMessageId) || recent.has(row.id);
		if (recentOnly && !isRecent) continue;
		const ids = new Set([row.manuscriptRef, row.queryTask?.receipt?.result?.manuscriptRef]);
		if (row.role === "user" && !row.queryTask && !row.projectBatch) {
			const rawText = row.rawText ?? row.text;
			const variants = originals.get(row.id) ?? [];
			const text = variants.length ? undefined : semanticCutRequest(rawText).copy ?? suppliedCopyReply(rawText);
			if (text?.trim() && text.length <= 20000)
				variants.push(await saveConversationManuscript({ chatId, sourceMessageId: row.id, rawText, text }));
			for (const record of variants)
				drafts.set(record.messageId, { record, sourceMessageId: row.id, recent: isRecent });
		}
		for (const id of ids) {
			if (!id || drafts.has(id)) continue;
			const record = await readManuscript({ projectId: row.projectId ?? chat.projectId, chatId }, `operation/${id}`);
			if (record?.chatId === chatId && (!record.projectId || projectIds.includes(record.projectId)))
				drafts.set(id, { record, sourceMessageId: record.sourceMessageId ?? sourceMessageId, recent: isRecent });
		}
	}
	const legacy = new Set([...drafts.values()].flatMap(({ record, sourceMessageId }) =>
		record.projectId && record.copy.source === "user" ? [JSON.stringify([sourceMessageId, record.copy.text])] : []));
	return [...drafts.values()].reverse().flatMap(({ record, sourceMessageId, recent }) => {
		const adoptedBy = Object.values(chat.productions ?? {}).flatMap(production => {
			const projectId = productionTarget(production);
			return projectId && projectIds.includes(projectId) && production.manuscriptSlot?.messageId === record.messageId &&
				production.manuscriptSlot.revision === record.revision
				? [{ projectId, productionId: production.id, taskId: production.taskId }] : [];
		});
		if (!record.projectId && !adoptedBy.length && legacy.has(JSON.stringify([sourceMessageId, record.copy.text]))) return [];
		const sourceProjectId = rowsById.get(sourceMessageId)?.projectId;
		const legacyAdopted = legacyAdoptions.some(draft => draft?.messageId === record.messageId && draft.revision === record.revision);
		return [{
			ref: { ...manuscriptSource(record), chatId }, sourceMessageId, recent, adoptedBy,
			contextProjectId: sourceProjectId && projectIds.includes(sourceProjectId) ? sourceProjectId : undefined,
			state: adoptedBy.length || legacyAdopted ? "adopted" : "available", length: record.copy.text.length,
			preview: record.copy.text.slice(0, 120),
		}];
	});
}

export function manuscriptSource(record: ManuscriptRecord) {
	return { taskId: record.taskId ?? "copy-" + record.messageId, projectId: record.projectId || undefined,
		messageId: record.messageId, revision: record.revision };
}

export async function saveManuscript(record: ManuscriptRecord, expectedLatest: number) {
	return writeManuscript(record, expectedLatest);
}

async function writeManuscript(record: ManuscriptRecord, expectedLatest?: number) {
	const db = await storyboardDatabase();
	const key = ["chat-manuscript", record.projectId, record.chatId];
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const prior = store.get([...key, "operation/" + record.messageId]);
		const numbered = expectedLatest === undefined ? undefined : store.get([...key, record.revision]);
		const current = store.get([...key, "latest"]);
		current.onsuccess = () => {
			const saved = prior.result ?? numbered?.result;
			if (saved?.messageId === record.messageId && saved.sourceMessageId === record.sourceMessageId &&
				saved.copy.text === record.copy.text && (expectedLatest === undefined || saved.revision === record.revision)) return;
			const latest: number = current.result?.revision ?? 0;
			if (saved || expectedLatest !== undefined && (latest !== expectedLatest || record.revision !== latest + 1)) {
				tx.abort();
				return;
			}
			const revision = latest + 1;
			record = { ...record, revision, copy: { ...record.copy, revision }, taskId: record.taskId ?? "copy-" + record.messageId };
			store.add(record, [...key, record.revision]);
			store.add(record, [...key, "operation/" + record.messageId]);
			store.put(record, [...key, "latest"]);
			const ref = { projectId: record.projectId, messageId: record.messageId, revision: record.revision };
			store.add(ref, ["conversation-manuscript", record.chatId, "operation/" + record.messageId]);
			store.put(ref, ["conversation-manuscript", record.chatId, "latest"]);
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error("会话稿已更新，请按最新稿件重试。"));
	});
	const saved = await readManuscript(record, `operation/${record.messageId}`);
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
		const active = store.get([...key, "adopted"]);
		active.onsuccess = () => {
			if (saved.result?.messageId !== record.messageId) { tx.abort(); return; }
			if (active.result?.messageId === record.messageId && active.result.adoptedBy) return;
			store.put({ ...saved.result, adoptedBy: userMessageId }, [...key, "adopted"]);
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error("无法核对本次选定的会话稿。"));
	});
	const adopted = await readManuscript(record, "adopted");
	if (adopted?.messageId !== record.messageId || !adopted.adoptedBy)
		throw new Error("采用稿已变化，请核对实际选定的稿件。");
}
