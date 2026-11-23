import {
	candidateGap,
	groundShotTags,
	words,
	pickClip,
} from "../../../../../../rust/ad-script/search";
import type {
	AdCatalog,
	AdClip,
	AdShot,
} from "../../../../../../rust/ad-script/types";
import type { AdTimelineReceipt, AdTimelineRow } from "@/lib/ad-timeline";
import { storyboardStep } from "./storyboard-run";
import { api } from "../ad-library/client";
import type { QueryResult } from "../ad-library/types";
import type { AdTask, QueryFailures } from "./task-store";

export function catalogClips({
	shots,
	catalog,
	previous = {},
}: {
	shots: AdShot[];
	catalog: AdCatalog;
	previous?: Record<string, AdClip>;
}) {
	const ids = new Set(shots.flatMap((s) =>
		s.chosenRange ? [...s.candidateIds, s.chosenRange.clipId] : s.candidateIds,
	));
	return Object.fromEntries(
		[...Object.values(previous), ...catalog.clips]
			.filter((c) => ids.has(c.id))
			.map((c) => [c.id, c]),
	);
}
export function actualTask({
	task,
	receipt,
}: {
	task: AdTask;
	receipt: AdTimelineReceipt;
}): AdTask {
	const shots = receipt.shots.map((actual) => {
		const known =
			task.shots.find((s) => s.id === actual.id) ??
			task.initial?.shots.find((s) => s.id === actual.id);
		const segment = actual.segments[0];
		const actualTags = [
			...new Set(actual.segments.flatMap((item) => item.tags)),
		];
		if (known) {
			const texts = actual.subtitles?.map((element) => element.text);
			return {
				...known,
				duration: actual.duration,
				subtitle: texts?.length
					? texts.join("\n")
					: actual.gap
						? known.subtitle
						: "",
				gap: actual.gap ? (actual.gapReason ?? known.gap) : "",
			};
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
export function timelineRow({
	shot,
	catalog,
	failures,
	used = [],
}: {
	shot: AdShot;
	catalog: AdCatalog;
	failures: QueryFailures;
	used?: string[];
}): AdTimelineRow {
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
export function timelineRows({
	shots,
	catalog,
	failures,
}: {
	shots: AdShot[];
	catalog: AdCatalog;
	failures: QueryFailures;
}) {
	const used: string[] = [];
	return shots.map((shot) => {
		const row = timelineRow({ shot, catalog, failures, used });
		if (row.clip) used.push(row.clip.id);
		return row;
	});
}
export async function fetchCatalog({
	projectId,
	legacyIds = [],
}: { projectId: string; legacyIds?: string[] }): Promise<AdCatalog> {
	const params = new URLSearchParams({ projectId });
	for (const id of legacyIds) params.append("legacyId", id);
	const response = await fetch(
		"/api/ad-library/catalog?" + params,
		{ cache: "no-store" },
	);
	if (!response.ok)
		throw new Error("读取素材库失败（" + response.status + "）。请重试查询。");
	const result = await response.json();
	if (!Array.isArray(result.products) || !Array.isArray(result.clips))
		throw new Error("素材库响应不完整。");
	return result;
}

export function searchCriteria(shot: AdShot) {
	return JSON.stringify([
		shot.productId,
		shot.skuId,
		shot.visual,
		shot.subtitle,
		shot.voiceover,
		shot.tags,
		shot.tagRequirements ?? [],
		shot.requiredView ?? "",
		shot.duration,
	]);
}
const inFlight = new Map<string, string>();
class SupersededQuery extends Error {}
export class ShotLookupError extends Error {
	constructor({
		message,
		search,
	}: {
		message: string;
		search: NonNullable<AdShot["search"]>;
	}) {
		super(message);
		this.search = search;
	}
	readonly search: NonNullable<AdShot["search"]>;
}

export async function searchRow({
	projectId,
	shot,
	catalog,
	runId,
}: {
	projectId: string;
	shot: AdShot;
	catalog: AdCatalog;
	runId?: string;
}): Promise<AdShot> {
	const key = JSON.stringify([projectId, shot.id]);
	const criteria = searchCriteria(shot);
	const criteriaRevision =
		(shot.search?.criteriaRevision ?? 0) +
		Number(shot.search?.criteria !== criteria);
	const queryId = crypto.randomUUID();
	inFlight.set(key, queryId);
	try {
		const perform = () =>
			api.command<QueryResult>({
				projectId,
				name: "find_clips",
				input: {
					targetSkuId: shot.skuId,
					shotId: shot.id,
					queryId,
					criteriaRevision,
					criteria: {
						tags: [...new Set([
							...shot.tags,
							...(shot.tagRequirements ?? []).filter((tag) => tag.includes("/")),
						])],
						description: shot.visual,
						terms: words([shot.visual, shot.subtitle, shot.voiceover].join(" ")).filter((term) => term.length > 1),
						plannedDuration: shot.duration,
					},
				},
			});
		const result = runId
			? await storyboardStep({
					config: {
						name: "clip_search",
						projectId,
						runId,
						callId: queryId,
						input: {
							skuId: shot.skuId,
							shotId: shot.id,
							criteriaRevision,
							criteria,
						},
					},
					perform,
				})
			: await perform();
		if (inFlight.get(key) !== queryId)
			throw new SupersededQuery("旧查询的结果已过期。");
		if (result.queryStatus !== "succeeded")
			throw new Error(result.reason || "素材查询未完成。");
		if (result.candidates && (
			result.projectId !== projectId || result.queryId !== queryId ||
			result.shotId !== shot.id || result.targetSkuId !== shot.skuId ||
			result.criteriaRevision !== criteriaRevision
		)) throw new Error("素材查询回执的项目、镜头或版本不一致，请重新查询。");
		const ids = new Set(result.matches.map((match) => match.segmentId));
		const next = groundShotTags(shot, {
			...catalog,
			clips: catalog.clips.filter((clip) => ids.has(clip.id)),
		});
		const pendingAssetIds = result.unprocessedAssetIds ?? [];
		return {
			...next,
			search: {
				runId,
				queryId,
				criteriaRevision,
				criteria,
				searchedAssetIds: result.coverage?.searchedAssetIds ?? [],
				pendingAssetIds,
				status: next.candidateIds.length
					? "hit"
					: pendingAssetIds.length
						? "pending"
						: "empty",
			},
		};
	} catch (error) {
		if (inFlight.get(key) !== queryId)
			throw new SupersededQuery("旧查询的结果已过期。");
		const reason = error instanceof Error ? error.message : String(error);
		throw new ShotLookupError({
			message: reason,
			search: {
				runId,
				queryId,
				criteriaRevision,
				criteria,
				searchedAssetIds: [],
				pendingAssetIds: [],
				status: "failed",
			},
		});
	} finally {
		if (inFlight.get(key) === queryId) inFlight.delete(key);
	}
}

export async function searchRows({
	projectId,
	rows,
	catalog,
	signal,
	runId,
}: {
	projectId: string;
	rows: AdShot[];
	catalog: AdCatalog;
	signal: AbortSignal;
	runId?: string;
}) {
	let offset = 0;
	const shots = [...rows];
	const failures: QueryFailures = {};
	async function next() {
		while (offset < rows.length) {
			signal.throwIfAborted();
			const i = offset++,
				row = rows[i];
			try {
				shots[i] = await searchRow({ projectId, shot: row, catalog, runId });
			} catch (e) {
				if (e instanceof SupersededQuery) throw e;
				shots[i] = {
					...row,
					search: e instanceof ShotLookupError ? e.search : undefined,
					candidateIds: [],
					gap: "",
				};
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

export function coverageNotice({
	catalog,
	skuId,
}: {
	catalog: AdCatalog;
	skuId: string;
}) {
	const info = catalog.coverage?.find((c) => c.skuId === skuId);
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
