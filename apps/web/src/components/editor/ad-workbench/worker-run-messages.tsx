import { useEffect, useState } from "react";
import { workerToolLabel, type WorkerExecution, type WorkerRunProgress } from "../../../../../../rust/ad-script/worker-execution";
import { onWorkerHistoryChange, workerRunHistory } from "./worker-executions";

type Group = Awaited<ReturnType<typeof workerRunHistory>>[number];
type Row = Group["attempts"][number];
export type RecoveryCandidate = Pick<WorkerExecution, "id" | "projectId" | "taskId" | "operationId" | "state" | "stateDetail"> &
	{ title: string; projectName: string };
export type RecoveryFeedback = { key: string; text: string };

const taskNames: Record<WorkerExecution["kind"], string> = {
	edit: "剪辑调整", copy: "文案任务", production: "视频制作", coordination: "项目处理",
};
const businessStates: Record<NonNullable<WorkerRunProgress["businessState"]>, string> = {
	accepted: "已受理", pending: "待执行", running: "执行中", waiting: "待处理", "waiting-user": "等待用户",
	"waiting-dependency": "等待前置结果", succeeded: "已完成", blocked: "遇到阻断", failed: "失败", skipped: "已跳过",
	cancelled: "已取消", closed: "已关闭跟踪", interrupted: "已中断", unknown: "结果待核对",
};
const stepStates = { running: "进行中", completed: "已处理", waiting: "待处理", failed: "失败", unknown: "待核对" };
const toolStates = { cancelled: "工具已中止", completed: "工具已完成", unsupported: "该工具不能单独中止", unknown: "工具结果待核对" };

function attemptState(row: Row) {
	if (row.closed) return "已关闭跟踪";
	if (row.live && row.stopRequestedAt) return "已请求停止，等待确认";
	if (row.state === "failed") return row.recoverable ? "本次执行失败，可恢复" : "本次执行失败";
	if (row.recoverable || row.state === "unknown") return "执行结果待核对";
	if (row.state === "starting") return "等待启动回执";
	if (row.state === "running") return row.live ? "剪辑 Agent 正在执行" : "执行结果待核对";
	if (row.state === "finished") return "本次执行已结束";
	return row.resumedAt ? "原执行已中断，任务已续接" : "本次执行已中断";
}

function attemptsByStart(group: Group) {
	return [...group.attempts].sort((a, b) => (b.startedAt ?? b.updatedAt) - (a.startedAt ?? a.updatedAt));
}

function taskHistory(group: Group) {
	const attempts = attemptsByStart(group);
	const workers = attempts.filter(row => row.kind !== "coordination");
	const worker = workers.find(row => !row.resumedAt) ?? workers[0];
	const current = worker ?? attempts[0];
	const recentReceipt = attempts.filter(row => !worker || row.id === worker.id ||
		row.kind === "coordination" && row.operationId === worker.operationId).flatMap(row => row.progress ?? [])
		.filter(entry => entry.businessState && (!worker || (entry.at ?? 0) >= (worker.startedAt ?? 0)))
		.filter(entry => !worker || worker.live || entry.businessState !== "running")
		.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
	const goal = worker?.goal ?? attempts.find(row => row.goal)?.goal;
	const ref = current.taskId ?? current.productionId ?? (current.kind === "coordination" ? undefined : current.operationId);
	const state = !current.closed && recentReceipt?.businessState === "succeeded" && recentReceipt.resultRef && current.kind === "edit"
		? "已保存" : !current.closed && recentReceipt?.businessState ? businessStates[recentReceipt.businessState]
		: worker ? attemptState(worker) : undefined;
	return { attempts, worker, title: goal || [taskNames[current.kind], ref?.slice(0, 8)].filter(Boolean).join(" · "), state };
}

function keyProgress(row: Row) {
	const byLabel = new Map<string, WorkerRunProgress>();
	for (const entry of row.progress ?? []) {
		const key = JSON.stringify([entry.agent, entry.phase === "outcome" || entry.resultRef || entry.questionRef ? entry.id : entry.label]);
		byLabel.set(key, entry);
	}
	return [...byLabel.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

export function WorkerRunMessages({ chatId, projects, recoveryFeedback, requestRecoveryFeedback }: {
	chatId: string;
	projects: { id: string; name: string }[];
	recoveryFeedback?: RecoveryFeedback;
	requestRecoveryFeedback: (key: string, candidates: RecoveryCandidate[]) => void;
}) {
	const [history, setHistory] = useState<{ chatId: string; rows: Group[] }>();
	useEffect(() => {
		let generation = 0;
		const refresh = () => {
			const request = ++generation;
			void workerRunHistory({ chatId, projectIds: projects.map(project => project.id) }).then(rows => {
				if (request === generation) setHistory({ chatId, rows });
			}).catch(() => {});
		};
		const unsubscribe = onWorkerHistoryChange(refresh);
		refresh();
		return () => { generation++; unsubscribe(); };
	}, [chatId, projects]);
	const groups = history?.chatId === chatId ? history.rows : [];
	const projectName = (id?: string) => id ? projects.find(project => project.id === id)?.name ?? "其他项目" : "会话文案";
	const tasks = groups.map(group => ({ ...group, ...taskHistory(group) }));
	const recoverable = tasks.flatMap(({ worker, title, projectId }) =>
		worker?.recoverable && worker.chatIds.includes(chatId) ? [{ id: worker.id, projectId, taskId: worker.taskId,
			operationId: worker.operationId, state: worker.state, stateDetail: worker.stateDetail, title, projectName: projectName(projectId) }] : []);
	const recoveryKey = JSON.stringify(recoverable.map(({ id, state }) => [id, state]).sort());
	useEffect(() => {
		if (recoverable.length && recoveryFeedback?.key !== recoveryKey) requestRecoveryFeedback(recoveryKey, recoverable);
	}, [recoverable, recoveryFeedback?.key, recoveryKey, requestRecoveryFeedback]);
	if (!groups.length) return null;
	return <article className="ad-chat-message" data-role="assistant" data-state="done">
		{recoverable.length > 0 && <p className="ad-chat-text">
			{recoveryFeedback?.key === recoveryKey && recoveryFeedback.text || (
				`${recoverable.map(({ projectName, title }) => `「${projectName}」${title}`).join("、")} 有执行结果待核对。可以在聊天里告诉我想继续或关闭哪项任务。`
			)}
		</p>}
		{[...new Set(groups.map(group => group.projectId))].map(projectId => <details className="ad-chat-runtime" key={projectId ?? "copy"}>
			<summary>【{projectName(projectId)}】运行记录</summary>
			{tasks.filter(group => group.projectId === projectId).map(({ attempts, title, state, key }) =>
				<details className="ad-chat-runtime" key={key}>
					<summary className="ad-chat-text">{title}{state && ` · ${state}`}</summary>
					{attempts.map(row => {
						const steps = keyProgress(row);
						const currentTool = row.live && row.currentTool && workerToolLabel(row.currentTool.name);
						const mainSessions = [...new Set(steps.flatMap(entry => entry.agent === "main" ? entry.sessionRef ?? [] : []))];
						return <section className="ad-chat-text" key={row.id}>
							{row.kind !== "coordination" && <p>{row.sequence === undefined ? "剪辑执行" : `第 ${row.sequence} 次执行`}
								{` · ${attemptState(row)}`}{row.stateDetail && ` · ${row.stateDetail}`}</p>}
							{currentTool && <p>剪辑 Agent · {currentTool} · 进行中</p>}
							{steps.map(entry => <div key={JSON.stringify([entry.agent, entry.id])}>
								{entry.agent === "main" ? "主 Agent" : "剪辑 Agent"} · {entry.label} · {entry.businessState ? businessStates[entry.businessState] : stepStates[entry.state]}
								{entry.relatedProjectIds && entry.relatedProjectIds.length > 1 && ` · 涉及 ${entry.relatedProjectIds.map(id => projectName(id)).join("、")}`}
								{entry.detail && <p>{entry.detail}</p>}
								{entry.resultMessageId && entry.chatId === chatId && <a href={`#chat-message-${entry.resultMessageId}`} className="underline">查看聊天中的结果</a>}
							</div>)}
							{row.messages.map(message => <div key={message.id}>
								补充信息 · {message.editReceipt ? `已应用于保存版 V${message.editReceipt.version}` :
									message.state === "applied" ? "已写入任务条件" : message.state === "delivered" ? "已投递，等待处理回执" : "已记录，待投递"}
								{message.tool && ` · ${toolStates[message.tool.state]}`}
								<p>{message.text}</p>
							</div>)}
							<details className="ad-chat-runtime">
								<summary>关联记录</summary>
								<div>操作 · {row.operationId}</div>
								{row.taskId && <div>任务 · {row.taskId}</div>}
								{row.productionId && <div>制作 · {row.productionId}</div>}
								{row.kind !== "coordination" && <div>派发 · {row.id}</div>}
								{row.sourceMessageId && <div>来源消息 · {row.sourceMessageId}</div>}
								{row.workerSessionRef && <div>剪辑 Agent Session · {row.workerSessionRef}</div>}
								{mainSessions.map(ref => <div key={ref}>主 Agent Session · {ref}</div>)}
								{row.chatIds.map(id => <div key={id}>聊天 · {id === chatId ? "当前聊天" : id}</div>)}
								{steps.flatMap(entry => [
									entry.questionRef && <div key={`${entry.id}/question`}>问题记录 · {entry.questionRef}</div>,
									entry.resultRef && <div key={`${entry.id}/result`}>结果记录 · {entry.resultRef}</div>,
								])}
							</details>
						</section>;
					})}
				</details>)}
		</details>)}
	</article>;
}
