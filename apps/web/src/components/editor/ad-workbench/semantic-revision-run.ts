import type { EditorCore } from "@/core";
import { issueEditorConfirmation, runEditorTool } from "@/lib/ad-runtime/host";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { publishSemanticRevision } from "@/lib/ad-timeline/semantic-revision";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { storageService } from "@/services/storage/service";
import {
	SEMANTIC_CUT_FORMAT,
	type SemanticSegment,
	type SegmentSelection,
	type TimelineWindow,
} from "../../../../../../rust/ad-script/semantic-cut";
import {
	assembleSemanticCopyEdit,
	completeSemanticCopyEdit,
	planSemanticCopyEdit,
	semanticCopyPictureKey,
	type SemanticCopyRevision,
} from "../../../../../../rust/ad-script/semantic-copy-edit";
import {
	historicalPictureSelection,
	locateSemanticPictureEdit,
	planSemanticPictureEdit,
	semanticPictureEditSearch,
} from "../../../../../../rust/ad-script/semantic-picture-edit";
import type { SemanticCaptionPlan } from "../../../../../../rust/ad-script/semantic-timeline";
import { api, ApiError } from "../ad-library/client";
import {
	publishSemanticVersion,
	readLatestSemanticVersion,
	readSemanticPublication,
	readSemanticVersion,
	saveSemanticRun,
	type SavedSemanticVersion,
	type SemanticRun,
} from "./semantic-ledger";
import { delivered, semanticCall } from "./semantic-run";

export const displaySecond = (seconds: number) =>
	Number(seconds.toFixed(3)).toString();

async function scopedSelection({
	run,
	manuscript,
	segment,
	copyRevision,
	signal,
	window,
	replaceSource,
}: {
	run: SemanticRun;
	manuscript: string;
	segment: SemanticSegment;
	copyRevision: number;
	signal: AbortSignal;
	window?: TimelineWindow;
	replaceSource?: { assetId: string; sourceIn: number; sourceOut: number };
}) {
	const receipt = await api.command<{
		selection: SegmentSelection;
		skillVersion: string;
		mediaModel?: unknown;
		trace: unknown;
	}>({
		projectId: run.projectId,
		name: "select_semantic_segment",
		signal,
		input: {
			taskId: run.taskId,
			skuId: run.skuId,
			copyRevision,
			manuscript,
			segment,
			window,
			replaceSource,
		},
	});
	if (run.n4SkillVersion && run.n4SkillVersion !== receipt.skillVersion)
		throw new Error("N4 版本在本次调整中发生变化，请重新开始调整。");
	run.n4SkillVersion = receipt.skillVersion;
	run.selectionTraces = {
		...run.selectionTraces,
		[segment.id]: {
			skillVersion: receipt.skillVersion,
			mediaModel: receipt.mediaModel,
			trace: receipt.trace,
		},
	};
	await saveSemanticRun(run);
	return receipt.selection;
}

async function prepareCopyEdit({
	run,
	baseline,
	signal,
	status,
}: {
	run: SemanticRun;
	baseline: SavedSemanticVersion;
	signal: AbortSignal;
	status: (message: string) => void;
}) {
	const edition = run.edit!;
	if (edition.request.kind !== "copy" || !edition.range)
		throw new Error("改稿缺少原文范围。");
	status("正在复核改稿范围和受影响文案段…");
	const revision = await semanticCall<SemanticCopyRevision>({
		input: {
			action: "reanalyze",
			projectId: run.projectId,
			productId: run.productId,
			skuId: run.skuId,
			baseline: baseline.arrangement,
			copyRevision: run.copyRevision,
			criteriaRevision: run.copyRevision,
			range: edition.range,
			replacement: edition.request.replacement,
		},
		signal,
	});
	const verified = new Set<string>();
	for (const segment of baseline.arrangement.segments) {
		if (!revision.affectedSegmentIds.includes(segment.id)) continue;
		for (const picture of segment.selection.pictures) {
			try {
				await api.command({
					projectId: run.projectId,
					name: "inspect_semantic_picture",
					signal,
					input: {
						taskId: run.taskId,
						skuId: run.skuId,
						source: picture.source,
					},
				});
				verified.add(
					semanticCopyPictureKey({
						segmentId: segment.id,
						pictureId: picture.id,
					}),
				);
			} catch (cause) {
				signal.throwIfAborted();
				if (
					!(cause instanceof ApiError) ||
					!["QUERY_CHANGED", "INVALID_SELECTION"].includes(
						cause.body.code ?? "",
					)
				)
					throw cause;
			}
		}
	}
	const plan = planSemanticCopyEdit({
		baseline: baseline.arrangement,
		revision,
		verifiedPictures: verified,
	});
	const results: SegmentSelection[] = [];
	for (const segment of plan.searchSegments) {
		status("正在核对改稿新增的画面要求…");
		const original = baseline.arrangement.segments.find(
			({ id }) => id === segment.id,
		);
		const window = original && {
			startSec: 0,
			endSec: original.timeline.endSec - original.timeline.startSec,
		};
		results.push(
			await scopedSelection({
				run,
				manuscript: revision.copy.text,
				segment,
				copyRevision: revision.copy.revision,
				signal,
				window,
			}),
		);
	}
	const selections = completeSemanticCopyEdit({
		baseline: baseline.arrangement,
		plan,
		results,
	});
	let captions: SemanticCaptionPlan[] = [];
	if (revision.changedTextSegmentIds.length) {
		status("正在更新受影响段的字幕…");
		const result = await semanticCall<{
			captions: SemanticCaptionPlan[];
			skill: { version: string };
		}>({
			input: {
				action: "captions",
				projectId: run.projectId,
				taskId: run.taskId,
				revision: baseline.arrangement.revision + 1,
				copy: revision.copy,
				segments: revision.segments,
				selections,
				captionSegmentIds: revision.changedTextSegmentIds,
			},
			signal,
		});
		if (run.n4SkillVersion && run.n4SkillVersion !== result.skill.version)
			throw new Error("查片与字幕使用的 N4 版本不一致，请重新开始调整。");
		captions = result.captions;
	}
	edition.changedSegments = revision.affectedSegmentIds;
	edition.summary = `已复核 ${revision.affectedSegmentIds.length} 个文案段，复用了仍符合要求且来源有效的画面。`;
	run.arrangement = assembleSemanticCopyEdit({
		baseline: baseline.arrangement,
		edit: revision,
		selections,
		captions,
	});
}

async function preparePictureEdit({
	run,
	baseline,
	reference,
	signal,
	status,
}: {
	run: SemanticRun;
	baseline: SavedSemanticVersion;
	reference?: SavedSemanticVersion;
	signal: AbortSignal;
	status: (message: string) => void;
}) {
	const edit = run.edit!;
	const command = edit.request;
	if (command.kind === "restore" || command.kind === "copy" || !edit.target)
		throw new Error("缺少已定位的画面或待补项。");
	const kind = command.kind === "fill" ? "fill" : "replace";
	const [target] = locateSemanticPictureEdit({
		version: baseline,
		kind,
		...edit.target,
		atSec: kind === "fill" ? command.target.atSec : undefined,
	});
	if (!target) throw new Error("所选画面或待补项已改变，请重新定位。");
	const requestedSeconds =
		"requestedSeconds" in command ? command.requestedSeconds : undefined;
	const editInput = { version: baseline, target, requestedSeconds };
	const { segment, window } = semanticPictureEditSearch(editInput);
	let selection: SegmentSelection;
	if (command.kind === "reference") {
		if (!reference || !edit.sourceElementId)
			throw new Error("找不到选定历史版本的原片区间。");
		const [sourceTarget] = locateSemanticPictureEdit({
			version: reference,
			kind: "replace",
			elementId: edit.sourceElementId,
		});
		if (
			!sourceTarget ||
			sourceTarget.kind !== "replace" ||
			target.kind !== "replace"
		)
			throw new Error("历史画面的来源身份待核对。");
		selection = historicalPictureSelection({
			current: baseline,
			target,
			source: reference,
			sourceTarget,
		});
	} else {
		status(
			kind === "fill"
				? "正在核对待补目标的最新原片…"
				: "正在查找原窗口内能放下的替换画面…",
		);
		const replaced =
			target.kind === "replace"
				? baseline.arrangement.segments
						.find(({ id }) => id === target.segmentId)
						?.selection.pictures.find(({ id }) => id === target.pictureId)
				: undefined;
		selection = await scopedSelection({
			run,
			segment,
			window,
			manuscript: baseline.arrangement.copy.text,
			copyRevision: baseline.arrangement.copy.revision,
			signal,
			replaceSource:
				requestedSeconds === undefined ? replaced?.source : undefined,
		});
	}
	const result = planSemanticPictureEdit({ ...editInput, selection });
	const revised = result.arrangement.segments.find(
		({ id }) => id === target.segmentId,
	)!;
	const details = revised.pictures
		.filter(({ pictureId }) => result.changes.pictureIds.includes(pictureId))
		.map(({ pictureId, timeline }) => {
			const picture = revised.selection.pictures.find(
				({ id }) => id === pictureId,
			)!;
			return `${picture.description}，${picture.source.sourceName} 原片 ${displaySecond(picture.source.sourceIn)}–${displaySecond(picture.source.sourceOut)} 秒，放在成片 ${displaySecond(timeline.startSec)}–${displaySecond(timeline.endSec)} 秒。`;
		});
	edit.summary = details.join("\n");
	run.arrangement = result.arrangement;
}

export async function executeSemanticRevision({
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
	const { projectId, taskId, operationId, sceneId, edit } = run;
	if (!edit) throw new Error("找不到原调整任务。");
	const already = await readSemanticPublication(run);
	if (already) return delivered({ projectId, card: already });
	const baseline = await readSemanticVersion({
		projectId,
		taskId,
		number: edit.baselineVersion,
	});
	if (
		!baseline ||
		baseline.sceneId !== edit.baselineSceneId ||
		baseline.revision !== edit.baselineRevision
	)
		throw new Error("调整的原视频或修订已改变，请重新定位。");
	const reference =
		"sourceVersion" in edit.request
			? await readSemanticVersion({
					projectId,
					taskId,
					number: edit.request.sourceVersion,
				})
			: undefined;
	if ("sourceVersion" in edit.request && !reference)
		throw new Error(
			`该制作任务没有 V${edit.request.sourceVersion} 的保存记录。`,
		);
	const checkBaseline = async () => {
		if (
			(await readLatestSemanticVersion({ projectId, taskId }))?.number !==
			baseline.number
		)
			throw new Error("此任务已保存更新的视频版本，请按最新版本重新定位。");
		const project = (await storageService.loadProject({ id: projectId }))
			?.project;
		const saved = project?.scenes.find(({ id }) => id === baseline.sceneId);
		const actual = editor.scenes
			.getScenes()
			.find(({ id }) => id === baseline.sceneId);
		if (
			editor.project.getActiveOrNull()?.metadata.id !== projectId ||
			!saved ||
			!actual ||
			timelineRevision(saved.tracks) !== baseline.revision ||
			timelineRevision(actual.tracks) !== baseline.revision
		)
			throw new Error("原时间线已在编辑器中更新，调整依据已失效。");
	};
	if (!run.arrangement) {
		await checkBaseline();
		if (edit.request.kind === "restore") {
			run.arrangement = {
				...reference!.arrangement,
				revision: baseline.arrangement.revision + 1,
			};
			edit.summary = `已按 V${edit.request.sourceVersion} 的画面、字幕与原文恢复。`;
		} else if (edit.request.kind === "copy")
			await prepareCopyEdit({ run, baseline, signal, status });
		else await preparePictureEdit({ run, baseline, reference, signal, status });
		await saveSemanticRun(run);
	}
	const arrangement = run.arrangement!;
	if (edit.request.preview) {
		await checkBaseline();
		return {
			semanticProposal: operationId,
			text: `V${baseline.number} 的调整方案\n${edit.summary ?? "已定位实际范围。"}\n发送「确认执行方案」可保存新版本。`,
		};
	}
	const name:
		| "timeline_restore"
		| "timeline_revise_copy"
		| "timeline_replace_shot" =
		edit.request.kind === "restore"
			? "timeline_restore"
			: edit.request.kind === "copy"
				? "timeline_revise_copy"
				: "timeline_replace_shot";
	const input = {
		projectId,
		taskId,
		format: SEMANTIC_CUT_FORMAT,
		sceneId,
		copyRevision: arrangement.copy.revision,
		arrangementRevision: arrangement.revision,
		baselineSceneId: baseline.sceneId,
		baselineVersion: baseline.number,
		expectedRevision: baseline.revision,
		...(edit.target && { target: edit.target }),
		...(reference && { sourceVersion: reference.number }),
		...(edit.proposalId && { proposalId: edit.proposalId }),
	};
	const identity = {
		name,
		entry: "chat" as const,
		runId: operationId,
		input,
		projectId,
	};
	const reconcile = async () => {
		const prior = await readSemanticPublication(run);
		if (prior) return { result: "success" as const, value: prior };
		const project = (await storageService.loadProject({ id: projectId }))
			?.project;
		const scene = project?.scenes.find(({ id }) => id === sceneId);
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
			sourceVersionNumber: reference?.number,
		});
		return { result: "success" as const, value };
	};
	const execute = async () => {
		const replay = await reconcile();
		if (replay) return replay;
		signal.throwIfAborted();
		await checkBaseline();
		status("正在保存调整后的视频版本…");
		await publishSemanticRevision({
			editor,
			baseline: { sceneId: baseline.sceneId, revision: baseline.revision },
			source: edit.request.kind === "restore" ? reference! : baseline,
			kind: edit.request.kind === "restore" ? "restore" : "edit",
			reference: edit.request.kind === "reference" ? reference : undefined,
			arrangement,
			sceneId,
			operationId,
			mediaTaskId: taskId,
			signal,
			durationConstraint: run.durationConstraint,
			scope:
				edit.request.kind === "copy"
					? { kind: "copy", segmentIds: edit.changedSegments ?? [] }
					: edit.target
						? {
								kind: "picture",
								segmentId: edit.target.segmentId,
								elementId: edit.target.elementId,
							}
						: undefined,
		});
		const result = await reconcile();
		if (!result) throw new Error("原生时间线的保存结果待核对。");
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
		operationId: "semantic-revision/" + operationId,
		confirmation,
		execute,
		reconcile,
		resumeAfterReconcile: execute,
	});
	if (receipt.status !== "completed" || !receipt.value)
		throw new Error(receipt.message ?? "视频调整保存结果待核对。");
	const result = await delivered({ projectId, card: receipt.value });
	return {
		...result,
		text: [result.text, edit.summary].filter(Boolean).join("\n"),
	};
}
