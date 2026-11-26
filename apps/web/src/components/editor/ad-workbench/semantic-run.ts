import type { EditorCore } from "@/core";
import { aiRequestHeaders } from "@/lib/ad-runtime/ai-settings-client";
import { appendRunEvent } from "@/lib/ad-runtime/events";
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
import { requestsExistingNarration } from "../../../../../../rust/ad-script/semantic-request";
import { api } from "../ad-library/client";
import {
	describeSemanticVersion,
	publishSemanticVersion,
	readSemanticPublication,
	readSemanticVersion,
	saveSemanticRun,
	type SemanticCard,
	type SemanticRun,
} from "./semantic-ledger";

export async function semanticCall<T>({
	input,
	signal,
}: {
	input: object;
	signal: AbortSignal;
}): Promise<T> {
	const response = await fetch("/api/ad-runtime/semantic", {
		method: "POST",
		headers: await aiRequestHeaders(signal),
		body: JSON.stringify(input),
		signal,
	});
	const value = await response.json();
	if (!response.ok) throw new Error(value.error ?? "文案直剪请求失败。");
	return value;
}

export async function isSemanticCreationEnabled(signal: AbortSignal) {
	const response = await fetch("/api/ad-runtime/semantic", {
		cache: "no-store",
		signal,
	});
	if (!response.ok) throw new Error("文案直剪入口状态暂不可核对。");
	const value: unknown = await response.json();
	if (
		value &&
		typeof value === "object" &&
		"newTasksEnabled" in value &&
		typeof value.newTasksEnabled === "boolean"
	)
		return value.newTasksEnabled;
	throw new Error("文案直剪入口状态暂不可核对。");
}

export async function delivered({
	projectId,
	card,
}: {
	projectId: string;
	card: SemanticCard;
}) {
	const version = await readSemanticVersion({
		projectId,
		taskId: card.taskId,
		number: card.number,
	});
	if (!version || version.operationId !== card.operationId)
		throw new Error("保存的版本回执待核对。");
	const gaps = describeSemanticVersion(version).flatMap((segment) =>
		segment.gaps.map(
			(gap) => `「${segment.text.trim()}」${gap.description}。${gap.detail}`,
		),
	);
	return {
		semanticCard: card,
		text: gaps.length
			? "初剪待补，已保存视频 V" + card.number + "。\n" + gaps.join("\n")
			: "已保存视频 V" + card.number + "，可在时间线播放和编辑。",
	};
}

export async function executeSemanticRun({
	run,
	editor,
	signal,
	status,
}: {
	run: SemanticRun;
	editor: EditorCore;
	signal: AbortSignal;
	status: (message: string) => void;
}) {
	const { projectId, taskId, operationId, sceneId, skuId } = run;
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
		const value = await publishSemanticVersion({
			run: { ...run, arrangement },
			snapshot: { scene, settings: actual.generation.settings },
			revision: actual.revision,
			segmentElements: actual.segmentElements,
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
				await saveSemanticRun(run);
			}
			if (narration.status === "waiting") throw new Error(narration.reason);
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
		status("正在理解采用稿并划分查片段…");
		run.prepared = await semanticCall<NonNullable<SemanticRun["prepared"]>>({
			input: {
				action: "prepare",
				projectId,
				productId: run.productId,
				skuId,
				copyRevision: run.copyRevision,
				criteriaRevision: run.copyRevision,
				request: run.request,
			},
			signal,
		});
		await saveSemanticRun(run);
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
		if (narration.status === "waiting") throw new Error(narration.reason);
		return narration;
	};
	const narration = readNarration();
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

		const searchSegment = async (
			index: number,
			otherSelections: SegmentSelection[],
			repair?: { reason: string; cues: ReturnType<typeof semanticTargetCueWindows> },
		) => {
			signal.throwIfAborted();
			const segment = segments[index];
			const { window, estimatedSeconds } = windows[index];
			status(`正在核对第 ${index + 1}/${segments.length} 段画面…`);
			const reply = await api.command<{
				selection: SegmentSelection;
				skillVersion: string;
				trace: unknown;
				mediaModel?: unknown;
				invalidated?: boolean;
			}>({
				projectId,
				name: "select_semantic_segment",
				signal,
				input: {
					taskId,
					skuId,
					copyRevision: copy.revision,
					manuscript: copy.text,
					segment: { ...segment, estimatedSeconds },
					window,
					repair,
					usedSources: usedSemanticSources(otherSelections),
					contextSegments: segments.filter(({ id }) =>
						segment.contextSegmentIds?.includes(id),
					),
				},
			});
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
					trace: reply.trace,
					...(repair && { repair, previousTrace }),
				},
			};
			await saveSemanticRun(run);
			await event(
				`N4 v${reply.skillVersion}，第 ${index + 1} 段：${reply.selection.pictures.length} 条实帧核对区间`,
			);
			return reply.selection;
		};
		for (const index of segments.keys())
			selections.push(await searchSegment(index, selections));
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
			throw new Error(
				"仍有查片待完成，已保存可用证据。\n" + incomplete.join("\n"),
			);
		if (selections.every((selection) => !selection.pictures.length)) {
			return {
				text:
					"查完当前范围，仍缺可采用画面。" +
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
						.join(""),
			};
		}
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
		const plan = await semanticCall<{
			captions: SemanticCaptionPlan[];
			skill: { name: string; version: string };
		}>({ input: { ...input, action: "captions" }, signal });
		if (run.n4SkillVersion !== plan.skill.version)
			throw new Error(
				"查片与字幕编排使用的 N4 版本不一致。请按新版规则重新生成。",
			);
		const repaired = new Set<number>();
		for (;;) {
			try {
				run.arrangement = assembleSemanticTimeline({ ...input, captions: plan.captions });
				break;
			} catch (cause) {
				if (!(cause instanceof SemanticTimelineError) ||
					!["FOOTAGE_GAP", "CUE_MISMATCH"].includes(cause.code)) throw cause;
				const index = segments.findIndex(({ targets }) =>
					targets.some(({ id }) => cause.targetIds.includes(id)));
				if (index < 0 || repaired.has(index)) throw cause;
				repaired.add(index);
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
				selections[index] = await searchSegment(
					index, selections.filter((_, other) => other !== index),
					{ reason: cause.message, cues: semanticTargetCueWindows(segments[index], timing) },
				);
			}
		}
		run.narrationFingerprint = narration?.fingerprint;
		await saveSemanticRun(run);
		await event(`N4 v${plan.skill.version}，已核对原文字幕及成片时间`);
	}
	signal.throwIfAborted();
	const arrangement = run.arrangement;
	const input = {
		format: SEMANTIC_CUT_FORMAT,
		projectId,
		taskId,
		sceneId,
		copyRevision: copy.revision,
		arrangementRevision: arrangement.revision,
	};
	const identity = {
		name: "timeline_generate" as const,
		entry: "chat" as const,
		projectId,
		input,
		runId: operationId,
	};
	const execute = async () => {
		const recovered = await reconcile();
		if (recovered) return recovered;
		signal.throwIfAborted();
		if (!(await isSemanticCreationEnabled(signal)))
			throw new Error(semanticCreationClosed);
		const verifyNarration =
			narration &&
			(() => {
				if (readNarration()?.fingerprint !== narration.fingerprint)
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
			beforePublish: verifyNarration,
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
	const confirmation = issueEditorConfirmation({
		...identity,
		source: { kind: "user-message", id: operationId, text: run.instruction },
	});
	const receipt = await runEditorTool({
		...identity,
		traceId: operationId,
		callId: operationId + "/timeline",
		operationId: "semantic/" + operationId,
		confirmation,
		execute,
		reconcile,
		resumeAfterReconcile: execute,
	});
	if (receipt.status !== "completed" || !receipt.value)
		throw new Error(receipt.message ?? "文案直剪保存结果待核对。");
	return delivered({ projectId, card: receipt.value });
}
