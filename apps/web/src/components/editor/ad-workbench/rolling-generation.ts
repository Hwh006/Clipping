import { aiRequestHeaders } from "@/lib/ad-runtime/ai-settings-client";
import { executeCurrent, reflectCurrent } from "@/lib/ad-runtime/rolling-client";
import { readWorkTrack, writeWorkTrack } from "@/lib/ad-timeline/production-track";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { resolveSemanticNarration } from "@/lib/ad-timeline/semantic-narration";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { completedCuts, currentAudioWindow, currentPictureScope, replacementExclusions, type CurrentPlan, type PlanInput } from "../../../../../../rust/ad-script/rolling-plan";
import { advance, confirmWrite, prepareCurrentCut, proposalView, reportProgress, resumeWorkflow, retainedCut,
	RollingWait, taskTimeout, toolTimeout } from "../../../../../../rust/ad-script/rolling-workflow";
import { chargeEditorialRound, type CurrentInput, type RollingSession } from "../../../../../../rust/ad-script/rolling-agent";
import { mergeProjectAssetScope } from "../../../../../../rust/ad-script/project-slots";
import { durationConflict, remainingOutputWindows } from "../../../../../../rust/ad-script/duration-constraint";
import { countSubtitleCharacters, type SegmentSelection, type SemanticSegment } from "../../../../../../rust/ad-script/semantic-cut";
import { semanticTargetCueWindows } from "../../../../../../rust/ad-script/semantic-timeline";
import { workPublicationId } from "../../../../../../rust/ad-script/production-track";
import { requireWriteRetry } from "../../../../../../rust/ad-script/rolling-adjustment";
import { requestsSemanticCutInstruction } from "../../../../../../rust/ad-script/semantic-request";
import { canonical } from "../../../../../../rust/ad-script/tool-registry";
import { PiAttemptError, type PiExecutionAttempt } from "../../../../../../rust/ad-script/pi-recovery";
import type { RunOptions } from "./semantic-run";
import { delivered, semanticCall } from "./semantic-io";
import { publishSemanticVersion, type SemanticRun } from "./semantic-ledger";
import { recognizeNarration } from "./production-narration";
import { saveRollingRun } from "./rolling-checkpoint";
import { readProductionSlotChange } from "./production-slot-change";
import { api } from "../ad-library/client";

async function planCurrent({ input, signal }: { input: PlanInput; signal: AbortSignal }): Promise<CurrentPlan> {
	const response = await fetch("/api/ad-runtime/plan", {
		method: "POST", body: JSON.stringify(input), signal, headers: await aiRequestHeaders(signal),
	});
	const value = await response.json();
	if (!response.ok) throw new Error(value.error ?? "当前段规划失败。");
	return value;
}

type AudioWrite = Pick<Parameters<typeof writeWorkTrack>[0], "generatedNarration">["generatedNarration"];

export async function generateRolling({
	run, editor, signal, status, attempt, continuation, gapDecision, answer, restart, retryWrite, verify,
	useExistingNarration, prepareVoice, audioWrite, visualMemory, startedAt,
}: RunOptions & {
	attempt: PiExecutionAttempt;
	verify: () => Promise<void>;
	prepareVoice: () => Promise<string | undefined>;
	audioWrite: (final?: boolean) => Promise<AudioWrite>;
	useExistingNarration: boolean;
	visualMemory?: unknown;
	startedAt: number;
}) {
	const { projectId, sceneId, taskId, skuId, productId, operationId } = run;
	const binding = { editor, projectId, sceneId };
	const mediaTaskId = run.mediaTaskId ?? taskId;
	const publication = workPublicationId(run);
	const authorizedRetry = retryWrite === true && !!run.rolling?.core.retry;
	const track = run.track!;
	const latest = () => track.writes.at(-1);
	const baseline = () => latest()?.revision ?? "empty";
	const clock = restart && run.rolling?.core.wait?.kind === "timeout" ? 0 : run.rolling?.elapsedMs ?? 0;
	const persist = () => {
		if (run.rolling) run.rolling.elapsedMs = clock + Date.now() - startedAt;
		return saveRollingRun({ run, attempt });
	};
	const projectName = editor.project.getActive().metadata.name;
	const wait = async ({ reason, detail }: Pick<NonNullable<SemanticRun["workbenchWait"]>, "reason" | "detail">) => {
		const segment = run.rolling?.current?.segment;
		if (run.rolling && !["waiting", "completed"].includes(run.rolling.core.phase))
			advance(run.rolling, { type: "pause", reason: detail, kind: reason === "duration" || reason === "authorization" ? "user" : "blocked" });
		run.workbenchWait = { reason, detail, segments: segment ? [segment.id] : [] };
		await persist();
		return { text: "「" + projectName + "」" + detail, semanticWaiting: true as const,
			semanticGap: track.gap, semanticDurationChoice: reason === "duration", semanticApproval: reason === "authorization" };
	};
	try {
		await verify();
		if (!run.manuscript) {
			const manuscript = await semanticCall<NonNullable<SemanticRun["manuscript"]>>({
				signal, input: { action: "manuscript", projectId, taskId, productId, skuId,
					copyRevision: run.copyRevision, criteriaRevision: run.copyRevision, request: run.request },
			});
			if (run.request.mode === "adopt" && manuscript.copy.text !== run.request.copy.text)
				throw new Error("采用稿与用户提供的原文不一致。");
			run.manuscript = manuscript;
		}
		const { copy, skills } = run.manuscript;
		const reply = answer ?? gapDecision?.text ?? (gapDecision?.visual && JSON.stringify(gapDecision.visual)) ??
			(continuation && continuation.action !== "resume" ? continuation.rawText : undefined);
		if (run.rolling?.core.wait?.kind === "missing" && !reply)
			return wait({ reason: "footage", detail: run.rolling.core.wait.reason });
		const cp = run.rolling = resumeWorkflow(run.rolling, {
			projectId, taskId, runId: operationId, sceneId, attempt: attempt.sequence,
			mode: "generate", manuscript: copy.text, copyRevision: copy.revision,
		}, reply, restart);
		if (continuation && !run.conversationTurns?.some(t => t.messageId === continuation.messageId)) {
			const target = continuation.checkpoint;
			if (target.taskId !== taskId || target.projectId !== projectId || target.operationId !== operationId ||
				target.segmentId && target.segmentId !== cp.current?.segment.id)
				throw new Error("此答复指向的任务或当前段已改变。");
			run.conversationTurns = [...(run.conversationTurns ?? []), continuation];
		}
		if (gapDecision && cp.current) {
			if (gapDecision.segmentId !== cp.current.segment.id || gapDecision.criteriaRevision !== cp.current.segment.criteriaRevision)
				throw new Error("答复对应的缺口修订已过期。");
			if (gapDecision.type === "skip") throw new RollingWait("missing", "必需画面仍有缺口。请补充素材或明确新的画面要求。");
			cp.replan = reply;
		}
		run.workbenchWait = undefined;
		track.gap = undefined;
		const checkpoint = async (state: RollingSession) => {
			await verify();
			cp.session = state;
			await persist();
		};
		const actual = async () => {
			const scene = await readWorkTrack(binding);
			if (!scene && !latest()) return [];
			if (!scene || !track.arrangement || !latest() || timelineRevision(scene.tracks) !== baseline())
				throw new Error("工作轨修订冲突，期望 " + baseline() + "，实际 " + (scene ? timelineRevision(scene.tracks) : "empty"));
			return readSemanticTimeline({ scene, arrangement: track.arrangement,
				operationId: latest()!.operationId, assets: editor.media.getAssets() }).segmentElements
				.map(({ segmentId, pictures }) => ({ segmentId, pictures: pictures.map(({ source, timeline }) => ({
					assetId: source.assetId, publishedRunId: source.publishedRunId, timeline,
				})) }));
		};
		const settle = async ({ scene, receipt }: Awaited<ReturnType<typeof writeWorkTrack>>) => {
			await verify();
			const intent = cp.core.pending!;
			if (intent.final) {
				const card = await publishSemanticVersion({ sourceOperationId: operationId,
					run: { ...run, operationId: publication, arrangement: run.arrangement! },
					sourceVersionNumber: run.regeneration?.sourceVersion, attempt, revision: receipt.revision,
					snapshot: { scene, settings: receipt.generation.settings }, segmentElements: receipt.segmentElements });
				track.verifiedVersion = card.number;
				track.finalizing = false;
				confirmWrite(cp, receipt.revision);
				await persist();
				return delivered({ projectId, card });
			}
			const pending = track.pending!;
			if (!pending || pending.operationId !== intent.operationId) throw new Error("写入意图与当前工作轨不匹配。");
			confirmWrite(cp, receipt.revision);
			track.writes.push({ segmentId: pending.segmentId, operationId: pending.operationId, revision: receipt.revision });
			track.arrangement = pending.arrangement;
			track.pending = undefined;
			await persist();
		};
		if (cp.core.pending) {
			const intent = cp.core.pending;
			const scene = await readWorkTrack(binding);
			if (scene?.tracks.main.adSemanticGeneration?.operationId === intent.operationId) {
				const arrangement = intent.final ? run.arrangement : track.pending?.arrangement;
				if (!arrangement) throw new Error("缺少原始写入内容，不能确认操作。");
				const result = await settle({ scene, receipt: readSemanticTimeline({ scene, arrangement,
					operationId: intent.operationId, assets: editor.media.getAssets() }) });
				if (result) return result;
			} else {
				await actual();
				advance(cp, { type: "receipt", operationId: intent.operationId, fingerprint: intent.fingerprint, result: "absent" });
				await persist();
			}
		}
		requireWriteRetry(cp.core, authorizedRetry);
		await persist();
		const voiceWait = await prepareVoice();
		if (voiceWait) return wait({ reason: "narration", detail: voiceWait });
		const voice = await audioWrite();
		if (cp.audio && cp.audio.assetId !== voice?.asset.id) throw new Error("配音版本已变化，请核对配音定位。");
		const narration = () => {
			if (!useExistingNarration) return;
			// Resolve the imported track against the full manuscript once per check, independent of rolling cut points.
			const full: SemanticSegment = { id: "narration", text: copy.text, range: { start: 0, end: copy.text.length },
				criteriaRevision: copy.revision, meaning: "配音定位", targets: [{ id: "audio", level: "must", tags: [], description: "口播字幕" }] };
			const result = resolveSemanticNarration({ editor, copy, segments: [full], source: run.narrationSource });
			if (result.status === "waiting") throw new Error(result.reason);
			if (run.narrationFingerprint && result.fingerprint !== run.narrationFingerprint)
				throw new Error("已定位的配音或字幕时码已更改，请核对原版本。");
			run.narrationSource = result.source;
			run.narrationFingerprint = result.fingerprint;
			return result;
		};
		const imported = narration();
		const locate = async ({ plan, startSec }: { plan: CurrentPlan; startSec: number }) => {
			if (imported) return currentAudioWindow(copy.text, plan, startSec, imported.audioAlignment[0]);
			if (!voice || run.generatedNarration?.continueWithoutAlignment) return;
			const { file, duration: durationSec, id: assetId } = voice.asset;
			if (!durationSec) throw new Error("已保存的配音缺少有效时长。");
			for (let round = 0; ; round++) {
				const recognition = AbortSignal.any([signal, AbortSignal.timeout(toolTimeout)]);
				try {
					let source = cp.audio;
					if (!source || round) {
						status(round ? "正在重新核对当前段口播定位…" : "正在识别整稿配音并定位原文字级时码…");
						source = { words: await recognizeNarration({ wav: file, signal: recognition }), durationSec, assetId };
						recognition.throwIfAborted();
					}
					const audio = currentAudioWindow(copy.text, plan, startSec, source);
					cp.audio = source;
					return audio;
				} catch (error) {
					recognition.throwIfAborted();
					if (round || cp.core.phase !== "executing") throw error;
				}
			}
		};
		const verifyWrite = async () => { await verify(); narration(); };
		const grant = mergeProjectAssetScope(run.projectSlots?.assetScope, run.taskAssetScope);
		if (grant.blocked) throw new Error("项目与任务授权范围内没有可用原片。");
		const matched = await api.command<{ taskId: string; status: string; targetSkuId?: string }>({
			projectId, name: "lookup_product", input: { taskId: mediaTaskId, productId, skuId }, signal,
		});
		if (matched.taskId !== mediaTaskId || matched.targetSkuId !== skuId || matched.status !== "resolved")
			throw new Error("查片任务与当前商品规格不符。");
		const instruction = run.instruction.replaceAll(copy.text, "【采用稿】");
		while (true) {
			await verify();
			if (clock + Date.now() - startedAt >= taskTimeout) throw new RollingWait("timeout", "任务活动时间已达到 30 分钟。");
			if (run.productionId && !track.pending && !track.finalizing && await readProductionSlotChange(run)) {
				await persist();
				return { text: "正在核对已确认的项目设置。", semanticWaiting: true, slotChangeRequested: true };
			}
			const previous = track.arrangement?.segments ?? [];
			const startSec = previous.at(-1)?.timeline.endSec ?? 0;
			if (cp.core.phase === "finalizing") {
				if (!track.arrangement || track.arrangement.copy.text !== copy.text) throw new Error("工作轨尚未完整覆盖采用稿。");
				const generatedNarration = await audioWrite(true);
				const conflict = durationConflict([{ duration: Math.max(startSec, imported?.endSec ?? 0,
					generatedNarration?.asset.duration ?? 0) }], run.durationConstraint);
				if (conflict) return wait({ reason: "duration", detail: conflict });
				await actual();
				run.arrangement = track.arrangement;
				advance(cp, { type: "finalize", operationId: publication, baseline: baseline() });
				track.finalizing = true;
				await persist();
				const written = await writeWorkTrack({ binding, arrangement: track.arrangement, previous: latest(), signal,
					operationId: publication, verify: verifyWrite, final: true, generatedNarration, audioTracks: imported?.audioTracks });
				const result = await settle(written);
				if (!result) throw new Error("最终保存回执尚未核实。");
				return result;
			}
			const timeline = await actual();
			const cards = run.regeneration?.pictureScope;
			const pictureScope = currentPictureScope(cards, cp.core.cursor);
			if (cp.core.phase === "planning" || cp.replan) {
				const cursor = cp.core.cursor;
				const segmentId = cp.current?.segment.id ?? pictureScope?.segmentId ??
					(pictureScope ? "regenerate-" : "s-") + (previous.length + 1);
				status("正在结合全文和已写时间线规划第 " + (previous.length + 1) + " 段…");
				cp.session = chargeEditorialRound(cp.session);
				await persist();
				const planned = await planCurrent({ signal, input: { projectId, taskId, segmentId, cursor, copy, instruction, pictureScope,
					revision: (cp.core.plan?.revision ?? 0) + 1, completed: completedCuts(previous),
					feedback: cp.replan ?? cp.feedback, constraints: {
						visualMemory, duration: run.durationConstraint,
						importedCaptionRanges: imported?.audioAlignment[0].subtitles.map(c => c.range),
					} } });
				await verify();
				const { segment } = planned;
				advance(cp, { type: "plan", segmentId, text: segment.text, range: segment.range, detail: planned, reason: cp.replan });
				cp.current = planned;
				cp.replan = undefined;
				cp.preview = undefined;
				run.prepared = { copy, skills, segments: [...previous, segment] };
				await persist();
			}
			const plan = cp.current!;
			const segment = plan.segment;
			let audio: Awaited<ReturnType<typeof locate>>;
			try {
				audio = await locate({ plan, startSec });
			} catch (error) {
				if (signal.aborted || error instanceof DOMException && error.name === "TimeoutError") throw error;
				const issue = "配音定位未完成。" + (error instanceof Error ? error.message : String(error));
				if (cp.core.phase === "executing") cp.replan = issue;
				return wait({ reason: "narration", detail: issue });
			}
			const exact = run.durationConstraint?.kind === "exact" && !audio
				? remainingOutputWindows([{ id: segment.id, weight: countSubtitleCharacters(segment.text) },
					...(segment.range.end === copy.text.length ? [] : [{ id: "rest", weight: countSubtitleCharacters(copy.text.slice(segment.range.end)) }])],
					startSec, run.durationConstraint.seconds).get(segment.id) : undefined;
			if (!audio && run.durationConstraint?.kind === "exact" && !exact)
				return wait({ reason: "duration", detail: "已写段后没有足够的剩余时长。" });
			const window = audio?.timeline ?? exact;
			const common: CurrentInput = {
				projectId, taskId, mediaTaskId, skuId, runId: operationId, mode: "generate", attempt: attempt.sequence,
				planId: cp.core.plan!.id, revision: cp.core.plan!.revision, segment, copyRevision: copy.revision,
				instruction, state: cp.session, feedback: cp.feedback, timeline, visualMemory,
				cues: audio && semanticTargetCueWindows(segment, audio.subtitles).map(({ targetId, startSec, endSec }) => ({
					targetId, startSec: startSec - audio.timeline.startSec, endSec: endSec - audio.timeline.startSec,
				})),
				allowedAssetIds: grant.allowedAssetIds, excludedAssetIds: replacementExclusions(cards, segment.range, grant.excludedAssetIds),
				window: window ? { ...window, basis: audio ? "audio-aligned" : "exact", requireFullCoverage: true }
					: { startSec, endSec: startSec + segment.estimatedSeconds!, basis: "estimated" },
			};
			const patch = () => ({ segment: cp.preview!.segments.at(-1), grant, duration: run.durationConstraint, visualMemory,
				narration: run.narrationFingerprint ?? cp.audio?.assetId, mediaTaskId });
			if (cp.core.phase === "executing") {
				status("正在查证当前段的画面与剪点…");
				let picked: SegmentSelection;
				if (pictureScope && !pictureScope.replace) {
					picked = retainedCut(common, run.regeneration?.preservedPictures[segment.id], window);
				} else {
					const execution = await executeCurrent({ input: common, signal, checkpoint });
					await verify();
					reportProgress(cp, execution);
					if (execution.status !== "proposed") { await persist(); continue; }
					picked = execution.selection;
				}
				if (picked.projectId !== projectId || picked.taskId !== taskId) throw new Error("选片回执归属错误。");
				try {
					cp.preview = prepareCurrentCut(copy, plan, picked, track.arrangement, audio, run.mediaTaskId);
				} catch (error) {
					cp.feedback = error instanceof Error ? error.message : String(error);
					await persist();
					if (pictureScope && !pictureScope.replace) throw error;
					continue;
				}
				advance(cp, { type: "submit", baseline: baseline(), patch: patch() });
				await persist();
				continue;
			}
			const proposal = cp.core.proposal!;
			if (canonical(proposal.patch) !== canonical(patch())) {
				const reason = "有效要求、时间窗或素材授权已变化，请重新核对当前段。";
				advance(cp, { type: "withdraw", reason });
				track.pending = undefined;
				cp.preview = undefined;
				cp.replan = reason;
				await persist();
				continue;
			}
			const arrangement = cp.preview!;
			const row = arrangement.segments.at(-1)!;
			if (cp.core.phase === "reflecting") {
				status("主 Agent 正在核对实际剪入画面、原片上下文和前序素材…");
				const result = await reflectCurrent({ signal, checkpoint, input: {
					...common, proposal: proposalView(row), fingerprint: proposal.fingerprint, selection: row.selection, timeline,
				} });
				await verify();
				reportProgress(cp, result);
				if (result.status === "failed" && run.regeneration?.preservedPictures[segment.id])
					throw new RollingWait("blocked", result.detail + "。保留区间未获授权替换。");
				await persist();
				continue;
			}
			if (cp.core.phase !== "ready") throw new Error("待核对剪辑阶段：" + cp.core.phase);
			const approval = run.generationApproval;
			if (!run.productionId && !requestsSemanticCutInstruction(run.instruction, run.sourceUserMessageId ? run.originalMessage : undefined) &&
				!(approval?.sceneId === sceneId && approval.copyRevision === copy.revision && approval.arrangementRevision === arrangement.revision))
				return wait({ reason: "authorization", detail: "已核对当前段。请确认按采用稿逐段写入当前时间线，并保存为本项目的视频版本。" });
			const writeId = cp.core.retry?.operationId ?? publication + "/segment/" + segment.id + "/" + proposal.fingerprint;
			advance(cp, { type: "write", actor: "main", operationId: writeId, fingerprint: proposal.fingerprint,
				baseline: baseline(), patch: patch() });
			track.pending = { operationId: writeId, segmentId: segment.id, arrangement };
			run.selections = arrangement.segments.map(row => row.selection);
			if (audio && run.generatedNarration) run.generatedNarration.alignment = [
				...(run.generatedNarration.alignment ?? []).filter(a => a.segmentId !== segment.id), audio,
			];
			await persist();
			status("正在写入当前段并核对时间线…");
			await settle(await writeWorkTrack({ binding, previous: latest(), operationId: writeId, arrangement,
				verify: verifyWrite, signal, generatedNarration: voice, audioTracks: imported?.audioTracks,
				initialAudioTracks: run.regeneration?.initialAudioTracks, retainedElements: run.regeneration?.retainedElements }));
		}
	} catch (error) {
		if (error instanceof PiAttemptError) throw error;
		const cp = run.rolling;
		const timeout = signal.reason?.name === "TimeoutError" || error instanceof DOMException && error.name === "TimeoutError";
		const message = timeout ? "任务或工具已超时，请确认是否重新开始当前任务。" : signal.aborted ?
			"任务已暂停，可继续原进度。" : error instanceof Error ? error.message : String(error);
		const kind = timeout ? "timeout" : signal.aborted ? "user" : error instanceof RollingWait ? error.kind :
			message.includes("额度耗尽") ? "budget" : "blocked";
		if (cp && cp.core.phase !== "waiting" && cp.core.phase !== "completed") advance(cp, { type: "pause", reason: message, kind });
		if (kind === "missing" && cp?.current) track.gap = { segmentId: cp.current.segment.id,
			criteriaRevision: cp.current.segment.criteriaRevision, targetId: error instanceof RollingWait ? error.targetId : undefined,
			canSkip: false, reason: message };
		return wait({ reason: kind === "missing" ? "footage" : message.includes("配音") ? "narration" : "index-or-frames", detail: message });
	}
}
