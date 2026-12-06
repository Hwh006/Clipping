import { EditorCore } from "@/core";
import { appendRunEvent } from "@/lib/ad-runtime/events";
import { bindModelLog } from "@/lib/ad-runtime/ai-settings-client";
import { issueEditorConfirmation, runEditorTool } from "@/lib/ad-runtime/host";
import {
	generateSemanticTimeline,
	readSemanticTimeline,
} from "@/lib/ad-timeline/semantic";
import {
	readSemanticNarrationSource,
	resolveSemanticNarration,
} from "@/lib/ad-timeline/semantic-narration";
import { storageService } from "@/services/storage/service";
import {
	assembleSemanticTimeline,
	estimateSemanticSegmentSeconds,
	semanticTargetCueWindows,
	SemanticTimelineError,
	type SemanticCaptionPlan,
} from "../../../../../../rust/ad-script/semantic-timeline";
import {
	SEMANTIC_CUT_FORMAT,
	countSubtitleCharacters,
	usedSemanticSources,
	validateSegmentSelection,
	type SegmentSelection,
} from "../../../../../../rust/ad-script/semantic-cut";
import { semanticCreationClosed } from "../../../../../../rust/ad-script/semantic-availability";
import { requestsExistingNarration, requestsSemanticCutInstruction } from "../../../../../../rust/ad-script/semantic-request";
import { api } from "../ad-library/client";
import { readProductionContext } from "./production-context";
import { assertPiAttemptActive, claimPiAttempt, finishPiAttempt, pausePiAttempt, type PiExecutionAttempt } from "./pi-recovery";
import { runPiProduction, type ProductionGate } from "./pi-production-driver";
import {
	storyboardRequestForRun,
	publishSemanticVersion,
	readSemanticPublication,
	readSemanticRun,
	saveSemanticRun,
	type SemanticCard,
	type SemanticRun,
} from "./semantic-ledger";

import { executeWorkTrack } from "./work-track-run";
import { applyProductionSlotChange, readProductionSlotChange } from "./production-slot-change";
import { productionMemoryWait, readProductionMemoryAnswer } from "./production-memory-conflict";
import { delivered, isSemanticCreationEnabled, piSelectSegment, semanticCall } from "./semantic-io";
export { delivered, isSemanticCreationEnabled, piSelectSegment, semanticCall } from "./semantic-io";

import { workPublicationId, type UndoSkip } from "../../../../../../rust/ad-script/production-track";

export type RunOptions = {
	undoSkip?: UndoSkip;
	adoptDraft?: import("../../../../../../rust/ad-script/task-manuscript").AdoptTaskDraft;
	run: SemanticRun;
	editor: EditorCore;
	signal: AbortSignal;
	status: (message: string) => void;
	approvalEventId?: string;
	relaxDuration?: boolean;
	gapDecision?: import("../../../../../../rust/ad-script/production-track").GapDecision;
	continuation?: import("../../../../../../rust/ad-script/task-continuation").ContinuationTurn;
	resuming?: boolean;
	attempt?: PiExecutionAttempt;
};
export async function executeSemanticRun(options: RunOptions) {
	const outcome = await executeSemanticAttempt(options);
	if ("slotChangeRequested" in outcome && outcome.slotChangeRequested)
		return executeSemanticAttempt({ ...options, undoSkip: undefined, adoptDraft: undefined,
			approvalEventId: undefined, gapDecision: undefined, continuation: undefined, resuming: true });
	return outcome;
}

async function refreshTaskMemoryConflict(run: SemanticRun) {
	if (!run.productionId) return;
	const stored = await readSemanticRun(run);
	if (!stored?.memoryConflict || stored.taskId !== run.taskId || stored.productionId !== run.productionId) return;
	run.memoryConflict = stored.memoryConflict;
	run.memoryConflictHistory = stored.memoryConflictHistory;
	if (stored.workbenchWait?.reason === "memory-conflict") run.workbenchWait = stored.workbenchWait;
}

async function executeSemanticAttempt(options: RunOptions) {
	const { run } = options;
	await refreshTaskMemoryConflict(run);
	if (run.memoryConflict && !run.memoryConflict.answer && !await readProductionMemoryAnswer(run, run.memoryConflict))
		return productionMemoryWait(run.memoryConflict);
	const change = options.undoSkip ?? options.adoptDraft;
	const earlier = change && (options.undoSkip ? run.track?.skipRestorations : run.track?.manuscriptAdoptions)?.find(row => row.userMessageId === change.userMessageId);
	if (earlier && run.track?.latestChangeId && earlier.userMessageId !== run.track.latestChangeId) {
		const result = await readSemanticPublication({...run, operationId: `${run.operationId}/${options.undoSkip ? "restore" : "manuscript"}/${earlier.userMessageId}`});
		return result ? delivered({projectId:run.projectId,card:result}) : {text:"已核对此次变更记录，制作任务随后已采用更新的决定。", semanticTaskId:run.taskId};
	}
	const saved = await readSemanticPublication({ ...run, operationId: workPublicationId(run) });
	const pendingMemory = run.memoryConflict && !run.memoryConflict.answer;
	const pendingSlots = run.productionId && await readProductionSlotChange(run);
	if (!pendingMemory && saved && pendingSlots && pendingSlots.mode === "remaining")
		return { text: "原任务已保存。应用新槽位需要另存新版本。", semanticWaiting: true };
	if (!pendingMemory && saved && !pendingSlots && (!options.undoSkip || run.track?.latestChangeId === options.undoSkip.userMessageId) && (!options.adoptDraft || run.track?.latestChangeId === options.adoptDraft.userMessageId)) return delivered({ projectId: run.projectId, card: saved });
	const attempt = run.productionId ? await claimPiAttempt({
		projectId: run.projectId, productionId: run.productionId, runId: run.operationId,
		ownerId: crypto.randomUUID(), mode: options.undoSkip || options.adoptDraft || saved && (pendingSlots || pendingMemory) ? "correct" :
			options.resuming || pendingSlots || pendingMemory ? "resume" : "start",
	}) : undefined;
	try {
		const outcome = await EditorCore.withProject(options.editor, run.projectId, (editor) =>
			executeAdmittedSemanticRun({ ...options, editor, attempt }));
		if (attempt) {
			await assertPiAttemptActive({ attempt });
			if ("semanticWaiting" in outcome && outcome.semanticWaiting) await pausePiAttempt(attempt);
			else await finishPiAttempt(attempt);
		}
		return outcome;
	} catch (error) {
		if (attempt) await pausePiAttempt(attempt);
		throw error;
	}
}

async function executeAdmittedSemanticRun(options: RunOptions) {
	const { run, signal, approvalEventId, relaxDuration, attempt } = options;
	await refreshTaskMemoryConflict(run);
	if (run.memoryConflict && !run.memoryConflict.answer) {
		const confirmation = await readProductionMemoryAnswer(run, run.memoryConflict);
		if (!confirmation) return productionMemoryWait(run.memoryConflict);
		signal.throwIfAborted();
		run.memoryConflict = { ...run.memoryConflict, answer: confirmation.answer };
		if (run.workbenchWait?.reason === "memory-conflict") run.workbenchWait = undefined;
		const memoryRef = confirmation.answer.memoryRef;
		run.memoryRefs = (run.memoryRefs ?? []).filter(ref => ref.id !== memoryRef.id);
		if (confirmation.current.status === "effective") run.memoryRefs.push(memoryRef);
		if (run.track && confirmation.answer.decision !== "task_exception") {
			const retained = new Set([...run.track.writes, ...run.track.skips].map(row => row.segmentId));
			if (run.track.pending) retained.add(run.track.pending.segmentId);
			run.selections = run.selections?.filter(selection => retained.has(selection.segmentId));
			if (run.track.repair && !retained.has(run.track.repair.segmentId)) run.track.repair = undefined;
		}
		await saveSemanticRun(run, attempt);
	}
	let card = await readSemanticPublication({ ...run, operationId: workPublicationId(run) });
	const slots = run.productionId && !options.undoSkip && !options.adoptDraft && !options.continuation && await readProductionSlotChange(run);
	if (slots) {
		try {
			if (await applyProductionSlotChange(run, slots, options.editor, card?.number)) {
				await saveSemanticRun(run, attempt);
				card = undefined;
			}
		} catch (error) {
			run.rejectedSlotChangeId = slots.id;
			await saveSemanticRun(run, attempt);
			return { semanticWaiting: true, text: error instanceof Error ? error.message : String(error) };
		}
	}
	if (card && !options.undoSkip && !options.adoptDraft) return delivered({ projectId: run.projectId, card });
	if (relaxDuration) {
		if (run.workbenchWait?.reason !== "duration")
			throw new Error("当前任务没有等待确认的时长取舍。");
		run.durationConstraint = undefined;
		run.workbenchWait = undefined;
		run.durationReleaseMessageId = options.continuation?.messageId;
		await saveSemanticRun(run, attempt);
	}
	if (approvalEventId) {
		if (run.workbenchWait?.reason !== "authorization" || (!run.arrangement && !run.track) || !run.prepared)
			throw new Error("找不到可确认的生成方案，请重新核对任务。");
		run.generationApproval = {
			eventId: approvalEventId, sceneId: run.sceneId, copyRevision: run.prepared.copy.revision,
			arrangementRevision: run.arrangement?.revision ?? run.copyRevision,
		};
		run.workbenchWait = undefined;
		await saveSemanticRun(run, attempt);
	}
	if (run.productionId && (options.adoptDraft || run.track || (!run.executor && !run.arrangement && !run.prepared)))
		return executeWorkTrack(options);
	if (run.productionId && run.executor !== "semantic") {
		const outcome = await runPiProduction({
			onQueued: options.status,
			context: {
				projectId: run.projectId, conversationId: run.chatId, productionId: run.productionId,
				taskId: run.taskId, runId: run.operationId,
				sequence: attempt?.sequence, ownerId: attempt?.ownerId,
			},
			resuming: run.executor === "pi",
			initialStage: run.arrangement ? "generate" : run.prepared ? "selection" : run.manuscript ? "analysis" : "manuscript",
			message: run.originalMessage ?? run.instruction,
			signal,
			readContext: () => readProductionContext({
				projectId: run.projectId, conversationId: run.chatId, productionId: run.productionId,
				taskId: run.taskId, skuId: run.skuId, signal,
			}),
			process: async (gate, activeSignal) => {
				run.executor = "pi";
				await saveSemanticRun(run, attempt);
				return runSemanticSteps({ ...options, signal: activeSignal, gate });
			},
			validate: attempt ? () => assertPiAttemptActive({ attempt, signal }) : undefined,
		});
		if (outcome?.type === "processed") return outcome.result;
		throw new Error("制作 Agent 暂不可用。" + (outcome?.reason ?? "请检查制作入口和所选 AI 服务后继续。"));
	}
	run.executor = "semantic";
	await saveSemanticRun(run, attempt);
	return runSemanticSteps(options);
}

async function runSemanticSteps({
	run,
	editor,
	signal,
	status,
	gate,
	attempt,
}: RunOptions & { gate?: ProductionGate }) {
	const step: ProductionGate = gate ?? ((_, perform) => perform());
	const checkAttempt = async (write = false) => {
		signal.throwIfAborted();
		if (attempt) await assertPiAttemptActive({
			attempt, signal,
			...(write && { currentProjectId: () => editor.project.getActiveOrNull()?.metadata.id }),
		});
	};
	const { projectId, taskId, operationId, sceneId, skuId } = run;
	bindModelLog(signal, { projectId, taskId, runId: operationId });
	const existing = await readSemanticPublication(run);
	if (existing) return delivered({ projectId, card: existing });
	if (editor.project.getActive().metadata.id !== projectId)
		throw new Error("请先打开本次制作任务所属工程。");
	const reconcile = async () => {
		const prior = await readSemanticPublication(run);
		if (prior) return { result: "success" as const, value: prior };
		const { arrangement } = run;
		if (!arrangement) return;
		const project = (await storageService.loadProject({ id: projectId }))
			?.project;
		if (!project) throw new Error("当前工程已不可访问。");
		const scene = project.scenes.find(({ id }) => id === sceneId);
		if (!scene) return;
		const actual = readSemanticTimeline({
			scene,
			arrangement,
			operationId,
			assets: editor.media.getAssets(),
		});
		await checkAttempt();
		const value = await publishSemanticVersion({
			run: { ...run, arrangement },
			snapshot: { scene, settings: actual.generation.settings },
			revision: actual.revision,
			segmentElements: actual.segmentElements,
			attempt,
		});
		return { result: "success" as const, value };
	};
	const hasSavedScene =
		run.arrangement &&
		(await storageService.loadProject({ id: projectId }))?.project.scenes.some(
			({ id }) => id === sceneId,
		);
	const needsNarration =
		!hasSavedScene && requestsExistingNarration(run.instruction);
	const event = (summary: string) =>
		appendRunEvent({
			projectId,
			runId: operationId,
			event: { type: "tool_finished", summary },
		}).catch(() => {});
	const wait = async (reason: NonNullable<SemanticRun["workbenchWait"]>["reason"],
		detail: string, segments: string[] = []) => {
		run.workbenchWait = { reason, detail, segments };
		await saveSemanticRun(run, attempt);
		return {
			text: detail,
			semanticWaiting: true,
			semanticApproval: reason === "authorization",
			semanticDurationChoice: reason === "duration",
		};
	};
	if (!hasSavedScene) {
		if (!(await isSemanticCreationEnabled(signal)))
			throw new Error(semanticCreationClosed);
		if (needsNarration) {
			const narration = readSemanticNarrationSource({
				editor,
				source: run.narrationSource,
			});
			if (narration.source && !run.narrationSource) {
				run.narrationSource = narration.source;
				await saveSemanticRun(run, attempt);
			}
			if (narration.status === "waiting") return wait("narration", narration.reason);
		}
		const lookup = await api.command<{
			taskId: string;
			status: string;
			targetSkuId?: string;
		}>({
			projectId,
			name: "lookup_product",
			input: { taskId, productId: run.productId, skuId },
			signal,
		});
		if (
			lookup.status !== "resolved" ||
			lookup.targetSkuId !== skuId ||
			lookup.taskId !== taskId
		)
			throw new Error("查片任务与当前商品规格不符。");
	}
	if (!run.prepared) {
		const preparationInput = {
			projectId, taskId, productionRequest: storyboardRequestForRun(run),
			productId: run.productId,
			skuId,
			copyRevision: run.copyRevision,
			criteriaRevision: run.copyRevision,
		};
		if (gate) {
			if (!run.manuscript) {
				run.manuscript = await step("adopt_manuscript", async () => {
					const value = await semanticCall<NonNullable<SemanticRun["manuscript"]>>({
						input: { ...preparationInput, action: "manuscript", request: run.request }, signal,
					});
					run.manuscript = value;
					await saveSemanticRun(run, attempt);
					return value;
				}, ({ copy, skills }) => ({ revision: copy.revision, skills, length: copy.text.length }));
			}
			const adopted = run.manuscript;
			run.prepared = await step("analyze_manuscript", async () => {
				status("正在理解采用稿并划分查片段…");
				const value = await semanticCall<NonNullable<SemanticRun["prepared"]>>({
					input: { ...preparationInput, action: "analyze", copy: adopted.copy }, signal,
				});
				run.prepared = { ...value, skills: [...adopted.skills, ...value.skills] };
				await saveSemanticRun(run, attempt);
				return run.prepared;
			}, ({ copy, segments, skills }) => ({
				copyRevision: copy.revision, skills,
				segments: segments.map(({ id, targets }) => ({ id, targets: targets.length })),
			}));
		} else {
			status("正在理解采用稿并划分查片段…");
			run.prepared = await semanticCall<NonNullable<SemanticRun["prepared"]>>({
				input: { ...preparationInput, action: "prepare", request: run.request }, signal,
			});
			await saveSemanticRun(run, attempt);
		}
		await event(
			run.prepared.skills
				.map(({ name, version }) => `${name} v${version}`)
				.join("、") + `，${run.prepared.segments.length} 个查片段`,
		);
	}
	const { copy, segments } = run.prepared;
	const readNarration = () => {
		if (!needsNarration) return;
		const narration = resolveSemanticNarration({
			editor,
			copy,
			segments,
			source: run.narrationSource,
		});
		return narration;
	};
	const resolvedNarration = readNarration();
	if (resolvedNarration?.status === "waiting") return wait("narration", resolvedNarration.reason);
	const narration = resolvedNarration;
	if (
		narration &&
		run.arrangement &&
		narration.fingerprint !== run.narrationFingerprint
	)
		throw new Error("配音或字幕的时码已改变。请用当前配音重新发起文案直剪。");
	if (!run.arrangement) {
		const prior = new Map(
			(run.selections ?? []).map((selection) => [
				selection.segmentId,
				selection,
			]),
		);
		const selections: SegmentSelection[] = [];
		let endSec = 0;
		const windows = segments.map((segment, index) => {
			const estimatedSeconds = estimateSemanticSegmentSeconds(segment);
			if (!Number.isFinite(estimatedSeconds) || estimatedSeconds <= 0)
				throw new Error(`第 ${index + 1} 段缺少可用的原文估时。请核对采用稿。`);
			const window = narration?.audioAlignment[index].timeline ?? {
				startSec: endSec,
				endSec: endSec + estimatedSeconds,
				basis: "estimated",
			};
			endSec = window.endSec;
			return { window, estimatedSeconds };
		});

		type Repair = { reason: string; cues: ReturnType<typeof semanticTargetCueWindows> };
		const searchSegment = async (
			index: number,
			otherSelections: SegmentSelection[],
			repair?: Repair,
		) => {
			signal.throwIfAborted();
			const segment = segments[index];
			const { window, estimatedSeconds } = windows[index];
			status(`正在核对第 ${index + 1}/${segments.length} 段画面…`);
			type SegmentReply = {
				selection: SegmentSelection;
				skillVersion: string;
				skillFingerprint?: string;
				trace: unknown;
				mediaModel?: unknown;
				pi?: unknown;
				invalidated?: boolean;
			};
			const input = {
				taskId, skuId, copyRevision: copy.revision, manuscript: copy.text,
				segment: { ...segment, estimatedSeconds }, window, repair,
				usedSources: usedSemanticSources(otherSelections),
				contextSegments: segments.filter(({ id }) => segment.contextSegmentIds?.includes(id)),
			};
			const reply = gate
				? await piSelectSegment<SegmentReply>({ projectId, input, signal, expectedSkillFingerprint: run.n4SkillFingerprint })
				: await api.command<SegmentReply>({ projectId, name: "select_semantic_segment", signal, input });
			if (gate && !reply.skillFingerprint)
				throw new Error("N4 未交付可核对的规则指纹。");
			if (reply.skillFingerprint) run.n4SkillFingerprint = reply.skillFingerprint;
			if (run.n4SkillVersion && run.n4SkillVersion !== reply.skillVersion)
				throw new Error("查片期间 N4 版本已变化，请按新版规则开始一次新操作。");
			run.n4SkillVersion = reply.skillVersion;
			validateSegmentSelection(
				reply.selection,
				{ projectId, taskId, copy },
				segment,
			);

			if (!reply.invalidated) prior.set(segment.id, reply.selection);
			run.selections = [...prior.values()];
			const previousTrace = run.selectionTraces?.[segment.id];
			run.selectionTraces = {
				...run.selectionTraces,
				[segment.id]: {
					skillVersion: reply.skillVersion,
					mediaModel: reply.mediaModel,
					pi: reply.pi,
					trace: reply.trace,
					...(repair && { repair, previousTrace }),
				},
			};
			await saveSemanticRun(run, attempt);
			await event(
				`N4 v${reply.skillVersion}，第 ${index + 1} 段：${reply.selection.pictures.length} 条实帧核对区间`,
			);
			return reply.selection;
		};
		const selectSegment = (index: number, repair?: Repair) =>
			step("select_semantic_segment",
				() => searchSegment(index, selections.filter((_, other) => other !== index), repair),
				(selection) => ({
					segmentId: selection.segmentId, index: index + 1, total: segments.length,
					publishRevision: selection.publishRevision,
					coverage: selection.coverage.map(({ targetId, status }) => ({ targetId, status })),
					pictures: selection.pictures.map(({ source }) => source),
					skillVersion: run.n4SkillVersion, skillFingerprint: run.n4SkillFingerprint,
				}));
		for (const index of segments.keys()) selections.push(await selectSegment(index));
		const incomplete = selections.flatMap(({ coverage }, index) =>
			coverage.flatMap((item) =>
				item.status === "blocked"
					? [`第 ${index + 1} 段 ${item.detail}`]
					: item.status === "pending"
						? [`第 ${index + 1} 段仍有画面待查`]
						: [],
			),
		);
		if (incomplete.length)
			return wait("index-or-frames", "仍有查片待完成，已保存可用证据。\n" + [...new Set(incomplete)].join("\n"),
				selections.filter(({ coverage }) => coverage.some(({ status }) => status === "blocked" || status === "pending")).map(({ segmentId }) => segmentId));
		if (selections.every((selection) => !selection.pictures.length)) {
			return wait("footage", "查完当前范围，仍缺可采用画面。" +
					selections
						.flatMap(({ coverage }, index) =>
							coverage.flatMap((item) =>
								item.status === "missing"
									? [
											`\n第 ${index + 1} 段 ${segments[index].targets.find(({ id }) => id === item.targetId)?.description ?? ""}。${item.detail}`,
										]
									: [],
							),
						)
						.join(""), selections.map(({ segmentId }) => segmentId));
		}
		type CaptionReply = { captions: SemanticCaptionPlan[]; skill: { name: string; version: string } };
		let plan: CaptionReply | undefined;
		const repaired = new Set<number>();
		try {
			while (!run.arrangement) {
				const result = await step("assemble_timeline", async () => {
					status("正在按原文分字幕并编排时间线…");
					const input = {
						projectId,
						taskId,
						revision: 1,
						copy,
						segments,
						selections,
						durationConstraint: run.durationConstraint,
						...(narration && {
							hasNarration: true,
							audioAlignment: narration.audioAlignment,
							narrationEndSec: narration.endSec,
						}),
					};
					plan ??= await semanticCall<CaptionReply>({
						input: { ...input, action: "captions", skillFingerprint: run.n4SkillFingerprint }, signal,
					});
					if (run.n4SkillVersion !== plan.skill.version)
						throw new Error("查片与字幕编排使用的 N4 版本不一致。请按新版规则重新生成。");
					try {
						run.arrangement = assembleSemanticTimeline({ ...input, captions: plan.captions });
					} catch (cause) {
						if (!(cause instanceof SemanticTimelineError) ||
							!["FOOTAGE_GAP", "CUE_MISMATCH"].includes(cause.code)) throw cause;
						const index = segments.findIndex(({ targets }) =>
							targets.some(({ id }) => cause.targetIds.includes(id)));
						if (index < 0 || repaired.has(index)) throw cause;
						const aligned = narration?.audioAlignment[index];
						let elapsed = 0;
						const timing = plan.captions[index].ranges.map((range, cardIndex) => {
							if (aligned) {
								const { timeline } = aligned.subtitles[cardIndex];
								return { range, timeline: {
									startSec: timeline.startSec - aligned.timeline.startSec,
									endSec: timeline.endSec - aligned.timeline.startSec,
								} };
							}
							const startSec = elapsed / 6;
							elapsed += countSubtitleCharacters(copy.text.slice(range.start, range.end));
							return { range, timeline: { startSec, endSec: elapsed / 6 } };
						});
						await event(cause.message);
						return {
							status: "needs_selection" as const, index, segmentId: segments[index].id,
							repair: { reason: cause.message, cues: semanticTargetCueWindows(segments[index], timing) },
						};
					}
					run.narrationFingerprint = narration?.fingerprint;
					await saveSemanticRun(run, attempt);
					await event(`N4 v${plan.skill.version}，已核对原文字幕及成片时间`);
					return { status: "assembled" as const, revision: run.arrangement.revision, segments: segments.length };
				}, (receipt) => receipt);
				if (result.status === "assembled") break;
				repaired.add(result.index);
				const selection = await selectSegment(result.index, result.repair);
				selections[result.index] = selection;
				const blocked = selection.coverage.find(({ status }) => status === "blocked" || status === "pending");
				if (blocked)
					return wait("index-or-frames", blocked.status === "blocked" ? blocked.detail : "补查所需的画面证据暂未就绪。", [selection.segmentId]);
			}
		} catch (error) {
			if (!(error instanceof SemanticTimelineError) || error.code !== "DURATION_CONFLICT") throw error;
			return wait("duration", error.message + " 可确认取消本次硬性时长后继续。", segments.map(({ id }) => id));
		}

	}
	signal.throwIfAborted();
	const arrangement = run.arrangement;
	if (!arrangement) throw new Error("尚未取得可保存的语义编排。");
	const hasDirectAuthorization = requestsSemanticCutInstruction(run.instruction, run.sourceUserMessageId ? run.originalMessage : undefined);
	const approval = run.generationApproval;
	const approved = approval?.sceneId === sceneId && approval.copyRevision === copy.revision &&
		approval.arrangementRevision === arrangement.revision;
	if (!hasDirectAuthorization && !approved)
		return wait("authorization", "已核对采用稿和编排。请确认将该方案保存为本项目的视频版本。", segments.map(({ id }) => id));
	const input = {
		format: SEMANTIC_CUT_FORMAT,
		projectId,
		taskId,
		sceneId,
		copyRevision: copy.revision,
		arrangementRevision: arrangement.revision,
		...(!hasDirectAuthorization && approved && { proposalId: operationId }),
	};
	const identity = {
		name: "timeline_generate" as const,
		entry: "chat" as const,
		projectId,
		input,
		runId: operationId,
	};
	const execute = async () => {
		await checkAttempt(true);
		const recovered = await reconcile();
		if (recovered) return recovered;
		await checkAttempt(true);
		if (!(await isSemanticCreationEnabled(signal)))
			throw new Error(semanticCreationClosed);
		const sameNarrationFingerprint = () => {
			const latest = readNarration();
			return latest?.status === "aligned" && latest.fingerprint === narration?.fingerprint;
		};
		const verifyNarration =
			narration &&
			(() => {
				if (!sameNarrationFingerprint())
					throw new Error(
						"配音或字幕的时码已改变。请用当前配音重新发起文案直剪。",
					);
			});
		verifyNarration?.();
		const savedProject = (await storageService.loadProject({ id: projectId }))
			?.project;
		const mountedSceneIds = new Set(
			editor.scenes.getScenes().map(({ id }) => id),
		);
		if (
			!savedProject ||
			savedProject.scenes.some(({ id }) => !mountedSceneIds.has(id))
		)
			throw new Error("工程已在另一处更新，请重新打开当前项目后恢复这个任务。");
		status("正在写入画面和字幕并核对保存结果…");
		await generateSemanticTimeline({
			editor,
			sceneId,
			operationId,
			arrangement,
			mediaTaskId: taskId,
			audioTracks: narration?.audioTracks,
			beforePublish: async () => {
				await checkAttempt(true);
				verifyNarration?.();
			},
			signal,
			expected: {
				projectId,
				taskId,
				copyRevision: copy.revision,
				arrangementRevision: arrangement.revision,
				durationConstraint: run.durationConstraint,
			},
		});
		const result = await reconcile();
		if (!result) throw new Error("时间线已提交，保存回执待核对。");
		return result;
	};
	return step("timeline_generate", async () => {
		const confirmation = issueEditorConfirmation({
			...identity,
			source: hasDirectAuthorization
				? { kind: "user-message", id: operationId, text: run.instruction }
				: { kind: "button", id: approval!.eventId },
		});
		const receipt = await runEditorTool<SemanticCard | null>({
			...identity,
			traceId: operationId,
			callId: operationId + "/timeline",
			operationId: "semantic/" + operationId,
			confirmation,
			execute,
			validateTarget: async () => {
				await checkAttempt(true);
				if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
					return { result: "conflict", value: null };
			},
			reconcile,
			resumeAfterReconcile: execute,
		});
		if (receipt.status !== "completed" || !receipt.value)
			throw new Error(receipt.message ?? "文案直剪保存结果待核对。");
		await checkAttempt();
		run.workbenchWait = undefined;
		await saveSemanticRun(run, attempt);
		return delivered({ projectId, card: receipt.value });
	}, (result) => result.semanticCard);
}
