import type { EditorCore } from "@/core";
import { runEditorTool } from "@/lib/ad-runtime/host";
import { storageService } from "@/services/storage/service";
import { nextVideoProjectName } from "../../../../../../rust/ad-script/video-project";
import { projectChats } from "./chat-store";
import { storyboardDatabase } from "./task-store";

interface ProjectRequest {
	editor: EditorCore;
	chatId: string;
	sourceMessageId: string;
	itemId: string;
	currentProjectId?: string;
	name?: string;
	signal: AbortSignal;
}

interface VideoRequest extends ProjectRequest {
	explicitProjectId?: string;
	allowCurrent: boolean;
	usePreparedTracks?: boolean;
}

interface Reservation {
	projectId: string;
	projectName: string;
	operationId: string;
	videoId?: string;
	create: boolean;
	ownerId: string;
	confirmed: boolean;
}

const storeName = "storyboardWrites";

async function lookup<T>(key: IDBValidKey | IDBKeyRange, all = false): Promise<T> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const store = db.transaction(storeName).objectStore(storeName);
		const read = all ? store.getAll(key) : store.get(key);
		read.onsuccess = () => resolve(read.result);
		read.onerror = () => reject(read.error);
	});
}

async function persist(key: string[], entry: Reservation) {
	const db = await storyboardDatabase();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction(storeName, "readwrite");
		const store = tx.objectStore(storeName);
		store.put(entry, key);
		if (entry.videoId) store.put(entry.videoId, ["project-video", entry.projectId]);
		const pending = ["pending-project-name", entry.operationId];
		if (entry.confirmed) store.delete(pending);
		else if (entry.create) store.put(entry.projectName, pending);
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error("无法保存本次项目分配。"));
	});
}

async function occupied(projectId: string, request: ProjectRequest, usePreparedTracks = false) {
	if (await lookup<string | undefined>(["project-video", projectId])) return true;
	const stored = (await storageService.loadProject({ id: projectId }))?.project;
	if (!stored) throw new Error("目标项目已不可访问。");
	const scenes = request.editor.project.getActiveOrNull()?.metadata.id === projectId
		? request.editor.scenes.getScenes() : stored.scenes;
	const containsVideo = scenes.some(({ tracks }) => tracks.main.elements.length ||
		tracks.main.adSemanticGeneration || tracks.main.adGeneration ||
		(!usePreparedTracks && [...tracks.overlay, ...tracks.audio].some((track) => track.elements.length)));
	if (containsVideo) return true;
	const chats = await projectChats(projectId);
	return chats.some((chat) => Object.values(chat.productions ?? {}).some((p) =>
		(p.targetProjectId ?? p.projectId) === projectId &&
		!(chat.id === request.chatId && (p.id === request.itemId || p.sourceMessageId === request.sourceMessageId))));
}

async function resolveProject(request: ProjectRequest, video?: VideoRequest) {
	const { editor, chatId, sourceMessageId, itemId, currentProjectId, signal } = request;
	const key = ["chat-project-request", chatId, sourceMessageId, itemId];
	const reservation = await navigator.locks.request("opencut-project-allocation", { signal }, async () => {
		const previous = await lookup<Reservation | undefined>(key);
		if (previous) return previous;
		const projects = await storageService.loadAllProjectsMetadata();
		let existing = video?.explicitProjectId || (video?.allowCurrent ? currentProjectId : undefined);
		if (existing && await occupied(existing, request, video?.usePreparedTracks)) {
			if (video?.explicitProjectId) throw new Error("指定项目已有视频。请确认是调整现有视频，还是在新项目另做一条。");
			existing = undefined;
		}
		const found = existing && projects.find((project) => project.id === existing);
		if (existing && !found) throw new Error("未能读回指定项目。");
		const reservedNames = await lookup<string[]>(IDBKeyRange.bound(["pending-project-name"], ["pending-project-name", []]), true);
		const projectId = existing || crypto.randomUUID();
		const result: Reservation = {
			projectId, projectName: found ? found.name : request.name?.trim() || nextVideoProjectName([
				...projects.map((project) => project.name), ...reservedNames,
			]),
			operationId: crypto.randomUUID(), create: !found, confirmed: !!found,
			ownerId: currentProjectId || projectId, ...(video && { videoId: crypto.randomUUID() }),
		};
		signal.throwIfAborted();
		await persist(key, result);
		return result;
	});
	const { projectId, projectName, operationId, ownerId } = reservation;
	if (reservation.confirmed) {
		const stored = (await storageService.loadProject({ id: projectId }))?.project;
		if (!stored) throw new Error("原操作对应的项目已不存在。");
		return { ...reservation, projectName: stored.metadata.name };
	}

	const createOrRead = async () => {
		signal.throwIfAborted();
		let result = await storageService.loadProject({ id: projectId });
		if (!result) {
			await editor.project.createNewProject({ name: projectName, activate: false, id: projectId });
			result = await storageService.loadProject({ id: projectId });
		}
		if (result?.project.metadata.id !== projectId) throw new Error("新建项目的写入结果待核对。");
		return { result: "success" as const, value: { id: projectId } };
	};
	const receipt = await runEditorTool({
		name: "project_create", entry: "chat", traceId: sourceMessageId, runId: itemId,
		callId: operationId, operationId, projectId: ownerId, input: { projectId: ownerId, name: projectName, newProjectId: projectId },
		execute: createOrRead, reconcile: createOrRead,
	});
	if (receipt.status !== "completed" || receipt.value?.id !== projectId)
		throw new Error(receipt.message || "原建项操作等待核对。");
	const actual = (await storageService.loadProject({ id: projectId }))?.project;
	if (!actual) throw new Error("无法读回新建的项目。");
	const confirmed = { ...reservation, projectName: actual.metadata.name, confirmed: true };
	await persist(key, confirmed);
	return confirmed;
}

export async function createChatProject(request: ProjectRequest) {
	return resolveProject(request);
}

export async function allocateVideoProject(request: VideoRequest) {
	const project = await resolveProject(request, request);
	if (!project.videoId) throw new Error("该项目创建操作未登记视频。请核对制作任务。");
	return { ...project, videoId: project.videoId };
}
