import {
	candidateGap,
	refreshShot,
	pickClip,
	type AdCatalog,
	type AdClip,
	type AdShot,
} from "@/lib/ad-script";
import type { AdTimelineReceipt, AdTimelineRow } from "@/lib/ad-timeline";
import { api } from "../ad-library/client";
import type { QueryResult } from "../ad-library/types";
import type { AdTask, QueryFailures } from "./task-store";

export function catalogClips(
	shots: AdShot[],
	catalog: AdCatalog,
	previous: Record<string, AdClip> = {},
) {
	const ids = new Set(shots.flatMap((s) => s.candidateIds));
	return Object.fromEntries(
		[...Object.values(previous), ...catalog.clips]
			.filter((c) => ids.has(c.id))
			.map((c) => [c.id, c]),
	);
}
export function actualTask(task: AdTask, receipt: AdTimelineReceipt): AdTask {
	const shots = receipt.shots.map((actual) => {
		const known =
			task.shots.find((s) => s.id === actual.id) ??
			task.initial?.shots.find((s) => s.id === actual.id);
		const segment = actual.segments[0];
		const actualTags = [
			...new Set(actual.segments.flatMap((item) => item.tags)),
		];
		if (known) {
			const previouslyGap = task.receipt?.shots.find(
				(row) => row.id === actual.id,
			)?.gap;
			if (
				actual.segments.length &&
				(previouslyGap || (!task.receipt && known.gap))
			) {
				return { ...known, gap: "" };
			}
			return known;
		}
		return {
			id: actual.id,
			section: "手动插入",
			productId: task.productId,
			skuId: task.skuId,
			duration: actual.duration,
			transition: 0,
			visual: segment?.sourceName ?? "手动镜头",
			subject: "",
			action: "",
			shotSize: "",
			camera: "",
			subtitle: "",
			voiceover: "",
			keywords: [],
			tags: actualTags,
			candidateIds: [],
			selectedIds: null,
			gap: "",
		} satisfies AdShot;
	});
	const failures = { ...task.failures };
	for (const s of receipt.shots) {
		if (
			task.receipt?.shots.find((old) => old.id === s.id)?.queryFailed &&
			!s.queryFailed
		)
			delete failures[s.id];
	}
	const order = task.pendingOrder;
	const pendingOrder =
		order?.length === shots.length &&
		shots.every((s) => order.includes(s.id)) &&
		order.some((id, i) => shots[i].id !== id)
			? order
			: undefined;
	const arranged = pendingOrder
		? pendingOrder.map((id) => shots.find((s) => s.id === id)!)
		: shots;
	return { ...task, shots: arranged, receipt, failures, pendingOrder };
}
export function timelineRow(
	shot: AdShot,
	catalog: AdCatalog,
	failures: QueryFailures,
	used: string[] = [],
): AdTimelineRow {
	const failure = failures[shot.id];
	const clip = !failure ? pickClip(shot, catalog, used) : undefined;
	const duration = clip ? clip.sourceOut - clip.sourceIn : shot.duration;
	return {
		id: shot.id,
		skuId: shot.skuId,
		duration,
		transition: shot.transition < duration ? shot.transition : 0,
		subtitle: shot.subtitle,
		keywords: shot.keywords,
		clip,
		queryFailed: !!failure,
		gapReason:
			failure?.reason || (!clip ? candidateGap(shot, catalog) : undefined),
	};
}
export function timelineRows(
	shots: AdShot[],
	catalog: AdCatalog,
	failures: QueryFailures,
) {
	const used: string[] = [];
	return shots.map((shot) => {
		const row = timelineRow(shot, catalog, failures, used);
		if (row.clip) used.push(row.clip.id);
		return row;
	});
}
export async function fetchCatalog(projectId: string): Promise<AdCatalog> {
	const response = await fetch(
		"/api/ad-library/catalog?projectId=" + encodeURIComponent(projectId),
		{ cache: "no-store" },
	);
	if (!response.ok)
		throw new Error("读取素材库失败（" + response.status + "）。请重试查询。");
	const result = await response.json();
	if (!Array.isArray(result.products) || !Array.isArray(result.clips))
		throw new Error("素材库响应不完整。");
	return result;
}

export async function searchRow(
	projectId: string,
	shot: AdShot,
	catalog: AdCatalog,
): Promise<AdShot> {
	const result = await api.command<QueryResult>(projectId, "find_clips", {
		targetSkuId: shot.skuId,
		shotId: shot.id,
		queryId: crypto.randomUUID(),
		criteria: { tags: shot.tags, description: shot.visual },
	});
	if (result.queryStatus !== "succeeded")
		throw new Error(result.reason || "素材查询未完成。");
	const ids = new Set(result.matches.map((s) => s.segmentId));
	return refreshShot(shot, {
		...catalog,
		clips: catalog.clips.filter((clip) => ids.has(clip.id)),
	});
}

export async function searchRows(
	projectId: string,
	rows: AdShot[],
	catalog: AdCatalog,
	signal: AbortSignal,
) {
	let offset = 0;
	const shots = [...rows];
	const failures: QueryFailures = {};
	async function next() {
		while (offset < rows.length) {
			signal.throwIfAborted();
			const i = offset++,
				row = rows[i];
			try {
				shots[i] = await searchRow(projectId, row, catalog);
			} catch (e) {
				shots[i] = { ...row, candidateIds: [], gap: "" };
				failures[row.id] = {
					attempts: 1,
					reason: e instanceof Error ? e.message : String(e),
				};
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(4, rows.length) }, next));
	return { shots, failures };
}

export function coverageNotice(catalog: AdCatalog, skuId: string) {
	const info = (
		catalog as AdCatalog & {
			coverage?: {
				skuId: string;
				searchedAssetIds: string[];
				unprocessedDetails: {
					assetId: string;
					reason?: string;
					status: string;
				}[];
			}[];
		}
	).coverage?.find((c) => c.skuId === skuId);
	if (!info?.unprocessedDetails.length) return "";
	return (
		"已查 " +
		info.searchedAssetIds.length +
		" 条就绪原片；尚未纳入 " +
		info.unprocessedDetails.length +
		" 条：" +
		info.unprocessedDetails
			.map((d) => (d.reason || d.status) + "（" + d.assetId.slice(0, 8) + "）")
			.join("、")
	);
}
