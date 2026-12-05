"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelLogRow } from "@/lib/ad-runtime/model-log";

type LogIdentity = Pick<ModelLogRow, "projectId" | "runId">;
type ReadScope = LogIdentity & { taskId?: string; n0Only?: boolean; since?: number; before?: number };

type ModelLogProps = {
	projectId: string;
	runId?: string;
	alternateRunId?: string;
	alternateRunSince?: number;
	before?: number;
	parentRunId?: string;
	parentTaskId?: string;
	origin?: LogIdentity;
	active: boolean;
	summary?: ReactNode;
	children?: ReactNode;
};

function matchesScope(row: ModelLogRow, scope: ReadScope) {
	return row.projectId === scope.projectId && row.runId === scope.runId &&
		(!scope.taskId || row.taskId === scope.taskId) &&
		(scope.since === undefined || row.timestamp >= scope.since) &&
		(scope.before === undefined || row.timestamp < scope.before) &&
		(!scope.n0Only || row.node.startsWith("N0"));
}

const labels = {
	input: "模型输入",
	reasoning: "推理摘要",
	output: "模型输出",
	error: "模型错误",
};

function ModelCall({ rows, fromOrigin }: { rows: ModelLogRow[]; fromOrigin: boolean }) {
	const [open, setOpen] = useState(false);
	const first = rows[0];
	const finalOutput = rows.findLast(({ phase, partial }) => phase === "output" && !partial);
	const lastError = rows.findLast(({ phase }) => phase === "error");
	const failed = Boolean(lastError && (!finalOutput || lastError.seq > finalOutput.seq));
	const completed = Boolean(finalOutput && !failed);
	const hasSummary = rows.some(({ phase, text }) => phase === "reasoning" && text.trim());
	const lastOutputUpdate = rows.findLast(({ phase, partial }) => phase === "output" && partial);
	const displayed = rows.filter(row => row.phase !== "output" || !row.partial ||
		(!finalOutput && row === lastOutputUpdate));
	return (
		<details className="rounded border border-border p-2" onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary className="cursor-pointer wrap-anywhere text-foreground">
				{[first.node, first.model, ["codex", "opencut-codex-cli"].includes(first.provider) ? "Codex CLI" : first.provider]
					.filter(Boolean).join(" · ")}
				{fromOrigin && " · 原项目"}
				{first.segmentId && " · 段 " + first.segmentId}
				{completed ? " · 已返回" : failed ? " · 失败" : ""}
			</summary>
			{open && (
				<dl className="mt-1 space-y-1">
					{displayed.map(({ seq, phase, partial, text }) => (
						<div key={seq}>
							<dt>{phase === "output" && partial ? "模型输出（进行中）" : labels[phase]}</dt>
							<dd>
								<pre className="max-h-56 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere text-foreground">{text}</pre>
							</dd>
						</div>
					))}
					{completed && !hasSummary && <div><dt>推理摘要</dt><dd>模型未返回推理摘要</dd></div>}
				</dl>
			)}
		</details>
	);
}

function ScopedModelLog({
	projectId, runId, alternateRunId, alternateRunSince, before, parentRunId, parentTaskId, origin, active, summary, children,
}: ModelLogProps & { runId: string }) {
	const [open, setOpen] = useState(false);
	const [rows, setRows] = useState<ModelLogRow[]>([]);
	const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
	const cursors = useRef(new Map<string, number>());
	const reading = open || active;
	const originProjectId = origin?.projectId;
	const originRunId = origin?.runId;
	const scopes = useMemo(() => {
		const result: ReadScope[] = [...new Set([runId, alternateRunId, parentRunId])]
			.flatMap(id => !projectId || !id || id === parentRunId && !parentTaskId ? [] : [{
				projectId, runId: id, taskId: id === parentRunId ? parentTaskId : undefined,
				since: id === alternateRunId && id !== runId ? alternateRunSince : undefined,
				before,
			}]);
		if (originProjectId && originRunId && originProjectId !== projectId)
			result.push({ projectId: originProjectId, runId: originRunId, n0Only: true, before });
		return result;
	}, [projectId, runId, alternateRunId, alternateRunSince, before, parentRunId, parentTaskId, originProjectId, originRunId]);

	useEffect(() => {
		if (!reading || !scopes.length) return;
		const stop = new AbortController();
		const { signal } = stop;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = async () => {
			const results = await Promise.allSettled(scopes.map(async scope => {
				const key = JSON.stringify(scope);
				while (!signal.aborted) {
					const after = cursors.current.get(key) ?? 0;
					const params = new URLSearchParams({ projectId: scope.projectId, runId: scope.runId, after: String(after) });
					const response = await fetch("/api/ad-runtime/model-log?" + params, { signal, cache: "no-store" });
					if (!response.ok) throw new Error("模型日志读取失败。");
					const { events, nextAfter } = await response.json() as { events: ModelLogRow[]; nextAfter: number };
					if (signal.aborted || nextAfter <= after || !events.length) return;
					const matching = events.filter(row => row.seq > after && matchesScope(row, scope));
					if (matching.length) setRows(previous => {
						const seen = new Set(previous.map(row => `${row.projectId}:${row.seq}`));
						return [...previous, ...matching.filter(row => !seen.has(`${row.projectId}:${row.seq}`))];
					});
					cursors.current.set(key, nextAfter);
				}
			}));
			if (signal.aborted) return;
			setStatus(results.every(result => result.status === "fulfilled") ? "ready" : "error");
			timer = setTimeout(() => void poll(), active ? 1500 : 5000);
		};
		void poll();
		return () => {
			stop.abort();
			if (timer) clearTimeout(timer);
		};
	}, [scopes, reading, active]);

	const calls = new Map<string, ModelLogRow[]>();
	if (open) {
		for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
			if (!scopes.some(scope => matchesScope(row, scope))) continue;
			const key = JSON.stringify([row.projectId, row.runId, row.node, row.callId]);
			const call = calls.get(key);
			if (call) call.push(row);
			else calls.set(key, [row]);
		}
	}

	return (
		<details
			className="ad-chat-runtime mt-1 text-xs text-muted-foreground"
			onToggle={(event) => setOpen(event.currentTarget.open)}
		>
			<summary className="cursor-pointer">{summary ?? "模型日志"}</summary>
			{open && (
				<>
					{children}
					{scopes.length > 0 && <div className="mt-1 space-y-1">
						{[...calls].map(([key, events]) => (
							<ModelCall key={key} rows={events} fromOrigin={events[0].projectId !== projectId} />
						))}
						{status === "error" && <p role="status">模型日志暂时无法读取。</p>}
						{!calls.size && status !== "error" && (
							<p role="status">{status === "loading" ? "正在读取模型日志…" : active ? "等待模型请求…" : "暂无模型日志。"}</p>
						)}
					</div>}
				</>
			)}
		</details>
	);
}

export function ModelLogDetails(props: ModelLogProps) {
	if ((!props.projectId && !props.children) || !props.runId) return null;
	return <ScopedModelLog key={JSON.stringify([props.projectId, props.runId])} {...props} runId={props.runId} />;
}
