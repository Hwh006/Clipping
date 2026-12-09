"use client";
import { useEffect, useState, type ReactNode } from "react";
import {
	readRunEvents,
	runtimeEventName,
	type RunEvent,
} from "@/lib/ad-runtime/events";
import {
	operationLabel,
	toolEventStatus,
} from "../../../../../../rust/ad-script/runtime-labels";
import type { IntentDispatchReceipt } from "../../../../../../rust/ad-script/multi-intent-dispatch";
import { ModelLogDetails } from "./model-log-details";

const taskStatusText: Record<IntentDispatchReceipt["state"] | "accepted", string> = {
	accepted: "剪辑待执行", running: "剪辑进行中", waiting: "剪辑待处理",
	succeeded: "剪辑已完成", failed: "剪辑失败", blocked: "剪辑受阻", skipped: "剪辑已跳过",
};

function summarize(rows: RunEvent[]) {
	const steps = new Map<string, { label: string; status?: string }>();
	const modelByProject = new Map<string, string>();
	for (const row of rows) {
		const key = JSON.stringify(
			row.callId
				? [row.projectId, row.type.startsWith("model_"), row.callId]
				: [row.projectId, row.seq],
		);
		if (row.type === "model_task_finished") {
			const modelKey = row.callId ? key : modelByProject.get(row.projectId);
			const step = modelKey ? steps.get(modelKey) : undefined;
			if (step)
				step.status = row.summary === "决策需要修正" ? "需重新判断" : "已完成";
			continue;
		}
		const label = operationLabel(row);
		if (!label) continue;
		const isModel = row.type === "model_task_started";
		if (isModel && !row.callId) modelByProject.set(row.projectId, key);
		steps.set(key, {
			label,
			status: isModel ? "执行中" : toolEventStatus(row),
		});
	}
	return [...steps.entries()];
}

export function RuntimeEvents({
	projectId,
	turnId,
	modelRunId,
	alternateRunId,
	alternateRunSince,
	modelRunBefore,
	parentRunId,
	parentTaskId,
	origin,
	active,
	outcome,
	taskOutcome,
	savedVersion,
	awaitingDecision,
	children,
}: {
	projectId: string;
	turnId?: string;
	modelRunId: string;
	alternateRunId?: string;
	alternateRunSince?: number;
	modelRunBefore?: number;
	parentRunId?: string;
	parentTaskId?: string;
	origin?: { projectId: string; runId: string };
	active: boolean;
	outcome: "running" | "done" | "error" | "stopped";
	taskOutcome?: IntentDispatchReceipt["state"] | "accepted";
	savedVersion?: number;
	awaitingDecision?: boolean;
	children?: ReactNode;
}) {
	const [rows, setRows] = useState<RunEvent[]>([]);
	useEffect(() => {
		if (!projectId || !turnId) return;
		let live = true;
		const seen = new Map<string, RunEvent>();
		const accept = (items: RunEvent[]) => {
			if (!live) return;
			let changed = false;
			for (const row of items) {
				const key = row.projectId + ":" + row.seq;
				if (row.projectId !== projectId || row.runId !== turnId || seen.has(key)) continue;
				seen.set(key, row);
				changed = true;
			}
			if (changed)
				setRows(
					[...seen.values()].sort(
						(a, b) => a.timestamp - b.timestamp || a.seq - b.seq,
					),
				);
		};
		const receive = (event: Event) => {
			if (event instanceof CustomEvent) accept([event.detail]);
		};
		const reload = () => {
			void readRunEvents({ projectId, runId: turnId })
				.then(accept)
				.catch(() => {});
		};
		const channel =
			typeof BroadcastChannel === "undefined"
				? undefined
				: new BroadcastChannel(runtimeEventName);
		if (channel)
			channel.onmessage = (event) => {
				if (event.data?.projectId === projectId && event.data.runId === turnId) reload();
			};
		window.addEventListener("focus", reload);
		window.addEventListener("online", reload);
		window.addEventListener(runtimeEventName, receive);
		reload();
		return () => {
			live = false;
			channel?.close();
			window.removeEventListener("focus", reload);
			window.removeEventListener("online", reload);
			window.removeEventListener(runtimeEventName, receive);
		};
	}, [projectId, turnId]);

	if (!projectId && !children) return null;
	const steps = summarize(rows.filter(row => row.projectId === projectId && row.runId === turnId));
	const running = active
		? steps.findLast(([, step]) => step.status === "执行中")?.[1]
		: undefined;
	const ending =
		outcome === "stopped"
			? "已停止"
			: outcome === "running"
				? "结果待核对"
				: "未完成";
	const turnStatus = outcome === "done" ? "已完成" : outcome === "error" ? "失败" :
		outcome === "stopped" ? "已停止" : active ? "进行中" : "等待回执";
	const taskStatus = taskOutcome === "succeeded" && savedVersion ? `已保存 V${savedVersion}` :
		taskOutcome === "blocked" && outcome === "stopped" ? "剪辑已中断" :
		taskOutcome === "running" && !active ? "剪辑回执待核对" :
		taskOutcome === "waiting" && awaitingDecision ? "剪辑等待答复" :
		taskOutcome && taskStatusText[taskOutcome];
	return (
		<ModelLogDetails
			projectId={projectId}
			runId={modelRunId}
			alternateRunId={alternateRunId}
			alternateRunSince={alternateRunSince}
			before={modelRunBefore}
			parentRunId={parentRunId}
			parentTaskId={parentTaskId}
			origin={origin}
			active={active}
			summary={<>
				运行记录{steps.length > 0 && `（${steps.length}）`}
				<span role="status" className="ad-chat-turn-status">{turnStatus}</span>
				{taskStatus && <span role="status" className="ad-chat-turn-status">{taskStatus}</span>}
				{running && " · " + running.label}
			</>}
		>
			{children}
			{steps.length > 0 && <ol>
				{steps.map(([key, { label, status }]) => (
					<li key={key}>
						{label}
						{status &&
							" · " + (status === "执行中" && !active ? ending : status)}
					</li>
				))}
			</ol>}
		</ModelLogDetails>
	);
}
