import { useEffect, useState } from "react";
import { workerExecutions } from "./worker-executions";

type Row = Awaited<ReturnType<typeof workerExecutions>>[number];

export function WorkerRunMessages({ chatId, projects }: { chatId: string; projects: { id: string; name: string }[] }) {
	const [rows, setRows] = useState<Row[]>([]);
	useEffect(() => {
		let cancelled = false;
		const refresh = () => { void workerExecutions({ chatId }).then(result => {
			if (!cancelled) setRows(result);
		}).catch(() => {}); };
		refresh();
		window.addEventListener("opencut-worker-execution", refresh);
		return () => { cancelled = true; window.removeEventListener("opencut-worker-execution", refresh); };
	}, [chatId]);
	const relevant = rows.filter(row => row.chatIds.includes(chatId) && (row.live || row.recoverable ||
		row.messages.length || row.state === "failed") && !row.closed && (!row.projectId || projects.some(p => p.id === row.projectId)));
	if (!relevant.length) return null;
	const name = (projectId?: string) => projects.find(project => project.id === projectId)?.name ?? "会话文案";
	const recovered = relevant.filter(row => row.recoverable);
	return <article className="ad-chat-message" data-role="assistant" data-state="done">
		<small className="ad-chat-sender">主 Agent</small>
		{recovered.length > 0 && <p className="ad-chat-text">
			{recovered.map(row => name(row.projectId) + "的" + (row.kind === "edit" ? "调整" : row.kind === "copy" ? "文案" : "制作")).join("、")}
			有未核实的中断记录。可以在聊天里告诉我想继续或关闭哪项任务。
		</p>}
		<details>
			<summary>项目运行记录</summary>
			{[...new Set(relevant.map(row => row.projectId))].map(projectId => <section key={projectId ?? "copy"}>
				<p>{name(projectId)}</p>
				<ul>{relevant.filter(row => row.projectId === projectId).map((row, index) => <li key={row.id}>
					{row.kind === "edit" ? "剪辑调整" : row.kind === "copy" ? "文案任务" : "视频制作"} {index + 1} · {
						row.recoverable ? "待核实" : row.state === "starting" ? "等待启动回执" : row.state === "running" ? "剪辑 Agent 正在执行" :
						row.state === "finished" ? "执行已结束" : row.state === "failed" ? "执行失败" : "执行中断"}
					{row.messages.map(message => <div key={message.id}>补充信息 · {message.state === "applied" ? "已写入任务条件" : message.state === "delivered" ? "已投递" : "已记录"}
						{message.tool && " · " + ({ cancelled: "工具已中止", completed: "工具已完成", unsupported: "该工具不能单独中止", unknown: "工具结果待核对" })[message.tool.state]}
					</div>)}
				</li>)}</ul>
			</section>)}
		</details>
	</article>;
}
