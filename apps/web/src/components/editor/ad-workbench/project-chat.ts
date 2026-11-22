import {
	mayContainProjectRequests,
	parseProjectRequests,
	type ProjectChoice,
} from "@/lib/ad-script";
import { storageService } from "@/services/storage/service";
import {
	loadProjectQueue,
	prepareProjectQueue,
	runProjectQueue,
	type ProjectQueueSource,
	type ProjectSubtitleEdit,
} from "./project-queue";
import { loadTasks } from "./task-store";

export interface PendingProjectChoice {
	source: ProjectQueueSource;
	ordinal: number;
	candidates: ProjectChoice[];
	choices: (string | null)[];
}

export interface ProjectReply {
	text: string;
	pendingProject?: PendingProjectChoice;
	taskId?: string;
}

async function completeQueue({
	source,
	signal,
	traceId = source.messageId,
}: {
	source: ProjectQueueSource;
	signal: AbortSignal;
	traceId?: string;
}): Promise<ProjectReply> {
	const queue = await runProjectQueue({
		source,
		signal,
		traceId,
		authorize: async (projectId) =>
			(await storageService.loadProject({ id: projectId }))?.project.metadata
				.id === projectId,
	});
	return {
		taskId: queue.runs.find((run) => run.projectId === source.sourceProjectId)
			?.receipt?.draftId,
		text: queue.runs
			.map((run) => {
				const prefix = run.ordinal + ". " + run.projectName + " · ";
				if (run.status === "applied" && run.receipt) {
					return (
						prefix +
						"字幕已保存为「" +
						run.receipt.subtitle +
						"」（分镜版本 " +
						run.receipt.revision +
						"）。"
					);
				}
				return prefix + (run.error ?? "尚未执行。");
			})
			.join("\n"),
	};
}

// Recovery only consumes a durably prepared operation from this chat.
// It never re-routes old user text into a new edit.
export async function resumeProjectChat({
	messageId,
	conversationId,
	sourceProjectId,
	signal,
}: Omit<ProjectQueueSource, "text"> & { signal: AbortSignal }): Promise<
	ProjectReply | undefined
> {
	const queue = await loadProjectQueue(messageId);
	if (
		!queue ||
		queue.conversationId !== conversationId ||
		queue.sourceProjectId !== sourceProjectId
	)
		return;
	const outcome = await completeQueue({ source: queue, signal });
	const waitingIndex = queue.runs.findIndex((run) => run.status === "waiting");
	if (waitingIndex < 0) return outcome;
	const accessible = (await storageService.loadAllProjectsMetadata()).map(
		({ id, name }) => ({ id, name }),
	);
	const parsed = parseProjectRequests(queue.text, accessible);
	if (parsed?.kind === "subtitles") {
		const candidates = parsed.requests[waitingIndex]?.candidates ?? [];
		outcome.pendingProject = {
			source: queue,
			ordinal: waitingIndex,
			candidates,
			choices: queue.runs.map((run) => run.projectId || null),
		};
	}
	return outcome;
}

export async function dispatchProjectChat({
	turn,
	linkedTaskId,
	signal,
	choice,
}: {
	turn: ProjectQueueSource;
	linkedTaskId?: string;
	signal: AbortSignal;
	choice?: { pending: PendingProjectChoice; projectId: string };
}): Promise<ProjectReply | undefined> {
	const source = choice?.pending.source ?? turn;
	if (
		source.conversationId !== turn.conversationId ||
		source.sourceProjectId !== turn.sourceProjectId
	) {
		return { text: "项目选择已失效，请在原对话中重新选择。" };
	}
	const request = source.text.split(/(?:^|\n)【附带脚本原文 · /, 1)[0].trim();
	if (!mayContainProjectRequests(request)) return;
	const projects = (await storageService.loadAllProjectsMetadata()).map(
		({ id, name }) => ({ id, name }),
	);
	signal.throwIfAborted();
	const plan = parseProjectRequests(request, projects);
	if (!plan)
		return choice ? { text: "项目名称已变更，请重新点名项目。" } : undefined;
	if (plan.kind === "clarify") return { text: plan.text };
	const choices = choice ? [...choice.pending.choices] : [];
	if (choice) {
		if (
			choice.projectId !== "cancel" &&
			!choice.pending.candidates.some((p) => p.id === choice.projectId)
		) {
			return { text: "请选择本条消息列出的项目。" };
		}
		choices[choice.pending.ordinal] = choice.projectId;
	}
	const edits: ProjectSubtitleEdit[] = [];
	let pendingProject: PendingProjectChoice | undefined;
	for (const [index, item] of plan.requests.entries()) {
		const { candidates } = item;
		const selectedId = choices[index];
		const project = selectedId
			? candidates.find((p) => p.id === selectedId)
			: candidates.length === 1
				? candidates[0]
				: undefined;
		const placeholder = ({
			status,
			reason,
		}: {
			status: "failed" | "waiting" | "cancelled";
			reason: string;
		}) => {
			edits.push({
				projectId: project?.id ?? "",
				projectName: project?.name ?? item.projectName,
				draftId: "",
				expectedRevision: 0,
				shotId: "",
				subtitle: item.subtitle,
				blocked: { status, reason },
			});
		};
		if (selectedId === "cancel") {
			placeholder({ status: "cancelled", reason: "已取消这个项目任务。" });
			continue;
		}
		if (!candidates.length) {
			placeholder({
				status: "failed",
				reason: "找不到可访问的项目「" + item.projectName + "」。",
			});
			continue;
		}
		if (!project) {
			pendingProject ??= { source, choices, ordinal: index, candidates };
			placeholder({
				status: "waiting",
				reason: "对应多个项目，请选择要修改的项目。",
			});
			continue;
		}
		choices[index] = project.id;
		const drafts = await loadTasks(project.id);
		const linked =
			project.id === turn.sourceProjectId
				? drafts.find(
						(draft) => draft.id === (linkedTaskId ?? turn.conversationId),
					)
				: undefined;
		const draft = linked ?? (drafts.length === 1 ? drafts[0] : undefined);
		if (!draft) {
			placeholder({
				status: "failed",
				reason: drafts.length
					? "有多个分镜稿，请明确目标。"
					: "尚无分镜稿，请先创建分镜。",
			});
			continue;
		}
		if (draft.sceneId || draft.receipt) {
			placeholder({
				status: "failed",
				reason: "已有初剪，请在该项目核对实际时间线后修改字幕。",
			});
			continue;
		}
		const shot = draft.shots[item.shotNumber - 1];
		if (!shot) {
			placeholder({
				status: "failed",
				reason: "没有第 " + item.shotNumber + " 镜，请核对镜号。",
			});
			continue;
		}
		edits.push({
			projectId: project.id,
			projectName: project?.name ?? item.projectName,
			draftId: draft.id,
			expectedRevision: draft.revision,
			shotId: shot.id,
			subtitle: item.subtitle,
		});
	}
	signal.throwIfAborted();
	await prepareProjectQueue({ source, edits });
	return { ...(await completeQueue({ source, signal, traceId: turn.messageId })), pendingProject };
}
