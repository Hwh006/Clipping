import { readProjectSlots } from "./project-slot-store";
import { mergeProjectAssetScope } from "../../../../../../rust/ad-script/project-slots";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import type { EditorCore } from "@/core";
import { NativeEditConflict, nativeEditTarget, nativeWindow, type NativeEditTarget } from "@/lib/ad-timeline/native-project-edit";
import { usedSemanticSources, type SemanticSegment, type SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { replacementRequirement, replaceProjectSegment } from "../../../../../../rust/ad-script/project-picture-edit";
import { planSemanticPictureEdit, semanticPictureEditSearch } from "../../../../../../rust/ad-script/semantic-picture-edit";
import { mayNameSourceFile, projectSourceScope } from "../../../../../../rust/ad-script/project-source-scope";
import { canonical } from "../../../../../../rust/ad-script/tool-registry";
import { productFactsKey } from "../../../../../../rust/ad-script/semantic-product.mjs";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { readSemanticRun, readSemanticVersion } from "./semantic-ledger";
import { savedSegmentTime } from "./project-facts";
import { piSelectSegment } from "./semantic-io";
import { nativeShotRequest } from "./semantic-revision-run";

type SavedRef = { projectId: string; taskId: string; sceneId: string; version: number; revision: string; segmentId: string };
type SearchResult = { selection: SegmentSelection; skillVersion: string; skillFingerprint: string; trace?: unknown; };
type Proof = SearchResult & { userRequest: string; segment: SemanticSegment; ref?: SavedRef; visual?: string; operationId: string; nativeTarget?: NativeEditTarget };
const selections = new WeakMap<object, Proof>();
export function verifiedAssetSelection(value: unknown) {
	return value && typeof value === "object" ? selections.get(value) : undefined;
}

type GapScope = { projectId: string; taskId: string; operationId: string; segmentId: string; targetId?: string; criteriaRevision: number; queryId?: string };
export async function isCurrentProjectNoMatch(value: unknown, scope: GapScope & { signal: AbortSignal }) {
	const proof = verifiedAssetSelection(value);
	if (!proof || !value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	if (proof.visual && !proof.userRequest.includes(proof.visual)) return false;
	if (v.complete !== true || v.outcome !== "missing" || !v.publishRevision) return false;
	for (const key of ["projectId", "taskId", "operationId", "segmentId", "targetId", "queryId", "criteriaRevision"] as const)
		if (v[key] !== scope[key]) return false;
	const { projectId, taskId, signal } = scope;
	const run = await readSemanticRun({ projectId, operationId: scope.operationId });
	const gap = run?.track?.gap;
	if (!gap || run.taskId !== taskId || scope.criteriaRevision !== gap.criteriaRevision || scope.segmentId !== gap.segmentId ||
		gap.targetId !== scope.targetId || gap.queryId !== scope.queryId || run.prepared?.copy.revision !== v.copyRevision) return false;
	const mediaTaskId = run.mediaTaskId ?? taskId;
	const index = await api.command<{ projectId: string; taskId: string; targetSkuId?: string; queryStatus: string; outcome: string;
		publishRevision?: string; unprocessedAssetIds?: string[]; productFacts?: Record<string, unknown> }>({
		projectId, name: "clip_search", input: { protocol: "v3.2", taskId: mediaTaskId, skuId: run.skuId, terms: [], tags: [] }, signal,
	});
	return index.projectId === projectId && index.taskId === mediaTaskId && index.targetSkuId === run.skuId &&
		index.queryStatus === "succeeded" && index.outcome !== "unavailable" && !index.unprocessedAssetIds?.length &&
		index.publishRevision === v.publishRevision && proof.selection.productFactsKey === await productFactsKey(index.productFacts);
}

type Input = { projectId: string; taskId?: string; message: string; name: string; args: Record<string, unknown>; signal: AbortSignal; editor?: EditorCore };
const missing = (reason: string): PiWorkbenchReply => ({ status: "unresolved", value: { reason } });

export async function readProjectAssets({ projectId, taskId, message, name, args, signal, editor }: Input): Promise<PiWorkbenchReply> {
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
				publishedRunId: a.publishedRunId, durationSec: a.durationSec, segments: segments.slice(offset, offset + limit),
				nextOffset: offset + limit < segments.length ? offset + limit : null } };
		}
		return { status: "completed", value: { projectId, scope: "library", total: items.length,
			assets: items.slice(offset, offset + limit).map(a => ({ assetId: a.assetId, filename: a.filename, skuId: a.boundSkuId,
				status: a.status, publishedRunId: a.publishedRunId })), nextOffset: offset + limit < items.length ? offset + limit : null } };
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
	const gap = run?.track?.gap;
	const segmentId = ref?.segmentId ?? args.segmentId;
	const targetId = typeof args.targetId === "string" ? args.targetId : gap?.targetId;
	if (gap && (gap.segmentId !== segmentId || (gap.targetId && targetId !== gap.targetId))) return missing("查证目标与待答位置不同。");
	const row = saved?.arrangement.segments.find(s => s.id === segmentId);
	const source = row ?? run?.prepared?.segments.find(s => s.id === segmentId);
	const copy = saved?.arrangement.copy ?? run?.prepared?.copy;
	if (!source || !copy || !source.targets.length || (gap && gap.criteriaRevision !== source.criteriaRevision)) return missing("缺少与当前修订一致的原稿、段落或条件。");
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
	const sourceCatalog = args.sources !== undefined || mayNameSourceFile(message)
		? (await api.command<{assets: Asset[]}>({projectId, name: "asset_list", signal})).assets : [];
	const sourceScope = projectSourceScope(sourceCatalog, copy.skuId, message, args.sources);
	if ("reason" in sourceScope) return missing(sourceScope.reason);
	const defaults = run ? run.projectSlots : await readProjectSlots(projectId);
	const prior = mergeProjectAssetScope(defaults?.skuId && defaults.skuId !== copy.skuId ? undefined : defaults?.assetScope, run?.taskAssetScope);
	const { allowedAssetIds, excludedAssetIds, blocked } = mergeProjectAssetScope(prior, sourceScope);
	if (blocked) return missing("本次指定素材与项目素材限制没有交集，请确认适用范围。");
	const { selection, ...info } = await piSelectSegment<SearchResult>({ projectId, signal, input: {
		taskId: run?.mediaTaskId ?? saved?.arrangement.mediaTaskId ?? boundTask, productionTaskId: boundTask,
		skuId: copy.skuId, copyRevision: copy.revision, manuscript: copy.text, segment, selectionMode: "adjust",
		allowedAssetIds, excludedAssetIds,
		window: shotSearch ? { ...shotSearch.window, requireFullCoverage: true } : row && args.coverage !== "candidate"
			? { startSec: row.timeline.startSec, endSec: row.timeline.endSec, ...(fullWindow && {requireFullCoverage:true}) } : undefined,
		usedSources: usedSemanticSources(used, source.id),
	} });
	if (selection.projectId !== projectId || selection.taskId !== boundTask || selection.skuId !== copy.skuId ||
		selection.copyRevision !== copy.revision || selection.segmentId !== source.id || selection.criteriaRevision !== segment.criteriaRevision ||
		!selection.publishRevision) return missing("N4 回执未能与本次查证范围匹配。");
	const coverage = selection.coverage;
	const complete = !selection.resume?.length && !selection.placementIssue && segment.targets.every(t =>
		coverage.some(c => c.targetId === t.id && (c.status === "covered" || c.status === "missing")));
	const allMissing = complete && !selection.pictures.length && coverage.every(c => c.status === "missing");
	const value = { projectId, taskId: boundTask, segmentId: source.id, operationId, targetId, criteriaRevision: source.criteriaRevision,
		ref, visual, ...(nativeTarget ? { elementId: nativeTarget.elementId, targetTimeline: nativeWindow(nativeTarget.before[0].element) }
			: row && saved && { targetTimeline: savedSegmentTime(saved, row.id) }),
		copyRevision: copy.revision, queryId: gap?.queryId, publishRevision: selection.publishRevision, protocol: selection.protocol, skillVersion: info.skillVersion,
		skillFingerprint: info.skillFingerprint, coverage, complete, placementScope: shot ? "shot" : fullWindow ? "segment" : "candidate",
		searches: selection.searches?.map(q => ({ queryId: q.queryId, targetId: q.targetId, terms: q.terms })),
		outcome: allMissing ? "missing" : complete ? "found" : "partial", pictures: selection.pictures.map(p => ({
			id: p.id, source: p.source, targetIds: p.targetIds, reason: p.reason, evidenceSeconds: p.evidence.map(e => e.frameAtSec),
		})) };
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
			return {status:"unresolved",value:{...value,complete:false,outcome:"partial",reason:error instanceof Error ? error.message : "查证到的素材尚未满足该段时长或入轨条件。"}};
		}
	}
	selections.set(value, { ...info, selection, segment, ref, visual, nativeTarget, operationId, userRequest: message });
	return { status: allMissing ? "no-match" : complete ? "completed" : "unresolved", value };
}
