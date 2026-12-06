import { mergeProjectAssetScope } from "../../../../../../rust/ad-script/project-slots";
import { markWorkerMessageApplied, workerMessagesForOperation } from "./worker-executions";
import { readProjectMemory, selectedProjectMemory } from "./project-memory-store";
import { productionMemoryWait, type ProductionMemoryConflict } from "./production-memory-conflict";
import type { ProductionVisualMemory } from "../../../../../../rust/ad-script/production-memory-conflict";
import { adoptTaskManuscript } from "./task-manuscript";
import { restoreSkippedCheckpoint, writeRestoredTrack } from "./skip-restoration";
import { supplementTarget } from "../../../../../../rust/ad-script/task-continuation";
import { bindAiOperation, bindModelLog } from "@/lib/ad-runtime/ai-settings-client";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import { piProductionTimeoutMs, type PiWorkbenchCommand, type PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { readWorkTrack, writeWorkTrack } from "@/lib/ad-timeline/production-track";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { resolveSemanticNarration, omitNarrationWindows } from "@/lib/ad-timeline/semantic-narration";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { productFactsKey } from "../../../../../../rust/ad-script/semantic-product.mjs";
import { gapImpact, sameGapImpact, skipGapLabel } from "../../../../../../rust/ad-script/gap-impact";
import { durationConflict, remainingOutputWindows } from "../../../../../../rust/ad-script/duration-constraint";
import { activeWorkChange, workPublicationId, eligibleProductionTools, nextTrackSegment, validateGapDecision, type ProductionStage, type ProductionTrack } from "../../../../../../rust/ad-script/production-track";
import { validateDistinctSemanticSources, usedSemanticSources, validateSegmentSelection, verifyRoughCutSegment, type SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { assembleSemanticTimeline, estimateSemanticSegmentSeconds, semanticCaptionPlacements, semanticTargetCueWindows, SemanticTimelineError, type SemanticCaptionPlan } from "../../../../../../rust/ad-script/semantic-timeline";
import { requestsExistingNarration, requestsSemanticCutInstruction } from "../../../../../../rust/ad-script/semantic-request";
import { api } from "../ad-library/client";
import { assertPiAttemptActive } from "./pi-recovery";
import { readProductionContext } from "./production-context";
import { readProductionSlotChange } from "./production-slot-change";
import { readWorkbenchTimeline } from "./timeline-read";
import { readManuscript } from "./manuscript-store";
import type { Asset } from "../ad-library/types";
import { fetchCatalog } from "./projection";
import { delivered, isSemanticCreationEnabled, semanticCall } from "./semantic-io";
import { storyboardRequestForRun, publishSemanticVersion, readSemanticPublication, readSemanticVersion, saveSemanticRun, type SemanticCard, type SemanticRun } from "./semantic-ledger";
import type { RunOptions } from "./semantic-run";

import { independentSegments } from "../../../../../../rust/ad-script/independent-segment";
import { searchWithIndependentReceipt, startIndependentSearch } from "./independent-search";

type Prepared = NonNullable<SemanticRun["prepared"]>;
type TrackReply = { text: string; semanticWaiting?: boolean; semanticCard?: SemanticCard; slotChangeRequested?: boolean;
	semanticGap?: NonNullable<ProductionTrack["gap"]>; semanticApproval?: boolean; semanticDurationChoice?: boolean;
	memoryConflict?: ProductionMemoryConflict };

export async function executeWorkTrack({ run, editor, signal: parentSignal, status, attempt, gapDecision, continuation, undoSkip, adoptDraft, resuming: resumedAttempt }: RunOptions): Promise<TrackReply> {
	if (!attempt || !run.productionId) throw new Error("制作缺少可核实的任务和执行身份。");
	const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(piProductionTimeoutMs)]);
	const logScope = { projectId: run.projectId, runId: run.operationId, taskId: run.taskId };
	bindModelLog(signal, logScope);
	if (adoptDraft) {
		const cp = continuation?.checkpoint;
		if (cp && (cp.operationId !== run.operationId || cp.copyRevision !== run.copyRevision) && run.track?.latestChangeId !== adoptDraft.userMessageId)
			throw new Error("制作任务已采用其他修订，请核对要替换的稿件版本。");
		await adoptTaskManuscript(run, adoptDraft, editor, attempt, signal);
	}
	if (undoSkip) await restoreSkippedCheckpoint(run, undoSkip, editor, attempt);
	const { projectId, sceneId, taskId, operationId, skuId, productId, productionId } = run;
	const mediaTaskId = run.mediaTaskId ?? taskId;
	const finalOperationId = workPublicationId(run);
	const binding = { editor, projectId, sceneId };
	const verify = () => assertPiAttemptActive({ attempt, signal, currentProjectId: () => editor.project.getActiveOrNull()?.metadata.id });
	const persist = (snapshot = run) => saveSemanticRun(snapshot, attempt);
	// Refresh can claim the original operation again before its first track checkpoint.
	const resuming = Boolean(resumedAttempt || run.track);
	const track = run.track ??= { writes: [], skips: [] };
	let rechecking: ProductionTrack["gap"];
	const correction = activeWorkChange(track);
	const workRevision = () => (correction?.forkPending ? correction.baseline?.revision : track.writes.at(-1)?.revision) ?? "empty";
	const context = { projectId, conversationId: run.chatId, productionId, taskId, runId: operationId,
		sequence: attempt.sequence, ownerId: attempt.ownerId };
	const current = () => nextTrackSegment(run.prepared?.segments ?? [], track);
	const selection = () => run.selections?.find((s) => s.segmentId === current()?.id);
	const exactWindows = () => {
		if (run.durationConstraint?.kind !== "exact" || requestsExistingNarration(run.instruction)) return;
		const done = new Set([...track.writes, ...track.skips].map(row => row.segmentId));
		const remaining = (run.prepared?.segments ?? []).filter(row => !done.has(row.id));
		return remainingOutputWindows(remaining.map(row => ({ id: row.id, weight: estimateSemanticSegmentSeconds(row) })),
			track.arrangement?.segments.at(-1)?.timeline.endSec ?? 0, run.durationConstraint.seconds);
	};
	const admissionFor = (segment: Prepared["segments"][number], picked: SegmentSelection) => {
		const window = exactWindows()?.get(segment.id);
		const seconds = window && window.endSec - window.startSec;
		const checked = verifyRoughCutSegment(segment, picked, run.narrationFingerprint ? null : seconds);
		if (checked.kind === "ready" && seconds !== undefined && (picked.outputWindowSec === undefined ||
			Math.abs(picked.outputWindowSec - seconds) > 1e-5))
			return { kind: "repair-duration" as const, targetIds: segment.targets.map(t => t.id), detail: "请按当前剩余交付时长重新核对本段画面。" };
		return checked;
	};
	const stage = (): ProductionStage => {
		if (track.verifiedVersion) return "verify";
		if (track.decision) return "decision";
		if (!run.manuscript) return "adopt";
		if (!run.prepared) return "analyze";
		if (!current()) return "save";
		if (track.pending) return "write";
		const picked = selection();
		if (picked && admissionFor(current()!, picked).kind === "ready") {
			try { validateDistinctSemanticSources([...(track.arrangement?.segments.map(s => s.selection) ?? []), picked]); }
			catch { return "search"; }
			return "write";
		}
		return "search";
	};
	const independent = () => independentSegments(run.prepared?.segments ?? [], current()?.id ?? "",
		new Set([...track.writes, ...track.skips].map(s => s.segmentId)));
	const memoryConflicts = () => [...(run.memoryConflictHistory ?? []), ...(run.memoryConflict ? [run.memoryConflict] : [])];
	const projectMemory = await selectedProjectMemory(projectId, run.memoryRefs);
	const memoryDecision = (conflict?: ProductionMemoryConflict) => {
		if (!conflict?.answer) return;
		const { requirement, ...answer } = conflict.answer;
		return { ...answer, text: answer.text.slice(0, 1000), requestQuote: conflict.requestQuote,
			requirement: { id: requirement.id, revision: requirement.revision, status: requirement.status,
				content: requirement.content.slice(0, 1000), scope: requirement.scope.slice(0, 500),
				source: { chatId: requirement.source.chatId, messageId: requirement.source.messageId } } };
	};
	const confirmedDecisions = memoryConflicts().flatMap(conflict => {
		const decision = memoryDecision(conflict);
		return decision ? [{ questionId: decision.questionId, decision: decision.decision, requestQuote: decision.requestQuote,
			answerText: decision.text, requirement: decision.requirement }] : [];
	});
	const visualMemory: ProductionVisualMemory | undefined = projectMemory.length || confirmedDecisions.length
		? { taskId, effectiveRequirements: projectMemory, confirmedDecisions } : undefined;
	const facts = () => ({ taskId, projectId, sceneId, projectSlots: run.projectSlots, taskAssetScope: run.taskAssetScope, manuscriptRef: run.manuscriptRef ?? operationId,
		copyRevision: run.copyRevision, skuId, stage: stage(), current: current(), wait: rechecking && track.gap === rechecking ? undefined : run.workbenchWait,
		independentSegmentIds: independent().map(s => s.id),
		selection: selection() && { coverage: selection()!.coverage, sources: selection()!.pictures.map((p) => p.source),
			queries: selection()!.searches?.map(({ queryId, targetId }) => ({ queryId, targetId })) },
		workRevision: workRevision(), written: track.writes, skipped: track.skips,
		adoptedManuscript: run.manuscriptSource, pendingOperation: track.pending?.operationId, confirmedDecision: track.decision, version: track.verifiedVersion,
		memoryDecision: memoryDecision(run.memoryConflict),
		priorMemoryDecisions: run.memoryConflictHistory?.map(({ questionId, memory, answer }) => ({ questionId, memory, decision: answer?.decision })) });
	let outcome: TrackReply | undefined;
	const shouldApplySlots = async () => !track.pending && !track.finalizing && !track.decision && await readProductionSlotChange(run);
	const slotCheckpoint = { text: "原任务已到达可同步项目槽位的检查点。", semanticWaiting: true, slotChangeRequested: true };
	const wait = async (reason: NonNullable<SemanticRun["workbenchWait"]>["reason"], detail: string) => {
		rechecking = undefined;
		const segment = current();
		run.workbenchWait = { reason, detail, segments: segment ? [segment.id] : [] };
		await persist();
		outcome = { text: detail, semanticWaiting: true, semanticGap: track.gap,
			semanticApproval: reason === "authorization", semanticDurationChoice: reason === "duration" };
		return detail;
	};
	if (continuation && !adoptDraft && !undoSkip && !run.conversationTurns?.some(turn => turn.messageId === continuation.messageId)) {
		const cp = continuation.checkpoint;
		if (cp.taskId !== taskId || cp.projectId !== projectId || cp.operationId !== operationId || cp.copyRevision !== run.copyRevision ||
			cp.segmentId !== current()?.id || cp.criteriaRevision !== current()?.criteriaRevision)
			throw new Error("原任务的待办或修订已变化，请按最新进度继续。");
		if (continuation.action === "add_search_clue") {
			if (track.pending || track.finalizing || track.decision || !run.prepared || !current())
				throw new Error("请先核对原写入结果或已受理决定。");
			const revised = supplementTarget(current()!, continuation);
			run.prepared.segments = run.prepared.segments.map(s => s.id === revised.id ? revised : s);
			run.selections = run.selections?.filter(s => s.segmentId !== revised.id);
			track.repair = undefined;
			track.gap = undefined;
			run.workbenchWait = undefined;
		}
		run.conversationTurns = [...(run.conversationTurns ?? []), continuation];
		await persist();
	}
	const previous = selection();
	const pendingSegment = current();
	if (track.gap && pendingSegment && previous && admissionFor(pendingSegment, previous).kind !== "waiting-user") {
		// Older sessions could display a footage question for an already covered target.
		track.gap = undefined;
		track.decision = undefined;
		run.workbenchWait = undefined;
		await persist();
	} else if (gapDecision) {
		validateGapDecision(track, gapDecision);
		track.decision = gapDecision;
		await persist();
	} else if (track.gap && !track.decision) {
		// The last verified checkpoint survives a failed or interrupted attempt to find new material.
		rechecking = track.gap;
	}
	const narration = () => {
		if (!requestsExistingNarration(run.instruction) || !run.prepared) return;
		const original = resolveSemanticNarration({ editor, ...run.prepared, source: run.narrationSource });
		if (original.status !== "aligned") return original;
		if ((track.writes.length || track.skips.some(s => s.impact?.narration)) && run.narrationFingerprint && original.fingerprint !== run.narrationFingerprint)
			return { status: "waiting" as const, source: original.source, reason: "已写入或已确认省略的段落所用配音或字幕已变化，请恢复原对齐版本后继续。" };
		const result = omitNarrationWindows(original, track.skips.flatMap(s => s.impact?.narration ?
			[{segmentId:s.segmentId, window:s.impact.narration}] : []));
		return { ...result, originalAlignment: original.audioAlignment };
	};
	const authorized = () => requestsSemanticCutInstruction(run.instruction, run.sourceUserMessageId ? run.originalMessage : undefined) ||
		(run.generationApproval?.sceneId === sceneId && run.generationApproval.copyRevision === run.copyRevision);
	const checkWrite = async () => {
		await verify();
		if (!authorized() || !(await isSemanticCreationEnabled(signal))) throw new Error("本次写入缺少有效的制作授权。");
		const aligned = narration();
		if (run.narrationFingerprint && (aligned?.status !== "aligned" || aligned.fingerprint !== run.narrationFingerprint))
			throw new Error("配音或对齐修订已变化，请重新核对。");
	};
	const common = () => ({ projectId, productId, skuId, copyRevision: run.copyRevision, criteriaRevision: run.copyRevision });
	async function editGap() {
		const decision = track.decision!;
		validateGapDecision(track, decision);
		const segment = current()!;
		const prepared = run.prepared!;
		if (segment.id !== decision.segmentId || segment.criteriaRevision !== decision.criteriaRevision)
			throw new Error("待处理段与这次用户补答的修订不同。");
		const verifyGapIndex = async () => {
			const selected = selection();
			const query = selected?.searches?.findLast((item) => item.targetId === decision.targetId);
			const index = await api.command<{ projectId: string; taskId: string; targetSkuId?: string; queryStatus: string;
				outcome: string; publishRevision?: string; productFacts?: Record<string, unknown>; unprocessedAssetIds?: string[] }>({
				projectId, name: "clip_search", input: { protocol: "v3.2", taskId: mediaTaskId, skuId, terms: [], tags: [] }, signal,
			});
			await verify();
			if (index.projectId !== projectId || index.taskId !== mediaTaskId || index.targetSkuId !== skuId ||
				index.queryStatus !== "succeeded" || index.outcome === "unavailable" || !index.publishRevision)
				throw new Error("未能核对当前商品和素材发布，请恢复本任务后重试。");
			if (query && decision.queryId === query.queryId && query.publishRevision === index.publishRevision &&
				selected?.projectId === projectId && selected.taskId === taskId && selected.skuId === skuId &&
				selected.copyRevision === prepared.copy.revision && selected.criteriaRevision === segment.criteriaRevision &&
				selected.publishRevision === index.publishRevision && !index.unprocessedAssetIds?.length &&
				selected.productFactsKey === await productFactsKey(index.productFacts)) return true;

			track.decision = undefined;
			track.gap = undefined;
			run.workbenchWait = undefined;
			run.selections = run.selections?.filter((item) => item.segmentId !== segment.id);
			await persist();
			status("上次缺片判断已过期，正在按当前商品资料和素材发布重新查片。");
			return false;
		};
		const recheck = { action: "recheck", segmentId: segment.id, targetId: decision.targetId,
			reason: "上次查询的范围、商品资料或素材发布已变化，请重新查证本段目标。", written: track.writes.length };
		if (!(await verifyGapIndex())) return recheck;
		if (decision.type === "skip") {
			const now = narration();
			const window = now?.status === "aligned" ? now.originalAlignment.find(row => row.segmentId === segment.id)?.timeline : undefined;
			const effect = gapImpact(run.instruction, run.durationConstraint, window);
			if (now?.status === "waiting" || (now && now.fingerprint !== run.narrationFingerprint) ||
				!sameGapImpact(effect, decision.acceptedImpact)) {
				track.decision = undefined;
				track.gap = undefined;
				run.selections = run.selections?.filter(item => item.segmentId !== segment.id);
				return wait("narration", now?.status === "waiting" ? now.reason :
					"本段配音、字幕或时长的约束已变化。请继续查片，并确认最新的跳过范围。");
			}
			if (effect?.duration) run.durationConstraint = undefined;
			track.skips.push({ ...track.gap!, userMessageId: decision.userMessageId, reason: track.gap!.reason });
		} else {
			const revision = 1 + Math.max(run.copyRevision, ...prepared.segments.map((s) => s.criteriaRevision));
			const revised = await semanticCall<Prepared & { affectedSegmentIds: string[] }>({ signal, input: {
				...common(), action: "revise_pending_segment", baseline: { copy: prepared.copy, segments: prepared.segments },
				copyRevision: revision, criteriaRevision: revision, replacement: decision.text, range: segment.range,
			} });
			if (track.writes.some((w) => revised.affectedSegmentIds.includes(w.segmentId)))
				throw new Error("改稿影响了已写入的画面，请先核对具体影响。");
			if (!(await verifyGapIndex())) return recheck;
			track.revisions ??= [];
			track.revisions.push({ segmentId: segment.id, before: segment.text, after: decision.text!, userMessageId: decision.userMessageId });
			run.copyRevision = revision;
			run.manuscript = { copy: revised.copy, skills: run.manuscript!.skills };
			run.prepared = revised;
			run.selections = run.selections?.filter((s) => !revised.affectedSegmentIds.includes(s.segmentId));
		}
		track.gap = undefined;
		track.decision = undefined;
		run.workbenchWait = undefined;
		await persist();
		return { userMessageId: decision.userMessageId, action: decision.type, segmentId: segment.id };
	}
	async function search(ifGapSearchSegmentId?: unknown, signal = parentSignal) {
		const later = independent().find(s => s.id === ifGapSearchSegmentId);
		if (ifGapSearchSegmentId !== undefined && !later)
			throw new Error("所选后段依赖未完成的前段或不属于当前任务，请读取 context_get 中的可独立查片段。");
		const prepared = run.prepared!;
		const segment = current()!;
		const index = prepared.segments.indexOf(segment);
		const aligned = narration();
		if (aligned?.status === "waiting") return wait("narration", aligned.reason);
		if (aligned) {
			run.narrationSource = aligned.source;
			run.narrationFingerprint = aligned.fingerprint;
		}
		const matched = await api.command<{ status: string; targetSkuId?: string; taskId: string }>({
			projectId, name: "lookup_product", input: { taskId: mediaTaskId, productId, skuId }, signal,
		});
		if (matched.taskId !== mediaTaskId || matched.targetSkuId !== skuId || matched.status !== "resolved")
			throw new Error("商品规格与本次查片任务不一致。");
		const windows = exactWindows();
		if (windows && !windows.has(segment.id))
			return wait("duration", "已写入区间与剩余段落无法同时满足指定总时长，请核对当前工作轨及交付要求。");
		const { blocked, allowedAssetIds, excludedAssetIds } = mergeProjectAssetScope(run.projectSlots?.skuId && run.projectSlots.skuId !== skuId ? undefined : run.projectSlots?.assetScope, run.taskAssetScope);
		if (blocked) return wait("index-or-frames", "项目指定的素材范围没有可用原片，请核对素材限制。");
		const searchRequest = (row: Prepared["segments"][number], searchSignal: AbortSignal) => {
			const exact = windows?.get(row.id);
			const estimate = exact ? exact.endSec - exact.startSec : estimateSemanticSegmentSeconds(row);
			const earlier = new Set(prepared.segments.slice(0, prepared.segments.indexOf(row)).map(s => s.id));
			const startSec = track.arrangement?.segments.findLast(s => earlier.has(s.id))?.timeline.endSec ?? 0;
			const audio = aligned?.audioAlignment.find(s => s.segmentId === row.id);
			if (aligned && !audio) throw new Error("请核对该段的实际配音时间窗。");
			return { projectId, signal: searchSignal, expectedSkillFingerprint: run.n4SkillFingerprint,
				input: { taskId: mediaTaskId, productionTaskId: taskId, skuId, allowedAssetIds, excludedAssetIds, selectionMode: "generate", copyRevision: prepared.copy.revision,
					visualMemory,
					manuscript: prepared.copy.text, segment: { ...row, estimatedSeconds: estimate },
					contextSegments: prepared.segments.filter(s => row.contextSegmentIds?.includes(s.id)),
					repair: track.repair?.segmentId === row.id ? track.repair : undefined,
					window: audio ? { ...audio.timeline, basis: "audio-aligned" } : exact ? { ...exact, basis: "estimated", requireFullCoverage: true } : { startSec, endSec: startSec + estimate, basis: "estimated" },
					usedSources: usedSemanticSources(track.arrangement?.segments.map(s => s.selection) ?? []) } };
		};
		status(`正在核对第 ${index + 1}/${prepared.segments.length} 段画面…`);
		const reply = await searchWithIndependentReceipt(searchRequest(segment, signal));
		signal.throwIfAborted();
		await verify();
		signal.throwIfAborted();
		validateSegmentSelection(reply.selection, { projectId, taskId, copy: prepared.copy }, segment);
		if (!reply.skillFingerprint || (run.n4SkillVersion && run.n4SkillVersion !== reply.skillVersion))
			throw new Error("查片规则身份不匹配。");
		run.n4SkillVersion = reply.skillVersion;
		run.n4SkillFingerprint = reply.skillFingerprint;
		run.selectionTraces = { ...run.selectionTraces, [segment.id]: { trace: reply.trace, pi: reply.pi, mediaModel: reply.mediaModel, skillVersion: reply.skillVersion } };
		run.selections = [...(run.selections ?? []).filter((s) => s.segmentId !== segment.id), reply.selection];
		const admission = admissionFor(segment, reply.selection);
		if (reply.invalidated || admission.kind === "paused")
			return wait("index-or-frames", `已写入 ${track.writes.length} 段。第 ${index + 1} 段「${segment.text.trim()}」查证暂停：${admission.detail || "发布身份已变化"}。可从本目标继续。`);
		if (rechecking && track.gap === rechecking) {
			rechecking = undefined;
			track.gap = undefined;
			run.workbenchWait = undefined;
		}
		if (admission.kind === "repair-duration") {
			status(admission.detail);
			await persist();
			return { action: "recheck", segmentId: segment.id, reason: admission.detail };
		}
		if (admission.kind === "waiting-user") {
			const impact = gapImpact(run.instruction, run.durationConstraint, aligned?.originalAlignment[index].timeline);
			const canSkip = !impact;
			track.gap = { segmentId: segment.id, targetId: admission.targetIds[0], criteriaRevision: segment.criteriaRevision,
				queryId: reply.selection.searches?.findLast((item) => item.targetId === admission.targetIds[0])?.queryId, reason: admission.detail, canSkip, impact };
			let searchNotice = "";
			if (later) {
				const number = prepared.segments.indexOf(later) + 1;
				try {
					const searchSignal = AbortSignal.any([parentSignal, AbortSignal.timeout(piProductionTimeoutMs)]);
					bindAiOperation({ signal: searchSignal, operationId });
					bindModelLog(searchSignal, logScope);
					await startIndependentSearch(searchRequest(later, searchSignal), segment, number, prepared.copy);
				} catch {
					parentSignal.throwIfAborted();
					searchNotice = `第 ${number} 段的预查未启动，处理到该段时会重新查片。`;
				}
			}
			const target = segment.targets.find((t) => t.id === track.gap!.targetId);
			const skipOption = impact ? `如需跳过，请在回复里说明你接受哪些影响。${skipGapLabel(impact)}。`
				: "也可以跳过本段，省略画面和字幕，后续段前移。";
			return wait("footage", [
				`已写入 ${track.writes.length} 段。第 ${index + 1} 段「${segment.text.trim()}」的目标「${target?.description ?? segment.meaning}」仍待处理。${admission.detail}`,
				"补充素材后可以直接在聊天里告诉我，也可以说明要调整的画面要求，或发来本段完整的替换文案。",
				skipOption,
				searchNotice,
			].filter(Boolean).join("\n"));
		}
		run.workbenchWait = undefined;
		await persist();
		return { segmentId: segment.id, coverage: reply.selection.coverage, pictures: reply.selection.pictures.map((p) => ({ id: p.id, source: p.source })) };
	}
	async function writeSegment() {
		if (!authorized()) return wait("authorization", "请确认将已核准画面逐段写入本项目的工作轨。");
		const segment = current()!;
		const prepared = run.prepared!;
		const aligned = narration();
		if (aligned?.status === "waiting") return wait("narration", aligned.reason);
		const priorRows = track.arrangement?.segments ?? [];
		if (!track.pending) {
			const picked = selection()!;
			const admission = admissionFor(segment, picked);
			if (admission.kind !== "ready") throw new Error(admission.detail);
			const rows = prepared.segments.filter(row => row.id === segment.id || priorRows.some(s => s.id === row.id));
			const priorById = new Map(priorRows.map(s => [s.id, s]));
			const input = { projectId, taskId, copy: prepared.copy, revision: prepared.copy.revision, segments: rows, sourceSegments: prepared.segments,
				selections: rows.map(row => row.id === segment.id ? picked : { ...priorById.get(row.id)!.selection, copyRevision: prepared.copy.revision }),
				...(aligned && { hasNarration: true, audioAlignment: aligned.audioAlignment.filter((a) => rows.some((r) => r.id === a.segmentId)) }) };
			const { captions, skill } = await semanticCall<{ captions: SemanticCaptionPlan[]; skill: { version: string } }>({ signal, input: {
				...input, action: "captions", captionSegmentIds: [segment.id], skillFingerprint: run.n4SkillFingerprint } });
			if (skill.version !== run.n4SkillVersion) throw new Error("查片与字幕使用的规则修订不一致。");
			try {
				const arrangement = assembleSemanticTimeline({ ...input, captions: rows.map(row => row.id === segment.id ? captions[0] :
					{ segmentId: row.id, ranges: priorById.get(row.id)!.subtitles.map(c => c.range) }) });
				if (run.mediaTaskId) arrangement.mediaTaskId = run.mediaTaskId;
				track.pending = { segmentId: segment.id, arrangement, operationId: finalOperationId + "/segment/" + segment.id + "/" + segment.criteriaRevision };
			} catch (error) {
				if (!(error instanceof SemanticTimelineError) || !["CUE_MISMATCH", "FOOTAGE_GAP", "WINDOW_CONFLICT"].includes(error.code)) throw error;
				run.selections = run.selections?.filter((s) => s.segmentId !== segment.id);
				const audio = aligned?.audioAlignment.find(row => row.segmentId === segment.id);
				const origin = audio?.timeline.startSec ?? 0;
				const placements = semanticCaptionPlacements(segment, prepared.copy.text, captions[0].ranges,
					origin, picked.outputWindowSec, audio?.subtitles);
				const cues = semanticTargetCueWindows(segment, placements).map(({targetId, startSec, endSec}) =>
					({targetId, startSec: startSec - origin, endSec: endSec - origin}));
				track.repair = { segmentId: segment.id, reason: error.message, cues };
				await persist();
				return { repair: track.repair };
			}
			await persist();
		}
		status("正在写入画面和字幕并核对保存结果…");
		const pending = track.pending;
		let written: Awaited<ReturnType<typeof writeWorkTrack>>;
		try {
			written = correction?.forkPending ? await writeRestoredTrack(run, editor, pending.arrangement, pending.operationId, checkWrite, signal, aligned?.audioTracks) :
				await writeWorkTrack({ binding, arrangement: pending.arrangement, operationId: pending.operationId,
				previous: track.writes.at(-1), verify: checkWrite, signal, audioTracks: aligned?.audioTracks });
		} catch (error) {
			// The locked writer already checked the original operation and baseline before rejecting this pending cut.
			if (!(error instanceof SemanticTimelineError) || error.code !== "DUPLICATE_PLAYBACK") throw error;
			track.pending = undefined;
			await persist();
			return { action: "recheck", segmentId: segment.id, reason: error.message };
		}
		const { receipt } = written;
		if (correction) correction.forkPending = false;
		track.writes.push({ operationId: pending.operationId, segmentId: segment.id, revision: receipt.revision });
		track.arrangement = pending.arrangement;
		track.pending = undefined;
		track.repair = undefined;
		await persist();
		return { ...track.writes.at(-1), elements: receipt.segmentElements.find(row => row.segmentId === pending.segmentId) };
	}
	async function save() {
		if (!track.arrangement || !track.writes.length) {
			outcome = { text: "各段均已跳过，本次没有可交付的初剪。已保留原稿和逐段选择。" };
			return outcome;
		}
		// A final, revised segment may subsequently be skipped. Publish the current
		// manuscript even when the last native segment write preceded that revision.
		const prepared = run.prepared!;
		const arrangement = track.arrangement.copy.revision === prepared.copy.revision ? track.arrangement : {
			...track.arrangement,
			copy: prepared.copy,
			revision: prepared.copy.revision,
			sourceSegments: prepared.segments,
			segments: track.arrangement.segments.map((row) => ({
				...row, selection: { ...row.selection, copyRevision: prepared.copy.revision },
			})),
		};
		const aligned = narration();
		if (aligned?.status === "waiting") return wait("narration", aligned.reason);
		const conflict = durationConflict([{ duration: Math.max(arrangement.segments.at(-1)!.timeline.endSec, aligned?.endSec ?? 0) }], run.durationConstraint);
		if (conflict) return wait("duration", conflict + " 可确认取消本次硬性时长后继续。");
		// Validate publication identities again before releasing a saved version.
		for (const { selection } of arrangement.segments) {
			for (const { source } of selection.pictures) {
				await api.command({ projectId, name: "inspect_semantic_picture", input: { taskId: mediaTaskId, skuId, source }, signal });
			}
		}
		run.arrangement = arrangement;
		track.finalizing = true;
		await persist();
		const { scene, receipt } = correction?.forkPending ? await writeRestoredTrack(run, editor, arrangement, finalOperationId, checkWrite, signal, aligned?.audioTracks) :
			await writeWorkTrack({ binding, arrangement, operationId: finalOperationId, previous: track.writes.at(-1),
			verify: checkWrite, signal, final: true, audioTracks: aligned?.audioTracks });
		const card = await publishSemanticVersion({ sourceOperationId: run.operationId, run: { ...run, operationId: finalOperationId, arrangement }, sourceVersionNumber: correction?.baselineVersion || undefined, attempt, revision: receipt.revision,
			snapshot: { scene, settings: receipt.generation.settings }, segmentElements: receipt.segmentElements });
		if (correction) correction.forkPending = false;
		track.finalizing = false;
		run.workbenchWait = undefined;
		track.verifiedVersion = card.number;
		await persist();
		return card;
	}
	async function action(command: PiWorkbenchCommand, signal: AbortSignal): Promise<unknown> {
		const args = command.args;
		const segment = current();
		const expected = { taskId, sceneId, productId, segmentId: segment?.id, criteriaRevision: segment?.criteriaRevision,
			expectedRevision: workRevision(), manuscriptRef: run.manuscriptRef ?? operationId };
		for (const [field, value] of Object.entries(expected)) {
			if (args[field] !== undefined && args[field] !== value && !(field === "segmentId" && command.name === "context_get"))
				throw new Error(field === "expectedRevision" ? "工作轨版本不匹配，请读取 timeline_get 的 live 结果并使用其中的 revision。"
					: "调用的 " + field + " 与当前业务对象或修订不符。");
		}
		if (args.pictureIds && JSON.stringify(args.pictureIds) !== JSON.stringify(selection()?.pictures.map((p) => p.id)))
			throw new Error("请求采用区间与已核准的画面不一致。");
		if (command.name === "task_segment_update" && ((args.action !== undefined &&
			args.action !== (track.decision?.type === "skip" ? "skip" : "replace_copy")) ||
			(args.text !== undefined && args.text !== track.decision?.text)))
			throw new Error("段处理请求与用户的原始补答不一致。");
		switch (command.name) {
			case "context_get": {
				if (typeof args.questionId === "string") {
					const decision = memoryDecision(memoryConflicts().find(conflict => conflict.questionId === args.questionId));
					if (!decision) throw new Error("当前任务中找不到该问题的确认记录。");
					return decision;
				}
				if (args.segmentId) {
					const row = run.prepared?.segments.find((s) => s.id === args.segmentId);
					if (!row) throw new Error("当前任务中找不到所请求的段。");
					return { row, selection: run.selections?.find((s) => s.segmentId === row.id), write: track.writes.find((w) => w.segmentId === row.id) };
				}
				return { ...facts(), context: await readProductionContext({ ...context, skuId, signal }) };
			}
			case "project_memory_list": return readProjectMemory(projectId, { id: typeof args.memoryId === "string" ? args.memoryId : undefined,
				offset: Number(args.offset ?? 0) });
			case "task_report_memory_conflict": {
				const { memoryId, revision, requestQuote, reason } = args;
				if (typeof memoryId !== "string" || !Number.isInteger(revision) || typeof requestQuote !== "string" ||
					!requestQuote.trim() || typeof reason !== "string" || !reason.trim())
					throw new Error("请提供项目记忆的实际引用、本任务用户原话及具体冲突。");
				const { memory: requirement } = await readProjectMemory(projectId, { id: memoryId });
				if (!requirement || requirement.projectId !== projectId || requirement.revision !== revision || requirement.status !== "effective")
					throw new Error("项目记忆不存在、失效或修订已变化，请读回当前要求。");
				const supplements = await workerMessagesForOperation(context);
				const supplement = supplements.findLast(message => message.state !== "recorded" && message.text.includes(requestQuote));
				const source = supplement ? { chatId: supplement.chatId, messageId: supplement.messageId } :
					run.sourceUserMessageId && run.instruction.includes(requestQuote) && (run.originalMessage ?? run.instruction).includes(requestQuote)
						? { chatId: run.chatId, messageId: run.sourceUserMessageId } : undefined;
				if (!source) throw new Error("冲突必须引用本制作原话或已投递到该任务的用户补充。");
				const resolved = memoryConflicts().findLast(conflict => conflict.answer?.memoryRef.id === memoryId &&
					conflict.answer.memoryRef.revision === requirement.revision && conflict.requestQuote === requestQuote &&
					conflict.source.chatId === source.chatId && conflict.source.messageId === source.messageId);
				if (resolved) return { status: "answered", decision: memoryDecision(resolved) };
				const completedWork = `已写入 ${track.writes.length} 段，已按决定跳过 ${track.skips.length} 段。`;
				const prompt = `${completedWork} 本次要求「${requestQuote}」与项目长期要求「${requirement.content}」可能冲突。` +
					`请确认仅本次例外、按现行要求继续，还是调整项目长期要求。`;
				const memoryConflict: ProductionMemoryConflict = { projectId, taskId, productionId, operationId,
					questionId: crypto.randomUUID(), memory: { id: memoryId, revision: requirement.revision }, requirement,
					requestQuote, source, prompt, reason: reason.trim(), completedWork, reportedAt: Date.now(),
					sequence: context.sequence, ownerId: context.ownerId };
				const memoryConflictHistory = run.memoryConflict ? [...(run.memoryConflictHistory ?? []), run.memoryConflict] : undefined;
				const workbenchWait = { reason: "memory-conflict" as const, detail: prompt, segments: segment ? [segment.id] : [] };
				await persist({ ...run, memoryConflict, memoryConflictHistory, workbenchWait });
				Object.assign(run, { memoryConflict, memoryConflictHistory, workbenchWait });
				rechecking = undefined;
				outcome = productionMemoryWait(memoryConflict);
				return { status: "waiting-for-user", reason: prompt, memoryConflict };
			}
			case "product_list": return (await fetchCatalog({ projectId, signal })).products.filter((p) => !p.status || p.status === "active");
			case "asset_list":
			case "asset_get": {
				const { assets } = await api.command<{ assets: Asset[] }>({ projectId, name: "asset_list", signal });
				const scoped = assets.filter((a) => a.boundSkuId === skuId);
				if (command.name === "asset_list") return scoped.map(({ assetId, filename, status, publishedRunId }) => ({ assetId, filename, status, publishedRunId }));
				if (!scoped.some((a) => a.assetId === args.assetId)) return { status: "no-match" };
				return api.command({ projectId, name: "asset_get", input: { assetId: args.assetId }, signal });
			}
			case "product_lookup": return (await fetchCatalog({ projectId, signal })).products.find((p) => p.id === productId) ?? null;
			case "manuscript_get": return { manuscriptRef: run.manuscriptRef ?? operationId,
				manuscript: run.manuscript ?? run.request,
				record: run.manuscriptRef ? await readManuscript(run, `operation/${run.manuscriptRef}`) : undefined };
			case "timeline_get": {
				const scene = await readWorkTrack(binding);
				const card = await readSemanticPublication({ ...run, operationId: finalOperationId });
				const verifying = card && track.verifiedVersion === card.number;
				if (args.selector && args.selector !== "live" && (!verifying || args.selector === "available" ||
					(args.selector === "version" && args.version !== card.number))) {
					const record = await readWorkbenchTimeline({ projectId, editor, signal, allowedTaskId: taskId,
						cards: card ? [card] : [], input: { projectId, taskId, ...args } });
					if (record.result === "error") throw new Error(String(record.value));
					return record;
				}
				if (!scene) return correction?.forkPending ? { status: "restoring", sceneId, taskId, revision: workRevision(), baseline: correction.baseline } : { status: "empty", sceneId, taskId, revision: "empty" };
				if (verifying && args.selector !== "live") {
					const version = await readSemanticVersion({ projectId, taskId, number: card.number });
					if (!version) throw new Error("已保存版本暂未读回。");
					readSemanticTimeline({ scene, arrangement: version.arrangement, operationId: finalOperationId, assets: editor.media.getAssets() });
					outcome = await delivered({ projectId, card });
					return { card, revision: version.revision, elements: version.segmentElements, skips: track.skips };
				}
				const marker = scene.tracks.main.adSemanticGeneration;
				return { sceneId, revision: timelineRevision(scene.tracks), operationId: marker?.operationId,
					elements: track.arrangement && marker?.operationId === track.writes.at(-1)?.operationId
						? readSemanticTimeline({ scene, operationId: marker!.operationId, arrangement: track.arrangement }).segmentElements : [] };
			}
			case "manuscript_adopt": {
				if (run.request.mode !== "adopt") throw new Error("需要用户确认采用的稿件。");
				run.manuscript = await semanticCall({ input: { ...common(), action: "manuscript", request: run.request }, signal });
				if (run.manuscript!.copy.text !== run.request.copy.text) { run.manuscript = undefined; throw new Error("采用稿与用户提供的原文不一致。"); }
				await persist(); return { revision: run.copyRevision, manuscriptRef: run.manuscriptRef ?? operationId };
			}
			case "analyze_manuscript": {
				const value = await semanticCall<Prepared>({ input: { ...common(), taskId: run.taskId, action: "analyze", copy: run.manuscript!.copy,
					productionRequest: storyboardRequestForRun(run), visualMemory }, signal });
				run.prepared = { ...value, skills: [...run.manuscript!.skills, ...value.skills] };
				await persist(); return { skills: value.skills, segments: value.segments.map(({ id, text, targets }) => ({ id, text, targets })) };
			}
			case "task_search_clue": {
				const messages = await workerMessagesForOperation(context);
				const supplement = messages.find(item => item.id === args.messageRef);
				const terms = args.terms;
				if (!supplement || !segment || !run.prepared || track.pending || track.finalizing || track.decision ||
					!Array.isArray(terms) || !terms.length || terms.length > 8 ||
					terms.some(term => typeof term !== "string" || !term.trim() || term.length > 100 || !supplement.text.includes(term)))
					throw new Error("需要实际补充消息、原文线索和未写入的当前目标。");
				const turn: NonNullable<RunOptions["continuation"]> = {
					messageId: supplement.messageId, rawText: supplement.text, intent: "script_generate", action: "add_search_clue", terms,
					checkpoint: { projectId, projectName: "", taskId, productionId, operationId, messageId: supplement.messageId,
						stage: "search", reason: supplement.scope, copyRevision: run.copyRevision, written: track.writes.length,
						segmentId: typeof args.segmentId === "string" ? args.segmentId : segment.id,
						targetId: typeof args.targetId === "string" ? args.targetId : undefined,
						criteriaRevision: Number(args.criteriaRevision) },
				};
				const revised = supplementTarget(segment, turn);
				if (revised !== segment) {
					run.prepared.segments = run.prepared.segments.map(row => row.id === revised.id ? revised : row);
					run.selections = run.selections?.filter(row => row.segmentId !== segment.id);
					run.conversationTurns = [...(run.conversationTurns ?? []), turn];
					track.repair = undefined;
					await persist();
				}
				await markWorkerMessageApplied(supplement.executionId, supplement.id);
				return { messageRef: supplement.id, segmentId: revised.id, criteriaRevision: revised.criteriaRevision };
			}
			case "select_semantic_segment": return search(args.ifGapSearchSegmentId, signal);
			case "task_segment_update": return editGap();
			case "timeline_write_segment": return writeSegment();
			case "timeline_save": return save();
			default: throw new Error("工具不在当前任务的可用范围。");
		}
	}
	bindAiOperation({ signal, operationId });
	const initialStage = stage();
	const callsBeforeRun = track.calls?.length ?? 0;
	const result = await runPiWorkbench({
		kind: "production", context, initialStage, resuming, onQueued:status,
		history: { sourceMessageId: run.sourceUserMessageId, goal: run.instruction.slice(0, 500) },
		onAccepted: () => status("制作任务已开始执行。"), message: JSON.stringify({
			userRequest: run.originalMessage ?? run.instruction, scopedRequest: run.instruction, sourceUserMessageId: run.sourceUserMessageId, conversationTurn: continuation, projectMemory, facts: facts(),
		}), signal, execute: async (command, toolSignal = signal): Promise<PiWorkbenchReply> => {
			await verify();
			const before = stage();
			if (!outcome && await shouldApplySlots()) outcome = slotCheckpoint;
			if (outcome) return { status: "waiting", value: outcome.text };
			const available = eligibleProductionTools(before);
			if (command.stage !== before || !available.includes(command.name))
				return { status: "retryable", value: { reason: "当前任务前置条件未满足。", available, facts: facts() } };
			const started = Date.now();
			const target = current()?.id;
			let reply: PiWorkbenchReply;
			try {
				run.executor = "pi";
				await persist();
				bindAiOperation({ signal: toolSignal, operationId });
				bindModelLog(toolSignal, logScope);
				const value = await action(command, toolSignal);
				await verify();
				reply = { status: outcome && !("semanticCard" in outcome) ? "waiting" : "completed",
					nextStage: outcome && "semanticCard" in outcome ? "delivered" : stage(), value };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				reply = { status: toolSignal.aborted && !signal.aborted && command.name === "select_semantic_segment" ? "cancelled" : track.pending || (track.finalizing && before === "save") ? "unresolved" : "retryable", value: message };
				if (reply.status === "unresolved") await wait("index-or-frames", "正在核对是否写入。" + message);
			}
			track.calls ??= [];
			track.calls.push({ callId: command.callId, name: command.name, stage: before, target, available, args: command.args, status: reply.status,
				nextStage: reply.nextStage, elapsedMs: Date.now() - started, value: reply.status === "completed" && available.includes(command.name) &&
					["context_get", "product_lookup", "manuscript_get", "timeline_get", "project_memory_list"].includes(command.name) ? { taskId, sceneId } : reply.value });
			await persist();
			return reply;
		},
	}).catch(async (error: unknown) => {
		// Only recover an actual host receipt for this run and this owner.
		if (!outcome && (track.calls?.length ?? 0) <= callsBeforeRun) throw error;
		await verify();
		if (!outcome) await wait("index-or-frames", "工作台已记录本轮工具结果，模型连接已中断。可继续制作并从当前工作轨续接。");
		return undefined;
	});
	if (result?.type === "done" && result.trace) {
		track.runs ??= [];
		track.runs.push({ sequence: attempt.sequence, ...result.trace });
		await persist();
	}
	if (outcome?.memoryConflict) return outcome;
	// A lost acknowledgement can follow a completed native save. Reconcile that operation before offering recovery.
	if ((track.finalizing || track.verifiedVersion) && !outcome?.semanticCard && run.arrangement) {
		status("正在核对是否写入，读取原操作的时间轴和版本。");
		const scene = await readWorkTrack(binding);
		if (scene?.tracks.main.adSemanticGeneration?.operationId === finalOperationId) {
			const receipt = readSemanticTimeline({ scene, arrangement:run.arrangement, operationId:finalOperationId, assets:editor.media.getAssets() });
			const identity = { ...run, operationId:finalOperationId, arrangement:run.arrangement };
			const card = await readSemanticPublication(identity) ?? await publishSemanticVersion({ run:identity, sourceOperationId: run.operationId, attempt,
				sourceVersionNumber:correction?.baselineVersion || undefined, revision:receipt.revision,
				snapshot:{scene, settings:receipt.generation.settings}, segmentElements:receipt.segmentElements });
			const version = await readSemanticVersion({projectId,taskId,number:card.number});
			if (version?.revision !== receipt.revision || version.sceneId !== scene.id) throw new Error("已保存版本与当前工作轨修订不符，请核对原操作。");
			track.verifiedVersion = card.number;
			track.finalizing = false;
			run.workbenchWait = undefined;
			await persist();
			return delivered({projectId,card});
		}
	}
	const queuedSlots = await shouldApplySlots();
	if (queuedSlots && (queuedSlots.mode === "new_version" || !outcome?.semanticCard)) return slotCheckpoint;
	if (outcome) return outcome;
	if (!result || result.type === "fallback") throw new Error("制作 Agent 暂不可用。" + (result?.reason ?? "请核对 AI 服务。"));
	const reason = result.reason + (result.trace?.error ? "。" + result.trace.error : "");
	return { semanticWaiting: true, text: await wait("index-or-frames", "制作已暂停，已写入 " + track.writes.length +
		" 段。续查位置：" + (current()?.text ?? stage()) + "。运行原因：" + reason) };
}
