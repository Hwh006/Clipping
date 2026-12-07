import { useEffect, useState } from "react";
import { listIndependentSearches } from "./independent-search";

export function IndependentSearchStatus({ projectId, taskId, segmentId, revision }: {
	projectId: string; taskId: string; segmentId: string; revision: number;
}) {
	const [rows, setRows] = useState<Awaited<ReturnType<typeof listIndependentSearches>>>([]);
	useEffect(() => {
		let mounted = true;
		let timer: ReturnType<typeof setTimeout>;
		async function read() {
			const items = await listIndependentSearches(projectId, taskId, segmentId, revision);
			if (!mounted) return;
			setRows(items);
			if (items.some(item => item.status === "running")) timer = setTimeout(() => { void read().catch(() => {}); }, 600);
		}
		void read().catch(() => {});
		return () => { mounted = false; clearTimeout(timer); };
	}, [projectId, taskId, segmentId, revision]);
	return rows.map(row => <p className="ad-chat-text" key={row.number}>第 {row.number} 段{row.status === "running" ? "正在查片" :
		row.status === "checked" ? "已查片，等待前段决定后核对入轨条件" : "预查已暂停"}。{row.detail}</p>);
}
