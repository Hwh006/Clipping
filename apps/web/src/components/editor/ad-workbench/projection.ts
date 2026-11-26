import {
	candidateGap,
	groundShotTags,
	words,
	pickClip,
	skuClips,
} from "../../../../../../rust/ad-script/search";
import type {
	AdCatalog,
	AdClip,
	AdShot,
	ChosenRange, SelectionFrame,
	CandidateRange,
	SelectionOutcome,
} from "../../../../../../rust/ad-script/types";
import type { AdTimelineReceipt, AdTimelineRow } from "@/lib/ad-timeline";
import { storyboardStep } from "./storyboard-run";
import { ApiError, api } from "../ad-library/client";
import type { QueryResult } from "../ad-library/types";
import type { AdTask, QueryFailures } from "./task-store";
import { applyShotSelection } from "./selection-writeback";

export function catalogClips({
	shots,
	catalog,
	previous = {},
}: {
	shots: AdShot[];
	catalog: AdCatalog;
	previous?: Record<string, AdClip>;
}) {
	const ids = new Set(
		shots.flatMap((s) =>
			s.chosenRange
				? [...s.candidateIds, s.chosenRange.clipId]
				: s.candidateIds,
		),
	);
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
	signal,
}: {
	projectId: string;
	legacyIds?: string[];
	signal?: AbortSignal;
}): Promise<AdCatalog> {
	const params = new URLSearchParams({ projectId });
	for (const id of legacyIds) params.append("legacyId", id);
	const response = await fetch("/api/ad-library/catalog?" + params, {
		cache: "no-store",
		signal,
	});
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
		shot.subject,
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
export class SupersededQuery extends Error {}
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

type VerifiedSelection = {
	protocol: "v3.1"; projectId: string; taskId: string; shotId: string; queryId: string;
	criteriaRevision: number; publishRevision: string; chosenRange?: ChosenRange; selected: CandidateRange[];
	status: "selected" | "blocked" | "missing"; reason: string; searchedAssetIds: string[]; pendingAssetIds: string[];
	decidedAt: number; frames: SelectionFrame[]; trace: unknown[]; evidenceIds: number[]; ruleHash: string; modelId: string;
};
export async function searchRow({
	projectId, taskId,
	shot,
	catalog,
	runId,
	copy,
	shotNumber = 1,
	total = 1,
	signal,
}: {
	projectId: string; taskId: string;
	shot: AdShot;
	catalog: AdCatalog;
	runId?: string;
	copy?: string;
	shotNumber?: number;
	total?: number;
	signal?: AbortSignal;
}): Promise<AdShot> {
	if (shot.tagConflicts?.length) return { ...shot, selectedIds: [], selection: undefined, chosenRange: undefined,
		candidateIds: [], candidateRanges: [], stale: true, gap: "字幕和标签冲突：" + shot.tagConflicts.map((item) => item.reason).join("；") };
	const key = JSON.stringify([projectId, taskId, shot.id]);
	const selection = {
		copy: copy ?? (shot.voiceover || shot.subtitle || shot.visual),
		shot: shotNumber,
		total,
		voiceover: shot.voiceover,
		subtitle: shot.subtitle,
		visual: shot.requiredView
			? shot.visual + " · " + shot.requiredView
			: shot.visual,
		durationSec: shot.duration,
		tagRequirements: shot.tagRequirements ?? shot.tags,
	};
	const criteria = searchCriteria(shot);
	const criteriaRevision =
		(shot.search?.criteriaRevision ?? 0) +
		Number(shot.search?.criteria !== criteria);
	const queryId = crypto.randomUUID();
	inFlight.set(key, queryId);
	try {
		if (!catalog.legacyIndexMatching && (shot.conditionsProtocol === "v3.1" || !shot.search || shot.search.protocol === "v3.1")) {
			const input = { shotId: shot.id, taskId, queryId, targetSkuId: shot.skuId, criteriaRevision,
				selection: { ...selection, subject: shot.subject, tagRequirements: shot.tags } };
			const perform = () => api.command<VerifiedSelection>({ projectId, name: "select_shot", input, signal });
			const result = runId ? await storyboardStep({ config: { name: "select_shot", projectId, runId,
				callId: queryId, input: { ...input, skuId: shot.skuId } }, perform }) : await perform();
			if (inFlight.get(key) !== queryId || result.queryId !== queryId || result.shotId !== shot.id ||
				result.taskId !== taskId || result.projectId !== projectId || result.criteriaRevision !== criteriaRevision)
				throw new SupersededQuery("本镜查询已过期。");
			const chosen = result.chosenRange;
			const search = { protocol: "v3.1" as const, runId, queryId, criteriaRevision, criteria,
				searchedAssetIds: result.searchedAssetIds, pendingAssetIds: result.pendingAssetIds,
				status: chosen ? "hit" as const : result.status === "missing" ? "empty" as const : "failed" as const,
				selectionOutcome: chosen ? "selected" as const : result.status === "missing" ? "no_content" as const : "index_missing" as const,
				missing: chosen ? undefined : result.reason, publishRevision: result.publishRevision,
				trace: result.trace, frames: result.frames, ruleHash: result.ruleHash, modelId: result.modelId };
			if (result.status === "blocked") throw new ShotLookupError({ message: result.reason, search });
			return { ...shot, stale: false, chosenRange: chosen, selectedIds: chosen ? [chosen.clipId] : [],
				candidateIds: chosen ? [chosen.clipId] : [], candidateRanges: result.selected, gap: chosen ? "" : result.reason, search,
				selection: chosen ? { source: "skill", protocol: "v3.1", taskId, reason: result.reason,
					evidence: result.frames.filter((frame) => result.evidenceIds.includes(frame.id)),
					queryId, criteriaRevision, publishRevision: result.publishRevision, decidedAt: result.decidedAt } : undefined };
		}
		const perform = () =>
			api.command<QueryResult>({
				projectId,
				name: catalog.legacyIndexMatching ? "browseClips" : "find_clips",
				signal,
				input: {
					targetSkuId: shot.skuId,
					shotId: shot.id,
					queryId,
					criteriaRevision,
					selection: catalog.legacyIndexMatching ? undefined : selection,
					criteria: {
						tags: [
							...new Set([
								...shot.tags,
								...(shot.tagRequirements ?? []).filter((tag) =>
									tag.includes("/"),
								),
							]),
						],
						description: shot.visual,
						terms: words(
							[shot.visual, shot.subtitle, shot.voiceover].join(" "),
						).filter((term) => term.length > 1),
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
		if (
			result.candidates &&
			(result.projectId !== projectId ||
				result.queryId !== queryId ||
				result.shotId !== shot.id ||
				result.targetSkuId !== shot.skuId ||
				result.criteriaRevision !== criteriaRevision)
		)
			throw new Error("素材查询回执的项目、镜头或版本不一致，请重新查询。");
		const ids = new Set(result.matches.map((match) => match.segmentId));
		const pendingAssetIds = result.unprocessedAssetIds ?? [];
		const search = {
			runId,
			queryId,
			criteriaRevision,
			criteria,
			searchedAssetIds: result.coverage?.searchedAssetIds ?? [],
			pendingAssetIds,
		};
		if (
			result.assetMatches ||
			result.decision ||
			result.outcome === "unavailable"
		) {
			const available = new Map(
				skuClips(catalog, shot.productId, shot.skuId)
					.filter(
						(clip) => clip.outputKind === "clip_index" && ids.has(clip.id),
					)
					.map((clip) => [clip.id, clip]),
			);
			if (result.selected?.some(({ rangeId }) => !available.has(rangeId)))
				throw new Error("素材索引已更新，请重新查片。");
			const written =
				result.outcome !== "unavailable" &&
				result.selected &&
				result.publishRevision
					? await applyShotSelection({
							projectId,
							shotId: shot.id,
							queryId,
							criteriaRevision,
							publishRevision: result.publishRevision,
							selected: result.selected,
							assetMatches: result.assetMatches ?? [],
							fallback: result.fallback === true,
							signal,
						})
					: undefined;
			if (inFlight.get(key) !== queryId)
				throw new SupersededQuery("旧查询的结果已过期。");
			const suggestions = written?.selected ?? [];
			const matching = new Map(
				result.matches.map((entry) => [entry.segmentId, entry]),
			);
			const candidateRanges: CandidateRange[] = suggestions.flatMap((item) => {
				const clip = available.get(item.rangeId);
				if (!clip) return [];
				return [
					{
						...item,
						fromSec: item.fromSec ?? clip.sourceIn,
						toSec: item.toSec ?? clip.sourceOut,
						representativeAtSec: matching.get(item.rangeId)
							?.representativeAtSec,
					},
				];
			});
			const candidateIds =
				result.outcome === "unavailable"
					? [...ids].filter((id) => available.has(id))
					: [...new Set(candidateRanges.map((range) => range.rangeId))];
			const selectionOutcome: SelectionOutcome =
				result.outcome === "unavailable"
					? "not_selected"
					: candidateIds.length
						? "selected"
						: result.decision?.missing
							? "no_content"
							: result.outcome === "incomplete" ||
								  !search.searchedAssetIds.length
								? "index_missing"
								: "not_selected";
			const refreshed = groundShotTags(
				{
					...shot,
					stale: false,
					candidateIds,
					candidateRanges,
					selectedIds: written?.selectedIds ?? [],
					selection: written?.selection,
					search: {
						...search,
						status:
							selectionOutcome === "selected"
								? "hit"
								: selectionOutcome === "no_content"
									? "empty"
									: "pending",
						selectionOutcome,
						missing: result.decision?.missing || undefined,
						assetMatches: result.assetMatches,
						publishRevision: result.publishRevision,
						fallback: result.fallback,
					},
				},
				catalog,
			);
			return result.outcome === "unavailable" && result.rejection?.reason
				? { ...refreshed, gap: result.rejection.reason }
				: refreshed;
		}
		const lexicalShot =
			catalog.legacyIndexMatching && shot.search?.selectionOutcome
				? {
						...shot,
						search: undefined,
						candidateRanges: undefined,
						selectedIds: null,
						selection: undefined,
					}
				: shot;
		const next = groundShotTags(lexicalShot, {
			...catalog,
			clips: catalog.clips.filter((clip) => ids.has(clip.id)),
		});
		return {
			...next,
			stale: false,
			search: {
				...search,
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
		if (error instanceof ShotLookupError) throw error;
		if (error instanceof ApiError && error.body.code === "STALE_SELECTION")
			throw new SupersededQuery(error.message);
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
	projectId, taskId,
	rows,
	catalog,
	signal,
	runId,
	copy,
	rowsForContext = rows,
	onSettled,
}: {
	projectId: string; taskId: string;
	rows: AdShot[];
	catalog: AdCatalog;
	signal: AbortSignal;
	runId?: string;
	copy?: string;
	rowsForContext?: AdShot[];
	onSettled?: (shot: AdShot) => Promise<void>;
}) {
	let offset = 0;
	const shots = [...rows];
	const failures: QueryFailures = {};
	const fullCopy =
		copy ??
		rowsForContext
			.map((row) => row.voiceover || row.subtitle || row.visual)
			.join("\n");
	const positions = new Map(
		rowsForContext.map((row, index) => [row.id, index + 1]),
	);
	async function next() {
		while (offset < rows.length) {
			signal.throwIfAborted();
			const i = offset++,
				row = rows[i];
			try {
				shots[i] = await searchRow({
					projectId, taskId,
					shot: row,
					catalog,
					runId,
					copy: fullCopy,
					shotNumber: positions.get(row.id) ?? i + 1,
					total: rowsForContext.length,
					signal,
				});
			} catch (e) {
				signal.throwIfAborted();
				if (e instanceof SupersededQuery) throw e;
				shots[i] = {
					...row,
					stale: true, chosenRange: undefined, selection: undefined, selectedIds: [],
					search: e instanceof ShotLookupError ? e.search : undefined,
					candidateIds: [],
					candidateRanges: [],
					gap: "",
				};
				failures[row.id] = {
					attempts: 1,
					reason: e instanceof Error ? e.message : String(e),
				};
			}
			if (!failures[row.id]) await onSettled?.(shots[i]);
		}
	}
	await Promise.all(Array.from({ length: Math.min(4, rows.length) }, next));
	signal.throwIfAborted();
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
