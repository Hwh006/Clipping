"use client";
import { useEffect, useState } from "react";
import {
	readRunEvents,
	runtimeEventName,
	type RunEvent,
} from "@/lib/ad-runtime/events";

export function RuntimeEvents({
	projectId,
	runId,
}: {
	projectId: string;
	runId: string;
}) {
	const [rows, setRows] = useState<RunEvent[]>([]);
	useEffect(() => {
		let live = true;
		const bySeq = new Map<number, RunEvent>();
		let lastContiguous = 0;
		const accept = (items: RunEvent[]) => {
			if (!live) return;
			let changed = false;
			for (const row of items) {
				if (
					row.projectId !== projectId ||
					row.runId !== runId ||
					bySeq.has(row.seq)
				)
					continue;
				bySeq.set(row.seq, row);
				changed = true;
			}
			if (!changed) return;
			while (bySeq.has(lastContiguous + 1)) lastContiguous++;
			setRows([...bySeq.values()].sort((a, b) => a.seq - b.seq));
		};
		const receive = (event: Event) => {
			if (event instanceof CustomEvent) accept([event.detail]);
		};
		const reload = () => {
			void readRunEvents({ projectId, runId, after: lastContiguous })
				.then(accept)
				.catch(() => {});
		};
		const channel =
			typeof BroadcastChannel === "undefined"
				? undefined
				: new BroadcastChannel(runtimeEventName);
		if (channel) channel.onmessage = reload;
		window.addEventListener("online", reload);
		window.addEventListener(runtimeEventName, receive);
		window.addEventListener("focus", reload);
		reload();
		return () => {
			live = false;
			channel?.close();
			window.removeEventListener("online", reload);
			window.removeEventListener(runtimeEventName, receive);
			window.removeEventListener("focus", reload);
		};
	}, [projectId, runId]);
	const visible = rows.filter(
		(row) => row.runId === runId && row.projectId === projectId,
	);
	if (!visible.length) return null;
	return (
		<details className="ad-chat-runtime">
			<summary>运行记录（{visible.length}）</summary>
			<ol>
				{visible.map((row) => (
					<li key={row.seq}>{row.summary}</li>
				))}
			</ol>
		</details>
	);
}
