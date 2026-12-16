import { readProjectSlots } from "./project-slot-store";
import { mergeProjectAssetScope } from "../../../../../../rust/ad-script/project-slots";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import type { EditorCore } from "@/core";
import { NativeEditConflict, nativeEditTarget, nativeWindow, type NativeEditTarget } from "@/lib/ad-timeline/native-project-edit";
import { usedSemanticSources, type SemanticSegment, type SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { replacementRequirement, replaceProjectSegment } from "../../../../../../rust/ad-script/project-picture-edit";
import { planSemanticPictureEdit, semanticPictureEditSearch } from "../../../../../../rust/ad-script/semantic-picture-edit";
import { findProjectAssets, mayNameSourceFile, projectSourceHints, resolveProjectSourceScope } from "../../../../../../rust/ad-script/project-source-scope";
import { canonical } from "../../../../../../rust/ad-script/tool-registry";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { readSemanticRun, readSemanticVersion } from "./semantic-ledger";
import { savedSegmentTime } from "./project-facts";
import { piSelectSegment } from "./semantic-io";
import { nativeShotRequest } from "./semantic-revision-run";

type SavedRef = { projectId: string; taskId: string; sceneId: string; version: number; revision: string; segmentId: string };
type SearchResult = { selection: SegmentSelection; skillVersion: string; skillFingerprint: string; trace?: unknown; };
type SelectionScope = { allowedAssetIds?: string[]; excludedAssetIds: string[] };
type Proof = SearchResult & { segment: SemanticSegment; ref?: SavedRef; visual?: string; operationId: string; nativeTarget?: NativeEditTarget; sourceScope: SelectionScope };
const selections = new WeakMap<object, Proof>();
export function verifiedAssetSelection(value: unknown) {
	return value && typeof value === "object" ? selections.get(value) : undefined;
}

type Input = { projectId: string; taskId?: string; message: string; name: string; args: Record<string, unknown>; signal: AbortSignal; editor?: EditorCore; includeBinding?: boolean };
const missing = (reason: string): PiWorkbenchReply => ({ status: "unresolved", value: { reason } });
const shortSearchDetail = (detail: string) => detail.trim().match(/^[^。！？\r\n]+[。！？]?/u)?.[0].slice(0, 160);

export async function readProjectAssets({ projectId, taskId, message, name, args, signal, editor, includeBinding }: Input): Promise<PiWorkbenchReply> {
	signal.throwIfAborted();
	if (name === "asset_list" || name === "asset_get") {
		const { assets } = await api.command<{ assets: Asset[] }>({ projectId, name: "asset_list", signal });
		const offset = Number(args.offset ?? 0);
		const limit = Number(args.limit ?? 16);
		if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return missing("分页范围无效。");
		const items = assets.filter(a => !args.skuId || a.boundSkuId === args.skuId);
		if (name === "asset_get") {
			if (!items.some(a => a.assetId === args.assetId)) return { status: "no-match", value: { projectId, assetId: args.assetId } };
			const a = await api.command<Asset>({ projectId, name, input: { assetId: args.assetId }, signal });
			const segments = a.indexSegments ?? a.segments ?? [];
			return { status: "completed", value: { projectId, assetId: a.assetId, filename: a.filename, skuId: a.boundSkuId, status: a.status,
				...(includeBinding && { bindingRevision: a.bindingRevision, latestRunId: a.latestRunId }),
				publishedRunId: a.publishedRunId, durationSec: a.durationSec, segments: segments.slice(offset, offset + limit),
				nextOffset: offset + limit < segments.length ? offset + limit : null } };
		}
		const matching = typeof args.query === "string" ? findProjectAssets(items, args.query) : items;
		return { status: "completed", value: { projectId, scope: "library", total: matching.length,
			assets: matching.slice(offset, offset + limit).map(a => ({ assetId: a.assetId, filename: a.filename, skuId: a.boundSkuId,
				status: a.status, publishedRunId: a.publishedRunId })), nextOffset: offset + limit < matching.length ? offset + limit : null } };
	}
	if (name !== "project_search_assets") return missing("未登记的素材工具。");
	if (args.coverage !== undefined && args.coverage !== "candidate" && args.coverage !== "segment") return missing("素材查证范围无效。");
	const ref = args.ref as SavedRef | undefined;
	const visual = typeof args.visual === "string" ? args.visual.trim() : undefined;
	if (ref && (ref.projectId !== projectId || (taskId && ref.taskId !== taskId))) return missing("段落引用与所选项目或任务不符。");
	const saved = ref && await readSemanticVersion({ projectId, taskId: ref.taskId, number: ref.version });
	const opId = typeof args.operationId === "string" ? args.operationId : undefined;
	if (ref && opId) return missing("请选择保存版或待办运行中的一个查证范围。");
	const run = opId && !ref ? await readSemanticRun({ projectId, operationId: opId }) : undefined;
	const boundTask = taskId ?? ref?.taskId ?? run?.taskId;
	if (!boundTask || (run && (run.taskId !== boundTask || run.projectId !== projectId))) return missing("缺少对应工程的制作任务。");
	if (ref && (!saved || saved.sceneId !== ref.sceneId || saved.revision !== ref.revision || saved.arrangement.projectId !== projectId ||
		saved.arrangement.taskId !== boundTask)) return { status: "expired", value: "保存版引用已失效。" };
	const segmentId = ref?.segmentId ?? args.segmentId ?? run?.track?.gap?.segmentId;
	const gap = run?.track?.gap?.segmentId === segmentId ? run?.track?.gap : undefined;
	const targetId = typeof args.targetId === "string" ? args.targetId : gap?.targetId;
	const row = saved?.arrangement.segments.find(s => s.id === segmentId);
	const source = row ?? run?.prepared?.segments.find(s => s.id === segmentId);
	const copy = saved?.arrangement.copy ?? run?.prepared?.copy;
	if (!source || !copy || !source.targets.length) return missing("缺少原稿、段落或画面目标。");
	const targets = targetId ? source.targets.filter(t => t.id === targetId) : source.targets;
	if (!targets.length) return missing("该段中没有指定的画面目标。");
	let shot: ReturnType<typeof nativeShotRequest> | undefined;
	let nativeTarget: NativeEditTarget | undefined;
	if (args.elementId !== undefined) {
		const scene = editor?.scenes.getActiveSceneOrNull();
		if (!saved || !row || !scene || scene.id !== saved.sceneId || editor?.project.getActiveOrNull()?.metadata.id !== projectId ||
			typeof args.elementId !== "string" || targetId || args.coverage === "segment")
			return missing("单镜头查证需要当前工作轨中的段引用和元素 ID，请省略整段范围及独立目标 ID。");
		try {
			nativeTarget = nativeEditTarget(scene, "picture", row.id, row.timeline, args.elementId);
			shot = nativeShotRequest(saved, nativeTarget);
		} catch (error) {
			return {status:"expired",value:{code:"working_target_changed",detail:error instanceof Error ? error.message : "请重新定位实际镜头。",
				...(error instanceof NativeEditConflict && { segmentId: error.segmentId, candidates: error.candidates })}};
		}
	}
	const shotSearch = shot && semanticPictureEditSearch(shot);
	const fullWindow = Boolean(!shot && row && visual && !targetId && args.coverage !== "candidate");
	if (args.coverage === "segment" && !fullWindow) return missing("核对整段可替换的画面需要已保存段引用及整段的新画面要求。");
	const segment: SemanticSegment = shotSearch ? { ...shotSearch.segment,
		targets: shotSearch.segment.targets.map(t => visual ? { ...t, description: visual, tags: [], searchTerms: undefined } : t),
	} : row && visual && !targetId ? replacementRequirement(row, visual, row.criteriaRevision + 1) : {
		id: source.id, range: source.range, text: source.text, meaning: source.meaning, estimatedSeconds: source.estimatedSeconds,
		criteriaRevision: source.criteriaRevision, targets: visual ? targets.map(t => ({ ...t, description: visual, tags: [], searchTerms: undefined })) : targets,
	};
	const operationId = run?.operationId ?? saved!.operationId;
	const used = saved ? saved.arrangement.segments.map(s => s.selection) : run?.selections ?? [];
	const requestedAssetIds = Array.isArray(args.assetIds) ? args.assetIds as string[] : undefined;
	const sourceCatalog = requestedAssetIds !== undefined || args.sourceQueries !== undefined || mayNameSourceFile(message)
		? (await api.command<{assets: Asset[]}>({projectId, name: "asset_list", signal})).assets : [];
	const selectedScope = resolveProjectSourceScope(sourceCatalog, copy.skuId, args.sourceQueries, {
		allowedAssetIds: requestedAssetIds,
		excludedAssetIds: Array.isArray(args.excludedAssetIds) ? args.excludedAssetIds as string[] : undefined,
	});
	const sourceHints = selectedScope.explicit ? [] : projectSourceHints(sourceCatalog, copy.skuId, message);
	const defaults = run ? run.projectSlots : await readProjectSlots(projectId);
	const prior = mergeProjectAssetScope(defaults?.skuId && defaults.skuId !== copy.skuId ? undefined : defaults?.assetScope, run?.taskAssetScope);
	const { allowedAssetIds, excludedAssetIds, blocked } = mergeProjectAssetScope(prior, selectedScope);
	const restricted = selectedScope.explicit || Boolean(selectedScope.excludedAssetIds?.length) ||
		Array.isArray(args.sourceQueries) && args.sourceQueries.length > 0;
	const sourceScope = { explicit: selectedScope.explicit, restricted, allowedAssetIds, excludedAssetIds, hints: sourceHints,
		...(selectedScope.issues.length && { issues: selectedScope.issues }) };
	const searchTarget = { ref, visual, ...(nativeTarget ? { elementId: nativeTarget.elementId, targetTimeline: nativeWindow(nativeTarget.before[0].element) }
		: row && saved && { targetTimeline: savedSegmentTime(saved, row.id) }) };
	const sourceFailure = (code: string, reason: string) => ({ status: "unresolved" as const, value: { code, reason, ...searchTarget, sourceScope } });
	if (selectedScope.blocked || prior.blocked || blocked) return { status: "no-match", value: { ...searchTarget, sourceScope,
		code: selectedScope.blocked?.code ?? "asset_scope_unavailable",
		reason: selectedScope.blocked?.reason ?? "当前检索范围没有可用素材。", pictures: [] } };
	let checked: SearchResult;
	try {
		checked = await piSelectSegment<SearchResult>({ projectId, signal, input: {
			taskId: run?.mediaTaskId ?? saved?.arrangement.mediaTaskId ?? boundTask, productionTaskId: boundTask,
			skuId: copy.skuId, copyRevision: copy.revision, manuscript: copy.text, segment, selectionMode: "adjust",
			selectionPurpose: "project_search_assets",
			allowedAssetIds, excludedAssetIds, ...(sourceHints.length && { sourceHints }),
			window: shotSearch ? { ...shotSearch.window, requireFullCoverage: true } : row && args.coverage !== "candidate"
				? { startSec: row.timeline.startSec, endSec: row.timeline.endSec, ...(fullWindow && {requireFullCoverage:true}) } : undefined,
			usedSources: usedSemanticSources(used, source.id),
		} });
	} catch (error) {
		signal.throwIfAborted();
		const reason = error instanceof Error && shortSearchDetail(error.message);
		return { ...sourceFailure("asset_search_failed", reason || "素材查证失败。"), status: "retryable" };
	}
	const { selection, ...info } = checked;
	if (selection.projectId !== projectId || selection.taskId !== boundTask || selection.skuId !== copy.skuId ||
		selection.copyRevision !== copy.revision || selection.segmentId !== source.id || selection.criteriaRevision !== segment.criteriaRevision ||
		!selection.publishRevision) return sourceFailure("asset_receipt_mismatch", "查片回执与本次范围不符。");
	if (selection.pictures.some(({ source }) => excludedAssetIds.includes(source.assetId) ||
		allowedAssetIds && !allowedAssetIds.includes(source.assetId)))
		return sourceFailure("asset_selection_out_of_scope", "查证结果不在指定素材范围内。");
	const coverage = selection.coverage;
	const complete = !selection.resume?.length && !selection.placementIssue && segment.targets.every(t =>
		coverage.some(c => c.targetId === t.id && (c.status === "covered" || c.status === "missing")));
	const allMissing = complete && !selection.pictures.length && coverage.every(c => c.status === "missing");
	const duration = selection.placementIssue;
	const checkDetail = coverage.find(item => "detail" in item && item.detail.trim());
	const shortDetail = checkDetail && "detail" in checkDetail && shortSearchDetail(checkDetail.detail);
	const seconds = (value: number) => Number(value.toFixed(3));
	const reason = duration ? "已核验 " + seconds(duration.durationSec) + " 秒，要求 " +
		seconds(duration.minSec) + "–" + seconds(duration.maxSec) + " 秒。" :
		shortDetail || (allMissing ? (selectedScope.explicit ? "指定素材没有符合画面和时长要求的区间。" :
			"未找到符合画面和时长要求的素材。") : "画面或时长查证未完成。");
	const value = { projectId, taskId: boundTask, segmentId: source.id, operationId, targetId, criteriaRevision: source.criteriaRevision,
		...searchTarget,
		copyRevision: copy.revision, queryId: gap?.queryId, publishRevision: selection.publishRevision, protocol: selection.protocol, skillVersion: info.skillVersion,
		sourceScope,
		skillFingerprint: info.skillFingerprint, coverage, complete, placementScope: shot ? "shot" : fullWindow ? "segment" : "candidate",
		searches: selection.searches?.map(q => ({ queryId: q.queryId, targetId: q.targetId, terms: q.terms })),
		outcome: allMissing ? "missing" : complete ? "found" : "partial",
		...((allMissing || !complete) && { code: allMissing ? "no_verified_footage" : "footage_unverified", reason }),
		pictures: selection.pictures.map(p => ({
			id: p.id, source: p.source, targetIds: p.targetIds, reason: p.reason, evidenceSeconds: p.evidence.map(e => e.frameAtSec),
		})) };
	selections.set(value, { ...info, selection, segment, ref, visual, nativeTarget, operationId, sourceScope });
	if ((shot || fullWindow && saved) && complete && !allMissing) {
		try {
			if (shot) {
				const plan = planSemanticPictureEdit({ ...shot, selection });
				const source = plan.arrangement.segments.find(row => row.id === segment.id)?.selection.pictures
					.find(({ id }) => plan.changes.pictureIds.includes(id))?.source;
				value.pictures = value.pictures.filter(picture => canonical(picture.source) === canonical(source));
			} else replaceProjectSegment(saved!.arrangement, segment, selection);
		}
		catch (error) {
			const reason = error instanceof Error && shortSearchDetail(error.message);
			return { status: "completed", value: Object.assign(value, { complete: false, outcome: "partial", code: "footage_unverified",
				reason: reason || "查证到的素材尚未满足时长或入轨条件。" }) };
		}
	}
	return { status: allMissing ? "no-match" : complete || value.pictures.length ? "completed" : "unresolved", value };
}
