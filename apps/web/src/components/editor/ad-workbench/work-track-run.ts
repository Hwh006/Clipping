import { mergeProjectAssetScope } from "../../../../../../rust/ad-script/project-slots";
import { markWorkerMessageApplied, workerMessagesForOperation } from "./worker-executions";
import { readProjectMemory, selectedProjectMemory } from "./project-memory-store";
import type { ProductionMemoryConflict } from "./production-memory-conflict";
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
import { gapImpact, sameGapImpact, skipGapLabel } from "../../../../../../rust/ad-script/gap-impact";
import { durationConflict, remainingOutputWindows } from "../../../../../../rust/ad-script/duration-constraint";
import { activeWorkChange, applySegmentVisualDecision, workPublicationId, eligibleProductionTools, nextTrackSegment, validateGapDecision, type ProductionStage, type ProductionTrack } from "../../../../../../rust/ad-script/production-track";
import { usedSemanticSources, validateSegmentSelection, verifyRoughCutSegment, type SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { assembleSemanticTimeline, estimateSemanticSegmentSeconds, semanticCaptionPlacements, semanticTargetCueWindows, SemanticTimelineError, type SemanticCaptionPlan } from "../../../../../../rust/ad-script/semantic-timeline";
import { requestsExistingNarration } from "../../../../../../rust/ad-script/semantic-request";
import { requestsNoNarration } from "../../../../../../rust/ad-script/audio/production";
import { prepareNarrationAlignment, productionVoices, storedProductionNarration, synthesizeProductionNarration } from "./production-narration";
import { api } from "../ad-library/client";
import { assertPiAttemptActive } from "./pi-recovery";
import { readProductionContext } from "./production-context";
import { readProductionSlotChange } from "./production-slot-change";
import { readWorkbenchTimeline } from "./timeline-read";
import { readManuscript } from "./manuscript-store";
import type { Asset } from "../ad-library/types";
import { fetchCatalog } from "./projection";
import { delivered, semanticCall } from "./semantic-io";
import { storyboardRequestForRun, publishSemanticVersion, readSemanticPublication, readSemanticVersion, saveSemanticRun, type SemanticCard, type SemanticRun } from "./semantic-ledger";
import type { RunOptions } from "./semantic-run";

import { independentSegments } from "../../../../../../rust/ad-script/independent-segment";
import { searchWithIndependentReceipt, startIndependentSearch } from "./independent-search";
import { generateRolling } from "./rolling-generation";
import { saveRollingRun } from "./rolling-checkpoint";

type Prepared = NonNullable<SemanticRun["prepared"]>;
type TrackReply = { text: string; semanticWaiting?: boolean; semanticCard?: SemanticCard; slotChangeRequested?: boolean;
	semanticGap?: NonNullable<ProductionTrack["gap"]>; semanticApproval?: boolean; semanticDurationChoice?: boolean };

export async function executeWorkTrack(options: RunOptions): Promise<TrackReply> {
	const { run, editor, signal: parentSignal, status, attempt, gapDecision, continuation, undoSkip, adoptDraft, resuming: resumedAttempt } = options;
	const rolling = run.workflow === "rolling-v3.6.2";
	const startedAt = Date.now();
	if (!attempt || !run.productionId && !rolling) throw new Error("制作缺少可核实的任务和执行身份。");
	const elapsed = options.restart && run.rolling?.core.wait?.kind === "timeout" ? 0 : run.rolling?.elapsedMs ?? 0;
	const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(Math.max(1, piProductionTimeoutMs - elapsed))]);
	const logScope = { projectId: run.projectId, runId: run.operationId, taskId: run.taskId };
	bindModelLog(signal, logScope);
	if (rolling && (undoSkip || adoptDraft))
		return { text: "逐段制作已保留当前原文与写入位置。更改已采用稿件需另开版本。", semanticWaiting: true };
	if (adoptDraft) {
		const cp = continuation?.checkpoint;
		if (cp && (cp.operationId !== run.operationId || cp.copyRevision !== run.copyRevision) && run.track?.latestChangeId !== adoptDraft.userMessageId)
			throw new Error("制作任务已采用其他修订，请核对要替换的稿件版本。");
		await adoptTaskManuscript(run, adoptDraft, editor, attempt, signal);
	}
	if (undoSkip) await restoreSkippedCheckpoint(run, undoSkip, editor, attempt);
	const { projectId, sceneId, taskId, operationId, skuId, productId, productionId = attempt.productionId } = run;
	const mediaTaskId = run.mediaTaskId ?? taskId;
	const finalOperationId = workPublicationId(run);
	const binding = { editor, projectId, sceneId };
	const verify = () => assertPiAttemptActive({ attempt, signal, currentProjectId: () => editor.project.getActiveOrNull()?.metadata.id });
	const persist = (snapshot = run) => rolling ? saveRollingRun({ run: snapshot, attempt }) : saveSemanticRun(snapshot, attempt);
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
	const generated = () => run.generatedNarration?.copyRevision === run.copyRevision ? run.generatedNarration : undefined;
	const generatedAlignment = () => generated()?.continueWithoutAlignment ? undefined : generated()?.alignment;
	const useExistingNarration = !run.regeneration && requestsExistingNarration(run.instruction);
	const wantsGeneratedNarration = () => !track.writes.length && !track.pending && !useExistingNarration &&
		Boolean(generated() || run.regeneration || !requestsNoNarration(run.instruction));
	const exactWindows = () => {
		if (run.durationConstraint?.kind !== "exact" || useExistingNarration || generatedAlignment()) return;
		const done = new Set([...track.writes, ...track.skips].map(row => row.segmentId));
		const remaining = (run.prepared?.segments ?? []).filter(row => !done.has(row.id));
		return remainingOutputWindows(remaining.map(row => ({ id: row.id, weight: estimateSemanticSegmentSeconds(row) })),
			track.arrangement?.segments.at(-1)?.timeline.endSec ?? 0, run.durationConstraint.seconds);
	};
	const admissionFor = (segment: Prepared["segments"][number], picked: SegmentSelection) => {
		const window = generatedAlignment()?.find(row => row.segmentId === segment.id)?.timeline ?? exactWindows()?.get(segment.id);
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
		if (wantsGeneratedNarration() && !generated()?.cancelled && !generated()?.continueWithoutAlignment) {
			if (!generated()?.assetId) return "narration";
			if (!generated()?.alignment) return "align";
		}
		if (!current()) return "save";
		if (track.pending) return "write";
		const picked = selection();
		if (picked && admissionFor(current()!, picked).kind === "ready") return "write";
		return "search";
	};
	const independent = () => independentSegments(run.prepared?.segments ?? [], current()?.id ?? "",
		new Set([...track.writes, ...track.skips].map(s => s.segmentId)));
	const memoryConflicts = () => [...(run.memoryConflictHistory ?? []), ...(run.memoryConflict ? [run.memoryConflict] : [])];
	const projectMemory = await selectedProjectMemory(projectId, run.memoryRefs).catch(() => []);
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
		voice: generated() && { id: generated()!.voice, savedAssetId: generated()!.assetId, failed: generated()!.failure,
			fallback: generated()!.continueWithoutAlignment, alignmentIssue: generated()!.alignmentIssue },
		memoryConflict: run.memoryConflict && { questionId: run.memoryConflict.questionId, reason: run.memoryConflict.reason,
			prompt: run.memoryConflict.prompt }, memoryDecision: memoryDecision(run.memoryConflict),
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
	let retryInFlight: ReturnType<typeof trySynthesis> | undefined;
	if (rolling) {
		bindAiOperation({ signal, operationId });
		return generateRolling({ ...options, signal, attempt, verify, startedAt, useExistingNarration, audioWrite, visualMemory,
			prepareVoice: async () => {
				if (!wantsGeneratedNarration() || generated()?.assetId || generated()?.cancelled || generated()?.continueWithoutAlignment) return;
				await generateNarration({}, AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]));
				return outcome?.text;
			},
		});
	}
	if (continuation && !adoptDraft && !undoSkip && !run.conversationTurns?.some(turn => turn.messageId === continuation.messageId)) {
		const cp = continuation.checkpoint;
		if (cp.taskId !== taskId || cp.projectId !== projectId || cp.operationId !== operationId)
			throw new Error("补充消息属于其他任务。");
		if (continuation.action === "add_search_clue") {
			const live = current();
			if (!track.pending && !track.finalizing && !track.decision && run.prepared && live && live.id === cp.segmentId &&
				live.targets.some(target => target.id === cp.targetId)) {
				const revised = supplementTarget(live, { ...continuation, checkpoint: { ...cp, criteriaRevision: live.criteriaRevision } });
				run.prepared.segments = run.prepared.segments.map(s => s.id === revised.id ? revised : s);
				run.selections = run.selections?.filter(s => s.segmentId !== revised.id);
				track.repair = undefined;
				track.gap = undefined;
				run.workbenchWait = undefined;
			}
		}
		run.conversationTurns = [...(run.conversationTurns ?? []), continuation];
		await persist();
	}
	const previous = selection();
	const pendingSegment = current();
	if (gapDecision?.type === "update-segment") {
		if (!run.prepared) throw new Error("任务还没有可更新的画面目标。");
		const updated = applySegmentVisualDecision(run.prepared.segments, track, gapDecision);
		if (updated) {
			const { segmentId } = updated.receipt;
			run.prepared = { ...run.prepared, segments: updated.segments };
			run.selections = run.selections?.filter(item => item.segmentId !== segmentId);
			if (run.selectionTraces) delete run.selectionTraces[segmentId];
			track.visualCriteriaChanges = [...(track.visualCriteriaChanges ?? []), updated.receipt];
			track.gap = undefined;
			track.repair = undefined;
			run.workbenchWait = undefined;
			await persist();
			status("已更新本段画面要求，正在按新要求查片。");
		}
	} else if (track.gap && pendingSegment && previous && admissionFor(pendingSegment, previous).kind !== "waiting-user") {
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
		if (!useExistingNarration || !run.prepared) return;
		const original = resolveSemanticNarration({ editor, ...run.prepared, source: run.narrationSource });
		if (original.status !== "aligned") return original;
		if ((track.writes.length || track.skips.some(s => s.impact?.narration)) && run.narrationFingerprint && original.fingerprint !== run.narrationFingerprint)
			return { status: "waiting" as const, source: original.source, reason: "已写入或已确认省略的段落所用配音或字幕已变化，请恢复原对齐版本后继续。" };
		const result = omitNarrationWindows(original, track.skips.flatMap(s => s.impact?.narration ?
			[{segmentId:s.segmentId, window:s.impact.narration}] : []));
		return { ...result, originalAlignment: original.audioAlignment };
	};
	const checkWrite = async () => {
		await verify();
		const aligned = narration();
		if (run.narrationFingerprint && (aligned?.status !== "aligned" || aligned.fingerprint !== run.narrationFingerprint))
			throw new Error("配音或对齐修订已变化，请重新核对。");
	};
	const common = () => ({ projectId, productId, skuId, copyRevision: run.copyRevision, criteriaRevision: run.copyRevision });
	async function trySynthesis(state: NonNullable<SemanticRun["generatedNarration"]>, signal: AbortSignal) {
		try { return { asset: await synthesizeProductionNarration({ editor, run, state, signal }) } as const; }
		catch (error) {
			if (rolling && signal.aborted) return { aborted: signal.reason } as const;
			const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
			return { failure: error instanceof Error ? error.message : "百炼配音生成失败。", code } as const;
		}
	}
	function retrySynthesis(state: NonNullable<SemanticRun["generatedNarration"]>) {
		return trySynthesis(state, rolling ? AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]) : signal);
	}
	async function settleSynthesis(state: NonNullable<SemanticRun["generatedNarration"]>, result: Awaited<ReturnType<typeof trySynthesis>>, attemptNumber: 1 | 2) {
		if ("aborted" in result) throw result.aborted;
		await verify();
		if (generated() !== state) throw new Error("配音结果所属文案版本已经变化。");
		if (result.asset) {
			state.assetId = result.asset.id;
			state.durationSec = result.asset.duration;
			state.failure = undefined;
			run.workbenchWait = undefined;
		} else state.failure = { attempt: attemptNumber, reason: result.failure, retrying: false, code: result.code };
		await persist();
	}
	async function generateNarration(args: PiWorkbenchCommand["args"], toolSignal: AbortSignal) {
		if (!run.manuscript) throw new Error("请先采用稿件，再生成配音。");
		const state = generated() ?? (run.generatedNarration = { copyRevision: run.copyRevision, requestId: crypto.randomUUID() });
		const priorDecision = run.conversationTurns?.at(-1);
		const followup = (rolling && !state.assetId ? options.answer : undefined) ??
			(priorDecision?.source !== "verified-worker-fact" && priorDecision?.checkpoint.stage === "narration"
				? priorDecision.rawText : undefined);
		if (requestsNoNarration(followup ?? run.instruction)) {
			state.cancelled = true;
			run.workbenchWait = undefined;
			await persist();
			return { status: "continued-without-narration", previousFailure: state.failure };
		}
		const listing = await productionVoices(toolSignal);
		const text = followup ?? run.instruction;
		const normalize = (name: string) => name.toLocaleLowerCase();
		const names = listing.voices.filter(voice => [voice.id, voice.name, voice.name.split(/[ /（(]/u)[0]].some(name =>
			name.length > 1 && normalize(text).includes(normalize(name))));
		if (args.unavailableReason && !args.voice && !names.length)
			return wait("narration", `${String(args.unavailableReason)} 请指定其他音色。`);
		const desiredId = args.voice ?? names[0]?.id ?? state.voice ?? listing.defaultVoice;
		if (!desiredId) return wait("narration", "本次配音还没有指定音色，本机也没有默认音色。你希望选哪个音色，或使用怎样的声音？");
		const voice = listing.voices.find(row => row.id === desiredId);
		if (!voice || voice.unavailableReason) return wait("narration", `音色 ${desiredId} 当前不可用${voice?.unavailableReason ? `（${voice.unavailableReason}）` : ""}，请选另一款音色。`);
		if (state.assetId && state.voice === voice.id) {
			run.workbenchWait = undefined;
			return { voice: voice.name, assetId: state.assetId, durationSec: state.durationSec, state: "saved" };
		}
		if (track.writes.length || track.pending || track.finalizing)
			throw new Error("已有片段写入工作轨，调整配音需要另开一份编排。");
		if (state.voice && state.voice !== voice.id) run.generatedNarration = { copyRevision: run.copyRevision, requestId: crypto.randomUUID() };
		const active = generated()!;
		active.voice = voice.id;
		active.voiceName = voice.name;
		const resumingRetry = active.failure?.retrying;
		await persist();
		if (!resumingRetry) {
			status(`正在用 ${voice.name} 生成整段配音…`);
			const first = await trySynthesis(active, toolSignal);
			toolSignal.throwIfAborted();
			if ("aborted" in first) throw first.aborted;
			if (first.asset) {
				await settleSynthesis(active, first, 1);
				return { voice: voice.name, assetId: active.assetId, durationSec: active.durationSec, state: "saved" };
			}
			active.failure = { attempt: 1, reason: first.failure, retrying: true, code: first.code };
			await persist();
		}
		status(`配音首次失败：${active.failure!.reason}。正在自动重试一次，你可以选择先按无配音继续制作。`);
		const poll = new AbortController();
		const watchSignal = AbortSignal.any([toolSignal, poll.signal]);
		const watchForContinue = async () => {
			while (!watchSignal.aborted) {
				const updates = await workerMessagesForOperation(context, "production");
				const update = updates.findLast(row => row.state === "delivered" && requestsNoNarration(row.text));
				if (update) return update;
				await new Promise(resolve => setTimeout(resolve, 450));
			}
		};
		const pending = retrySynthesis(active);
		try {
			const result = await Promise.race([pending.then(result => ({ result })), watchForContinue().then(message => ({ message }))]);
			toolSignal.throwIfAborted();
			if ("message" in result && result.message) {
				active.continueWithoutAlignment = true;
				run.workbenchWait = undefined;
				retryInFlight = pending;
				await markWorkerMessageApplied(result.message.executionId, result.message.id);
				await persist();
				return { status: "continued-while-retrying", firstFailure: active.failure?.reason };
			}
			await settleSynthesis(active, "result" in result ? result.result : await pending, 2);
			return active.assetId ? { voice: voice.name, assetId: active.assetId, durationSec: active.durationSec, state: "retry-succeeded" } :
				wait("narration", `配音自动重试仍失败：${active.failure!.reason}。可以重试或继续查片。`);
		} finally { poll.abort(); }
	}
	async function alignNarration(toolSignal: AbortSignal) {
		const state = generated();
		if (!state?.assetId || !run.prepared) throw new Error("需要已保存的配音与分段稿件才能对齐。");
		if (state.alignment) return { assetId: state.assetId, durationSec: state.durationSec, alignment: state.alignment, captions: state.captions };
		if (track.writes.length || track.pending || track.finalizing)
			throw new Error("已有片段写入工作轨，调整配音对齐需要另开一份编排。");
		const asset = await storedProductionNarration({ editor, run, state });
		if (!asset || !state.durationSec) throw new Error("已保存配音不可读，请核对当前工程音频。");
		status("正在识别连续配音并对齐原文字幕…");
		const { skillFingerprint, ...result } = await prepareNarrationAlignment({ run, prepared: run.prepared, wav: asset.file,
			durationSec: state.durationSec, signal: toolSignal, report: status });
		await verify();
		if (generated() !== state) throw new Error("对齐结果所属文案版本已经变化。");
		Object.assign(state, result);
		run.n4SkillFingerprint = skillFingerprint;
		for (const segmentId of result.unplacedSegments) {
			track.skips.push({ segmentId, criteriaRevision: run.prepared!.segments.find(row => row.id === segmentId)!.criteriaRevision,
				userMessageId: run.sourceUserMessageId ?? run.operationId, reason: "该段字幕无可用时间窗，等待手动处理" });
		}
		await persist();
		return { assetId: asset.id, durationSec: state.durationSec, ...result };
	}
	async function audioWrite(final = false) {
		const state = generated();
		if (state?.continueWithoutAlignment && state.failure?.retrying && !retryInFlight) {
			const stored = await storedProductionNarration({ editor, run, state });
			if (stored) await settleSynthesis(state, { asset: stored }, 2);
			else retryInFlight = retrySynthesis(state);
		}
		if (state && retryInFlight && final) {
			const result = await retryInFlight;
			retryInFlight = undefined;
			await settleSynthesis(state, result, 2);
			status(result.asset ? "配音重试成功，将加入当前剪辑。" : `配音重试仍失败：${result.failure}。已按你选择的无配音方式继续。`);
		}
		if (!state?.assetId) return;
		const asset = await storedProductionNarration({ editor, run, state });
		if (!asset) throw new Error("配音文件未能从所属项目读回，时间线尚未保存。");
		return { asset, requestId: state.requestId };
	}
	async function editGap() {
		const decision = track.decision!;
		validateGapDecision(track, decision);
		const segment = current()!;
		const prepared = run.prepared!;
		if (segment.id !== decision.segmentId || segment.criteriaRevision !== decision.criteriaRevision)
			throw new Error("待处理段与这次用户补答的修订不同。");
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
		const audioWindows = generatedAlignment();
		const scope = run.regeneration?.pictureScope.find(entry => entry.segmentId === segment.id && !entry.replace);
		const preserved = scope && run.regeneration?.preservedPictures[segment.id];
		if (preserved) {
			const targetId = segment.targets[0].id;
			const audioWindow = audioWindows?.find(({ segmentId }) => segmentId === segment.id)?.timeline;
			const duration = preserved.pictures.reduce((sum, picture) => sum + picture.source.sourceOut - picture.source.sourceIn, 0);
			const required = audioWindow ? audioWindow.endSec - audioWindow.startSec : estimateSemanticSegmentSeconds(segment);
			if (Math.abs(duration - required) > 1 / 120000) return wait("narration", `「${segment.text.trim()}」原画面区间合计 ${duration.toFixed(2)} 秒，当前口播窗需要 ${required.toFixed(2)} 秒。请明确该段是否也可调整画面。`);
			const pictures = preserved.pictures.map(picture => ({ ...picture, targetIds: [targetId] }));
			const picked: SegmentSelection = { ...preserved, pictures, projectId, taskId, copyRevision: prepared.copy.revision,
				segmentId: segment.id, criteriaRevision: segment.criteriaRevision, skuId, protocol: "v3.3", mode: "generate",
				outputWindowSec: required, coverage: [{ targetId, status: "covered", pictureIds: pictures.map(picture => picture.id) }] };
			validateSegmentSelection(picked, { projectId, taskId, copy: prepared.copy }, segment);
			run.selections = [...(run.selections ?? []).filter(item => item.segmentId !== segment.id), picked];
			run.workbenchWait = undefined;
			await persist();
			return { segmentId: segment.id, keptCurrentPictures: pictures.map(({ source }) => source) };
		}
		if (windows && !windows.has(segment.id))
			return wait("duration", "已写入区间与剩余段落无法同时满足指定总时长，请核对当前工作轨及交付要求。");
		const { blocked, allowedAssetIds, excludedAssetIds } = mergeProjectAssetScope(run.projectSlots?.skuId && run.projectSlots.skuId !== skuId ? undefined : run.projectSlots?.assetScope, run.taskAssetScope);
		if (blocked) return wait("index-or-frames", "项目指定的素材范围没有可用原片，请核对素材限制。");
		const searchRequest = (row: Prepared["segments"][number], searchSignal: AbortSignal) => {
			const exact = windows?.get(row.id);
			const estimate = exact ? exact.endSec - exact.startSec : estimateSemanticSegmentSeconds(row);
			const earlier = new Set(prepared.segments.slice(0, prepared.segments.indexOf(row)).map(s => s.id));
			const startSec = track.arrangement?.segments.findLast(s => earlier.has(s.id))?.timeline.endSec ?? 0;
			const audio = (audioWindows ?? aligned?.audioAlignment)?.find(s => s.segmentId === row.id);
			if ((aligned || audioWindows) && !audio) throw new Error("请核对该段的实际配音时间窗。");
			const cues = audio && audioWindows && semanticTargetCueWindows(row, audio.subtitles).map(({ targetId, startSec, endSec }) =>
				({ targetId, startSec: startSec - audio.timeline.startSec, endSec: endSec - audio.timeline.startSec }));
			const pictureScope = run.regeneration?.pictureScope.filter(({ range }) => range.start < row.range.end && range.end > row.range.start) ?? [];
			const keep = new Set(pictureScope.filter(scope => !scope.replace).flatMap(scope => scope.keepAssetIds));
			const replace = new Set(pictureScope.filter(scope => scope.replace).flatMap(scope => scope.keepAssetIds));
			const allowed = keep.size ? [...keep].filter(id => !allowedAssetIds || allowedAssetIds.includes(id)) : allowedAssetIds;
			const excluded = [...new Set([...(excludedAssetIds ?? []), ...[...replace].filter(id => !keep.has(id))])];
			if (keep.size && !allowed?.length) throw new Error(`该段需要保留现有画面，但原片已超出当前素材范围：「${row.text.trim()}」。`);
			return { projectId, signal: searchSignal,
				input: { taskId: mediaTaskId, productionTaskId: taskId, skuId, allowedAssetIds: allowed, excludedAssetIds: excluded, selectionMode: "generate", copyRevision: prepared.copy.revision,
					visualMemory,
					manuscript: prepared.copy.text, segment: { ...row, estimatedSeconds: estimate },
					contextSegments: prepared.segments.filter(s => row.contextSegmentIds?.includes(s.id)),
					repair: track.repair?.segmentId === row.id ? track.repair : cues?.length ?
						{ segmentId: row.id, reason: "按连续配音的实际字幕时间窗核对画面与动作。", cues } : undefined,
					window: audio ? { ...audio.timeline, basis: "audio-aligned", ...(audioWindows && { requireFullCoverage: true }) } : exact ? { ...exact, basis: "estimated", requireFullCoverage: true } : { startSec, endSec: startSec + estimate, basis: "estimated" },
					usedSources: usedSemanticSources(track.arrangement?.segments.map(s => s.selection) ?? []) } };
		};
		status(`正在核对第 ${index + 1}/${prepared.segments.length} 段画面…`);
		const reply = await searchWithIndependentReceipt(searchRequest(segment, signal));
		signal.throwIfAborted();
		await verify();
		signal.throwIfAborted();
		validateSegmentSelection(reply.selection, { projectId, taskId, copy: prepared.copy }, segment);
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
			const impact = gapImpact(run.instruction, run.durationConstraint,
				audioWindows?.find(s => s.segmentId === segment.id)?.timeline ?? aligned?.originalAlignment[index].timeline);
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
		const segment = current()!;
		const prepared = run.prepared!;
		const aligned = narration();
		if (aligned?.status === "waiting") return wait("narration", aligned.reason);
		const voiceState = generated();
		const audioAlignment = generatedAlignment() ?? aligned?.audioAlignment;
		const priorRows = track.arrangement?.segments ?? [];
		if (!track.pending) {
			const picked = selection()!;
			const admission = admissionFor(segment, picked);
			if (admission.kind !== "ready") throw new Error(admission.detail);
			const rows = prepared.segments.filter(row => row.id === segment.id || priorRows.some(s => s.id === row.id));
			const priorById = new Map(priorRows.map(s => [s.id, s]));
			const input = { projectId, taskId, copy: prepared.copy, revision: prepared.copy.revision, segments: rows, sourceSegments: prepared.segments,
				selections: rows.map(row => row.id === segment.id ? picked : { ...priorById.get(row.id)!.selection, copyRevision: prepared.copy.revision }),
				...(audioAlignment && { hasNarration: true, audioAlignment: audioAlignment.filter((a) => rows.some((r) => r.id === a.segmentId)) }) };
			let segmentCaptions = generatedAlignment() && voiceState?.captions?.find(row => row.segmentId === segment.id);
			if (!segmentCaptions) {
				const { captions } = await semanticCall<{ captions: SemanticCaptionPlan[] }>({ signal, input: {
					...input, action: "captions", captionSegmentIds: [segment.id] } });
				segmentCaptions = captions[0];
			}
			try {
				const arrangement = assembleSemanticTimeline({ ...input, captions: rows.map(row => row.id === segment.id ? segmentCaptions :
					{ segmentId: row.id, ranges: priorById.get(row.id)!.subtitles.map(c => c.range) }) });
				if (run.mediaTaskId) arrangement.mediaTaskId = run.mediaTaskId;
				track.pending = { segmentId: segment.id, arrangement, operationId: finalOperationId + "/segment/" + segment.id + "/" + segment.criteriaRevision };
			} catch (error) {
				if (!(error instanceof SemanticTimelineError) || !["CUE_MISMATCH", "FOOTAGE_GAP", "WINDOW_CONFLICT"].includes(error.code)) throw error;
				run.selections = run.selections?.filter((s) => s.segmentId !== segment.id);
				const audio = audioAlignment?.find(row => row.segmentId === segment.id);
				const origin = audio?.timeline.startSec ?? 0;
				const placements = audio?.subtitles ?? semanticCaptionPlacements(segment, prepared.copy.text, segmentCaptions.ranges,
					origin, picked.outputWindowSec);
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
				previous: track.writes.at(-1), verify: checkWrite, signal, audioTracks: aligned?.audioTracks,
				generatedNarration: await audioWrite(), initialAudioTracks: run.regeneration?.initialAudioTracks,
				retainedElements: run.regeneration?.retainedElements });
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
		if (track.verifiedVersion) return readSemanticPublication({ ...run, operationId: finalOperationId });
		if (!run.prepared || current() || track.pending)
			throw new Error("还有未处理的段落，当前工作轨已保存为制作进度。");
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
		const generatedNarration = await audioWrite(true);
		const conflict = durationConflict([{ duration: Math.max(arrangement.segments.at(-1)!.timeline.endSec, aligned?.endSec ?? 0,
			generated()?.durationSec ?? 0) }], run.durationConstraint);
		if (conflict) return wait("duration", conflict + " 可确认取消本次硬性时长后继续。");
		run.arrangement = arrangement;
		track.finalizing = true;
		await persist();
		const { scene, receipt } = correction?.forkPending ? await writeRestoredTrack(run, editor, arrangement, finalOperationId, checkWrite, signal, aligned?.audioTracks) :
			await writeWorkTrack({ binding, arrangement, operationId: finalOperationId, previous: track.writes.at(-1),
			verify: checkWrite, signal, final: true, audioTracks: aligned?.audioTracks, generatedNarration });
		const card = await publishSemanticVersion({ sourceOperationId: run.operationId, run: { ...run, operationId: finalOperationId, arrangement }, sourceVersionNumber: correction?.baselineVersion || run.regeneration?.sourceVersion, attempt, revision: receipt.revision,
			snapshot: { scene, settings: receipt.generation.settings }, segmentElements: receipt.segmentElements });
		if (correction) correction.forkPending = false;
		track.finalizing = false;
		run.workbenchWait = undefined;
		track.verifiedVersion = card.number;
		await persist();
		outcome = await delivered({ projectId, card });
		return { card, revision: receipt.revision, elements: receipt.segmentElements, skips: track.skips };
	}
	async function action(command: PiWorkbenchCommand, signal: AbortSignal): Promise<unknown> {
		const args = command.args;
		const segment = current();
		if (args.taskId !== undefined && args.taskId !== taskId) throw new Error("调用的任务与当前制作任务不符。");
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
				return { ...facts(), context: await readProductionContext({ ...context, skuId, signal }).catch(() => undefined) };
			}
			case "project_memory_list": return readProjectMemory(projectId, { id: typeof args.memoryId === "string" ? args.memoryId : undefined,
				offset: Number(args.offset ?? 0) });
			case "task_report_memory_conflict": {
				const { memoryId, reason } = args;
				if (typeof memoryId !== "string" || typeof reason !== "string" || !reason.trim())
					return { status: "advisory", reason: "缺少项目记忆或冲突说明。" };
				const { memory: requirement } = await readProjectMemory(projectId, { id: memoryId });
				if (!requirement || requirement.projectId !== projectId || requirement.status !== "effective")
					return { status: "advisory", reason, memoryId };
				const requestedQuote = typeof args.requestQuote === "string" ? args.requestQuote.trim() : "";
				const instruction = run.originalMessage ?? run.instruction;
				const supplements = await workerMessagesForOperation(context);
				const supplement = requestedQuote && supplements.findLast(message => message.state !== "recorded" && message.text.includes(requestedQuote));
				const requestQuote = requestedQuote && (supplement || instruction.includes(requestedQuote)) ? requestedQuote : instruction.slice(0, 1000);
				const source = supplement ? { chatId: supplement.chatId, messageId: supplement.messageId } :
					{ chatId: run.chatId, messageId: run.sourceUserMessageId ?? run.operationId };
				const prior = memoryConflicts().findLast(conflict => conflict.memory.id === memoryId &&
					conflict.memory.revision === requirement.revision && conflict.requestQuote === requestQuote &&
					conflict.source.chatId === source.chatId && conflict.source.messageId === source.messageId);
				if (prior) return prior.answer ? { status: "answered", decision: memoryDecision(prior) } :
					{ status: "recorded", reason: prior.prompt, memoryConflict: prior };
				const completedWork = `已写入 ${track.writes.length} 段，已按决定跳过 ${track.skips.length} 段。`;
				const prompt = `${completedWork} 本次要求「${requestQuote}」与项目长期要求「${requirement.content}」可能冲突。`;
				const memoryConflict: ProductionMemoryConflict = { projectId, taskId, productionId, operationId,
					questionId: crypto.randomUUID(), memory: { id: memoryId, revision: requirement.revision }, requirement,
					requestQuote, source, prompt, reason: reason.trim(), completedWork, reportedAt: Date.now(),
					sequence: context.sequence, ownerId: context.ownerId };
				const memoryConflictHistory = run.memoryConflict ? [...(run.memoryConflictHistory ?? []), run.memoryConflict] : undefined;
				await persist({ ...run, memoryConflict, memoryConflictHistory });
				Object.assign(run, { memoryConflict, memoryConflictHistory });
				return { status: "recorded", reason: prompt, memoryConflict };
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
				if (run.manuscript) return { revision: run.copyRevision, manuscriptRef: run.manuscriptRef ?? operationId };
				if (run.request.mode !== "adopt") throw new Error("需要用户确认采用的稿件。");
				run.manuscript = await semanticCall({ input: { ...common(), action: "manuscript", request: run.request }, signal });
				if (run.manuscript!.copy.text !== run.request.copy.text) { run.manuscript = undefined; throw new Error("采用稿与用户提供的原文不一致。"); }
				await persist(); return { revision: run.copyRevision, manuscriptRef: run.manuscriptRef ?? operationId };
			}
			case "analyze_manuscript": {
				if (run.prepared) return { skills: run.prepared.skills, segments: run.prepared.segments.map(({ id, text, targets }) => ({ id, text, targets })) };
				if (!run.manuscript) throw new Error("需要采用过的稿件才能分段。");
				const value = await semanticCall<Prepared>({ input: { ...common(), taskId: run.taskId, action: "analyze", copy: run.manuscript.copy,
					productionRequest: storyboardRequestForRun(run), visualMemory }, signal });
				const pictureScope = run.regeneration?.pictureScope;
				if (pictureScope?.some(row => !row.replace)) {
					const groups: { range: { start: number; end: number }; segmentId?: string; replace: boolean }[] = [];
					for (const row of pictureScope) {
						const last = groups.at(-1);
						if (last && last.segmentId === row.segmentId && last.replace === row.replace) last.range.end = row.range.end;
						else groups.push({ ...row, range: { ...row.range } });
					}
					value.segments = groups.map((row, index) => {
						const text = value.copy.text.slice(row.range.start, row.range.end);
						const matched = value.segments.find(segment => row.range.start < segment.range.end && row.range.end > segment.range.start)!;
						return { id: row.segmentId ?? `regenerate-${index + 1}`, criteriaRevision: run.copyRevision, text, range: row.range,
							meaning: matched.meaning, targets: row.replace ? matched.targets.map(({ quote, ...target }) =>
								quote && text.includes(quote) ? { ...target, quote } : target) :
								[{ id: `${row.segmentId}/retained`, description: "保留当前时间线的画面区间", level: "must", tags: [] }] };
					});
				}
				run.prepared = { ...value, skills: [...run.manuscript.skills, ...value.skills] };
				await persist(); return { skills: value.skills, segments: value.segments.map(({ id, text, targets }) => ({ id, text, targets })) };
			}
			case "narration_voices": return productionVoices(signal);
			case "narration_generate": return generateNarration(args, signal);
			case "narration_align": return alignNarration(signal);
			case "task_search_clue": {
				const messages = await workerMessagesForOperation(context);
				const supplement = messages.find(item => item.id === args.messageRef);
				const terms = args.terms;
				const targetId = typeof args.targetId === "string" ? args.targetId : track.gap?.targetId ??
					(segment?.targets.length === 1 ? segment.targets[0].id : undefined);
				if (!supplement || !segment || !targetId || !run.prepared || track.pending || track.finalizing || track.decision ||
					!Array.isArray(terms) || !terms.length || terms.length > 8 ||
					terms.some(term => typeof term !== "string" || !term.trim() || term.length > 100))
					throw new Error("需要实际补充消息、检索线索和未写入的当前目标。");
				const turn: NonNullable<RunOptions["continuation"]> = {
					messageId: supplement.messageId, rawText: supplement.text, intent: "script_generate", action: "add_search_clue", terms,
					checkpoint: { projectId, projectName: "", taskId, productionId, operationId, messageId: supplement.messageId,
						stage: "search", reason: supplement.scope, copyRevision: run.copyRevision, written: track.writes.length,
						segmentId: typeof args.segmentId === "string" ? args.segmentId : segment.id,
						targetId, criteriaRevision: segment.criteriaRevision },
				};
				const revised = supplementTarget(segment, turn);
				if (revised !== segment) {
					run.prepared.segments = run.prepared.segments.map(row => row.id === revised.id ? revised : row);
					run.selections = run.selections?.filter(row => row.segmentId !== segment.id);
					run.conversationTurns = [...(run.conversationTurns ?? []), turn];
					track.repair = undefined;
					track.gap = undefined;
					run.workbenchWait = undefined;
					await persist();
				}
				await markWorkerMessageApplied(supplement.executionId, supplement.id);
				return { messageRef: supplement.id, segmentId: revised.id, criteriaRevision: revised.criteriaRevision };
			}
			case "select_semantic_segment":
				if (!segment) throw new Error("当前没有待查片的段落。");
				if (args.segmentId && args.segmentId !== segment.id) throw new Error("指定段落与当前查片目标不符。");
				if (track.pending) return { pendingOperation: track.pending.operationId };
				return search(args.ifGapSearchSegmentId, signal);
			case "task_segment_update":
				if (!track.decision || !segment) throw new Error("当前没有已确认的段落变更。");
				if (args.segmentId && args.segmentId !== segment.id) throw new Error("指定段落与已确认的变更不符。");
				return editGap();
			case "timeline_write_segment": {
				const prior = args.segmentId && track.writes.find(write => write.segmentId === args.segmentId);
				if (prior) return prior;
				if (!segment || args.segmentId && args.segmentId !== segment.id) throw new Error("指定段落与当前写入目标不符。");
				if (!track.pending && !selection()) throw new Error("当前段落还没有选中的画面。");
				const pictures = (track.pending?.arrangement.segments.at(-1)?.selection ?? selection())?.pictures;
				if (Array.isArray(args.pictureIds) && (args.pictureIds.length !== pictures?.length ||
					args.pictureIds.some((id, i) => id !== pictures[i].id))) throw new Error("请求采用区间与当前选片结果不一致。");
				return writeSegment();
			}
			case "timeline_save":
				if (args.sceneId && args.sceneId !== sceneId) throw new Error("指定场景与当前制作工作轨不符。");
				return save();
			default: throw new Error("工具不在当前任务的可用范围。");
		}
	}
	bindAiOperation({ signal, operationId });
	const initialStage = stage();
	const callsBeforeRun = track.calls?.length ?? 0;
	run.executor = "pi";
	await persist();
	const result = await runPiWorkbench({
		kind: "production", context, initialStage, resuming,
		history: { sourceMessageId: run.sourceUserMessageId, goal: run.instruction.slice(0, 500) },
		onAccepted: () => status("制作任务已开始执行。"), message: JSON.stringify({
			userRequest: run.originalMessage ?? run.instruction, scopedRequest: run.instruction, sourceUserMessageId: run.sourceUserMessageId, conversationTurn: continuation, projectMemory, facts: facts(),
		}), signal, execute: async (command, toolSignal = signal): Promise<PiWorkbenchReply> => {
			await verify();
			const before = stage();
			if (!outcome && await shouldApplySlots()) outcome = slotCheckpoint;
			if (outcome?.slotChangeRequested) return { status: "waiting", value: outcome.text };
			const available = eligibleProductionTools();
			const started = Date.now();
			const target = current()?.id;
			let reply: PiWorkbenchReply;
			try {
				bindAiOperation({ signal: toolSignal, operationId });
				bindModelLog(toolSignal, logScope);
				const value = await action(command, toolSignal);
				await verify();
				if (outcome?.semanticWaiting && !run.workbenchWait) outcome = undefined;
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
	// A lost acknowledgement can follow a completed native save. Reconcile that operation before offering recovery.
	if ((track.finalizing || track.verifiedVersion) && !outcome?.semanticCard && run.arrangement) {
		status("正在核对是否写入，读取原操作的时间轴和版本。");
		const scene = await readWorkTrack(binding);
		if (scene?.tracks.main.adSemanticGeneration?.operationId === finalOperationId) {
			const receipt = readSemanticTimeline({ scene, arrangement:run.arrangement, operationId:finalOperationId, assets:editor.media.getAssets() });
			const identity = { ...run, operationId:finalOperationId, arrangement:run.arrangement };
			const card = await readSemanticPublication(identity) ?? await publishSemanticVersion({ run:identity, sourceOperationId: run.operationId, attempt,
				sourceVersionNumber:correction?.baselineVersion || run.regeneration?.sourceVersion, revision:receipt.revision,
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
