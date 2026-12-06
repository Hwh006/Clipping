import type { Chat } from "./chat-sidebar";
import { syncChatQuestions } from "./pending-questions";
import { readManuscript } from "./manuscript-store";

export function upgradeChat(chat: Chat): Chat {
	const projectId = chat.projectId;
	const last = chat.messages.findLast(
		(m) => m.role === "assistant" && m.state === "done",
	);
	const draftId = chat.messages.findLast(
		(m) => m.state === "done" && m.taskId,
	)?.taskId;
	const binding: Chat["bindings"][string] = { projectId, draftId };
	let runId = chat.id;
	const messages = chat.messages.map((m) => {
		if (m.role === "user") runId = m.id;
		return { ...m, projectId, runId, intent: m.intent ?? "fallback" };
	});
	if (last?.pendingBrief)
		binding.pending = {
			runId: messages.find((m) => m.id === last.id)!.runId,
			brief: last.pendingBrief,
		};
	return {
		...chat,
		projectIds: [projectId],
		selectedProjectId: projectId,
		bindings: { [projectId]: binding },
		messages,
	};
}
let connection: Promise<IDBDatabase> | undefined;
export function chatDb() {
	if (!connection)
		connection = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("opencut-ad-conversations", 5);
			request.onupgradeneeded = (event) => {
				const db = request.result;
				db.createObjectStore("projectSlots", { keyPath: "projectId" });
				if (event.oldVersion < 4) {
					const runs = db.createObjectStore("workerExecutions", { keyPath: "id" });
					runs.createIndex("chat", "chatIds", { multiEntry: true });
					runs.createIndex("project", "projectId");
				}
				if (event.oldVersion < 3)
					db.createObjectStore("projectMemory", { keyPath: "id" }).createIndex("project", "projectId");
				if (event.oldVersion >= 2) return;
				const store = db.objectStoreNames.contains("chats")
					? request.transaction!.objectStore("chats")
					: db.createObjectStore("chats", { keyPath: "id" });
				if (!store.indexNames.contains("project"))
					store.createIndex("project", "projectId");
				store.createIndex("projects", "projectIds", { multiEntry: true });
				const cursor = store.openCursor();
				cursor.onsuccess = () => {
					const entry = cursor.result;
					if (!entry) return;
					const chat: Chat = entry.value;
					entry.update(upgradeChat(chat));
					entry.continue();
				};
			};
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					connection = undefined;
				};
				resolve(db);
			};
			request.onerror = () => {
				connection = undefined;
				reject(request.error);
			};
		});
	return connection;
}
export async function projectChats(projectId: string): Promise<Chat[]> {
	const db = await chatDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("chats", "readwrite");
		const store = tx.objectStore("chats");
		const linked: IDBRequest<Chat[]> = store
			.index("projects")
			.getAll(projectId);
		const owned: IDBRequest<Chat[]> = store.index("project").getAll(projectId);
		let chats: Chat[] = [];
		owned.onsuccess = () => {
			const byId = new Map<string, Chat>();
			for (let chat of [...linked.result, ...owned.result]) {
				if (!chat.bindings) {
					chat = upgradeChat(chat);
					store.put(chat);
				}
				byId.set(chat.id, syncChatQuestions(chat));
			}
			chats = [...byId.values()].sort((a, b) => b.updated - a.updated);
		};
		tx.oncomplete = () => resolve(chats);
		tx.onabort = () => reject(tx.error);
	});
}

export async function readChatContext({ chatId, projectId, productionId, taskId }: {
	chatId: string; projectId: string; productionId?: string; taskId?: string;
}) {
	const db = await chatDb();
	const result = await new Promise<Chat | undefined>((resolve, reject) => {
		const request = db.transaction("chats").objectStore("chats").get(chatId);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	if (!result) return;
	const chat = syncChatQuestions(result.bindings ? result : upgradeChat(result));
	if (!chat.projectIds.includes(projectId)) return;
	const record = Object.values(chat.productions ?? {}).find((p) =>
		(p.targetProjectId ?? p.projectId) === projectId && (!productionId || p.id === productionId) &&
		(!taskId || p.taskId === taskId || !p.taskId && p.id === productionId));
	const composite = new Set(chat.messages.flatMap((m) => m.queryTask ? [m.queryTask.parentId] :
		m.projectBatch ? [m.projectBatch.parent] : []));
	const scoped = chat.messages.filter((m) => m.projectId === projectId && !composite.has(m.id) &&
		(!m.sourceMessageId || !composite.has(m.sourceMessageId) || !!m.queryTask || !!m.projectBatch) &&
		(!productionId && !taskId || !!record && m.productionId === record.id ||
			!!taskId && (m.taskId === taskId || m.semanticTaskId === taskId || m.semanticCard?.taskId === taskId)));
	const runs = new Set(scoped.map((m) => m.runId));
	const binding = chat.bindings[projectId];
	const pending = [binding?.pending, ...(binding?.suspended ?? []), record?.pending]
		.filter((p) => p && runs.has(p.runId));
	const [adopted, draft] = await Promise.all([readManuscript({ projectId, chatId }, "adopted"), readManuscript({ projectId, chatId })]);
	const manuscriptRefs = [draft, adopted].filter((m) => m && (!productionId && !taskId ||
		scoped.some((row) => row.manuscriptRef === m.messageId || row.id === m.messageId)));
	const questions = chat.questionLedger.questions.filter(q => q.projectId === projectId &&
		(!taskId || q.taskId === taskId) && (!productionId || q.productionId === productionId));
	const latest = chat.questionLedger.decisions.findLast(d => questions.some(q => q.id === d.questionId));
	const origin = latest && chat.questionLedger.messages.find(m => m.id === latest.messageId);
	const question = latest && questions.find(q => q.id === latest.questionId);
	return {
		questions: questions.filter(q => q.status !== "invalid" && q.status !== "answered").map(q => ({
			taskId: q.taskId, questionId: q.id, kind: q.kind, status: q.status, prompt: q.prompt, gap: q.gap })),
		latestAnswer: latest && origin && question ? { taskId: latest.taskId, projectId: latest.projectId,
			messageId: origin.id, rawText: origin.text, action: latest.type, originalQuestion: question.prompt,
			segmentId: question.gap?.segmentId, targetId: question.gap?.targetId, criteriaRevision: question.gap?.criteriaRevision,
			status: latest.status, operationId: latest.operationId, receipt: latest.receipt } : undefined,
		messages: scoped.filter((m) => m.role === "user" || m.queryTask || m.projectBatch).slice(-12).map((m) => ({
			messageId: m.id, sourceMessageId: m.sourceMessageId, runId: m.runId, intent: m.intent,
			text: (m.queryTask?.task.user_request ?? m.projectBatch?.message ?? m.rawText ?? m.text).slice(0, 1600),
		})),
		pending: pending.flatMap((p) => p?.slot ? [{ runId: p.runId, field: p.slot.field,
			choices: p.slot.choices?.slice(0, 24).map((c) => c.id) }] : []),
		manuscriptRefs: [...new Set([...manuscriptRefs.flatMap((m) => m?.messageId ?? []),
			...(record?.manuscriptSlot ? [record.manuscriptSlot.messageId] : []),
			...scoped.flatMap((m) => m.manuscriptRef ?? m.queryTask?.receipt?.result?.manuscriptRef ?? [])])],
		dependencies: scoped.filter((m) => m.queryTask).slice(-12).map((m) => {
			const { parentId, task, receipt } = m.queryTask!;
			const plan = chat.messages.find((parent) => parent.id === parentId)?.intentRecognition;
			return { parentId, queryTaskId: task.query_task_id, state: receipt?.state,
				after: plan?.relations?.flatMap((r) => "to" in r && r.to === task.query_task_id && r.from ? [r.from] : []) ?? [] };
		}),
	};
}
