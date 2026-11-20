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
}: {
	source: ProjectQueueSource;
	signal: AbortSignal;
}): Promise<ProjectReply> {
	const queue = await runProjectQueue({
		source,
		signal,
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
	return completeQueue({ source: queue, signal });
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
		if (!choice.pending.candidates.some((p) => p.id === choice.projectId)) {
			return { text: "请选择本条消息列出的项目。" };
		}
		choices[choice.pending.ordinal] = choice.projectId;
	}
	// Resolve every scope and draft before preparing any write.
	const edits: ProjectSubtitleEdit[] = [];
	for (const [index, item] of plan.requests.entries()) {
		const { candidates } = item;
		if (!candidates.length)
			return {
				text:
					"找不到可访问的项目「" +
					item.projectName +
					"」，请核对名称后重新发送。",
			};
		const selectedId = choices[index];
		const project = selectedId
			? candidates.find((p) => p.id === selectedId)
			: candidates.length === 1
				? candidates[0]
				: undefined;
		if (!project) {
			return {
				text:
					"「" +
					item.projectName +
					"」对应多个项目或原选择已变化，请选择要修改的项目。",
				pendingProject: { source, choices, ordinal: index, candidates },
			};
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
		if (!draft)
			return {
				text: drafts.length
					? "「" + project.name + "」有多个分镜稿，请先明确要修改的分镜稿。"
					: "「" + project.name + "」尚无分镜稿，请先创建分镜。",
			};
		if (draft.sceneId || draft.receipt)
			return {
				text:
					"「" +
					project.name +
					"」已有初剪，请在该项目中修改实际时间线字幕。本次多项目请求尚未写入。",
			};
		const shot = draft.shots[item.shotNumber - 1];
		if (!shot)
			return {
				text:
					"「" +
					project.name +
					"」没有第 " +
					item.shotNumber +
					" 镜，请核对镜号。",
			};
		edits.push({
			projectId: project.id,
			projectName: project.name,
			draftId: draft.id,
			expectedRevision: draft.revision,
			shotId: shot.id,
			subtitle: item.subtitle,
		});
	}
	signal.throwIfAborted();
	await prepareProjectQueue({ source, edits });
	return completeQueue({ source, signal });
}
