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
import { ModelLogDetails } from "./model-log-details";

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
			summary={steps.length ? <>运行记录（{steps.length}）{running && " · " + running.label}</> : "运行记录"}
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
