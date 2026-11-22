import { type AdTask, storyboardDatabase } from "./task-store";
import { appendRunEvent } from "@/lib/ad-runtime/events";

export interface ProjectQueueSource {
	messageId: string;
	conversationId: string;
	sourceProjectId: string;
	text: string;
}

export interface ProjectSubtitleEdit {
	projectId: string;
	projectName: string;
	draftId: string;
	expectedRevision: number;
	shotId: string;
	subtitle: string;
	blocked?: { status: "waiting" | "failed" | "cancelled"; reason: string };
}

interface SubtitleReceipt {
	projectId: string;
	draftId: string;
	revision: number;
	shotId: string;
	subtitle: string;
}

export interface ProjectSubtitleRun extends ProjectSubtitleEdit {
	ordinal: number;
	runId: string;
	operationId: string;
	status: "queued" | "applied" | "failed" | "waiting" | "cancelled";
	startedAt?: number;
	completedAt?: number;
	receipt?: SubtitleReceipt;
	error?: string;
}

export interface ProjectQueue extends ProjectQueueSource {
	runs: ProjectSubtitleRun[];
}

function read<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

// Only IndexedDB requests may be awaited inside 'write'. In particular the
// external project-access check happens before opening the transaction.
async function writeTransaction<T>({
	stores,
	write,
	signal,
}: {
	stores: string[];
	write: (tx: IDBTransaction) => Promise<T>;
	signal?: AbortSignal;
}): Promise<T> {
	const db = await storyboardDatabase();
	signal?.throwIfAborted();
	const tx = db.transaction(stores, "readwrite");
	const completed = new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = () =>
			reject(
				signal?.reason ??
					tx.error ??
					new Error("分镜事务未提交，请重新读取任务。"),
			);
	});
	function abort() {
		try {
			tx.abort();
		} catch {
			// A commit already in progress will report its outcome via 'completed'.
		}
	}
	signal?.addEventListener("abort", abort, { once: true });
	try {
		const result = await write(tx);
		await completed;
		return result;
	} catch (error) {
		abort();
		await completed.catch(() => undefined);
		throw error;
	} finally {
		signal?.removeEventListener("abort", abort);
	}
}

export async function loadProjectQueue(
	messageId: string,
): Promise<ProjectQueue | undefined> {
	const db = await storyboardDatabase();
	return read(
		db.transaction("projectQueues").objectStore("projectQueues").get(messageId),
	);
}

function checkSource(
	queue: ProjectQueue | undefined,
	source: ProjectQueueSource,
): asserts queue is ProjectQueue {
	if (
		!queue ||
		queue.messageId !== source.messageId ||
		queue.conversationId !== source.conversationId ||
		queue.sourceProjectId !== source.sourceProjectId ||
		queue.text !== source.text
	) {
		throw new Error("任务与当前消息或项目不匹配，请核对原对话。");
	}
}

export async function prepareProjectQueue({
	source,
	edits,
}: {
	source: ProjectQueueSource;
	edits: ProjectSubtitleEdit[];
}): Promise<ProjectQueue> {
	if (
		!source.messageId ||
		!source.conversationId ||
		!source.sourceProjectId ||
		!source.text.trim()
	)
		throw new Error("缺少原消息或对话归属。");
	const resolved = edits.filter((edit) => !!edit.projectId);
	const projects = new Set(resolved.map((edit) => edit.projectId));
	if (
		edits.length < 2 ||
		projects.size !== resolved.length ||
		edits.some(
			(edit) =>
				!edit.blocked &&
				(!edit.projectId ||
					!edit.draftId ||
					!edit.shotId ||
					!Number.isSafeInteger(edit.expectedRevision) ||
					edit.expectedRevision < 0 ||
					typeof edit.subtitle !== "string"),
		)
	)
		throw new Error("需要为每个点名项目确定唯一的分镜、镜头和修改内容。");

	return writeTransaction({
		stores: ["projectQueues"],
		write: async (tx) => {
			const store = tx.objectStore("projectQueues");
			const prior: ProjectQueue | undefined = await read(
				store.get(source.messageId),
			);
			if (prior) {
				checkSource(prior, source);
				if (prior.runs.length !== edits.length)
					throw new Error("同一消息的项目数已改变。");
				for (const [index, edit] of edits.entries()) {
					const saved = prior.runs[index];
					if (
						saved.subtitle !== edit.subtitle ||
						(saved.status !== "waiting" &&
							saved.projectName !== edit.projectName)
					)
						throw new Error("同一消息已有不同的任务参数，请先核对原任务。");
					if (saved.status === "waiting" && !edit.blocked)
						prior.runs[index] = {
							...saved,
							...edit,
							blocked: undefined,
							error: undefined,
							status: "queued",
						};
					else if (
						saved.status === "waiting" &&
						edit.blocked?.status === "cancelled"
					)
						prior.runs[index] = {
							...saved,
							blocked: edit.blocked,
							status: "cancelled",
							error: edit.blocked.reason,
						};
				}
				store.put(prior);
				return prior;
			}

			const queue: ProjectQueue = {
				...source,
				runs: edits.map((edit, index) => {
					const runId = crypto.randomUUID();
					return {
						...edit,
						runId,
						operationId: runId + "/subtitle",
						ordinal: index + 1,
						status: edit.blocked?.status ?? "queued",
						error: edit.blocked?.reason,
					};
				}),
			};
			store.add(queue);
			return queue;
		},
	});
}

function validateDraft({
	task,
	run,
}: {
	task: AdTask | undefined;
	run: ProjectSubtitleRun;
}): string | undefined {
	if (!task || task.projectId !== run.projectId)
		return "对应项目的工作稿已不可用。";
	if (task.revision !== run.expectedRevision)
		return "工作稿已更新，请核对最新版本后重新修改。";
	if (task.sceneId || task.receipt)
		return "此工作稿已有初剪。请在对应项目中核对实际时间线后修改字幕。";
	const matching = task.shots.filter((shot) => shot.id === run.shotId);
	if (
		matching.length !== 1 ||
		matching[0].skuId !== task.skuId ||
		matching[0].productId !== task.productId
	)
		return "无法唯一定位本项目同规格的目标镜头。";
}

export async function runProjectQueue({
	source,
	signal,
	authorize,
	traceId,
}: {
	source: ProjectQueueSource;
	signal: AbortSignal;
	authorize: (projectId: string) => Promise<boolean>;
	traceId?: string;
}): Promise<ProjectQueue> {
	let queue = await loadProjectQueue(source.messageId);
	checkSource(queue, source);

	while (true) {
		signal.throwIfAborted();
		const next = queue.runs.find((run) => run.status === "queued");
		if (!next) return queue;
		const allowed = await authorize(next.projectId);
		signal.throwIfAborted();
		const trace = ({ type, summary }: {
			type: "tool_started" | "tool_finished";
			summary: string;
		}) =>
			traceId && allowed
				? appendRunEvent({
						projectId: next.projectId,
						runId: traceId,
						event: { type, name: "timeline_update_subtitle", callId: next.runId, summary },
					}).catch(() => {})
				: undefined;
		await trace({ type: "tool_started", summary: "开始执行" });
		// The host checks actual project access asynchronously. Another tab may
		// have committed since then. Only apply the exact run we authorized.
		queue = await writeTransaction({
			stores: ["projectQueues", "tasks"],
			write: async (tx) => {
				const queues = tx.objectStore("projectQueues");
				const tasks = tx.objectStore("tasks");
				const current: ProjectQueue | undefined = await read(
					queues.get(source.messageId),
				);
				checkSource(current, source);
				const run = current.runs.find((step) => step.status === "queued");
				if (!run || run.status !== "queued" || run.runId !== next.runId)
					return current;

				run.startedAt = Date.now();
				const task: AdTask | undefined = allowed
					? await read(tasks.get(run.draftId))
					: undefined;
				const error = allowed
					? validateDraft({ task, run })
					: "已无法访问此项目。";
				if (error || !task) {
					run.status = "failed";
					run.error = error ?? "对应项目的工作稿已不可用。";
				} else {
					const revised: AdTask = {
						...task,
						shots: task.shots.map((shot) =>
							shot.id === run.shotId
								? { ...shot, subtitle: run.subtitle }
								: shot,
						),
						revision: task.revision + 1,
						updatedAt: Date.now(),
					};
					tasks.put(revised);
					run.status = "applied";
					run.receipt = {
						projectId: revised.projectId,
						draftId: revised.id,
						revision: revised.revision,
						shotId: run.shotId,
						subtitle: run.subtitle,
					};
				}
				run.completedAt = Date.now();
				queues.put(current);
				return current;
			},
			signal,
		});
		const result = queue.runs.find((run) => run.runId === next.runId);
		if (result?.status === "applied" || result?.status === "failed")
			await trace({ type: "tool_finished", summary: result.status === "applied" ? "success" : "failed" });
	}
}
