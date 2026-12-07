import type { EditorCore } from "@/core";
import { requestsExistingNarration } from "../../../../../../rust/ad-script/semantic-request";
import {
	reconcileTaskManuscript,
	type AdoptTaskDraft,
} from "../../../../../../rust/ad-script/task-manuscript";
import { manuscriptSource, readManuscript } from "./manuscript-store";
import type { PiExecutionAttempt } from "./pi-recovery";
import { semanticCall } from "./semantic-io";
import { storyboardRequestForRun, saveSemanticRun, type SemanticRun } from "./semantic-ledger";
import { readChangeBaseline } from "./skip-restoration";

export async function adoptTaskManuscript(
	run: SemanticRun,
	request: AdoptTaskDraft,
	editor: EditorCore,
	attempt: PiExecutionAttempt,
	signal: AbortSignal,
) {
	const { source, userMessageId } = request;
	if (
		!userMessageId ||
		request.projectId !== run.projectId ||
		request.taskId !== run.taskId
	)
		throw new Error("采用稿对应的制作项目或任务不符。");
	const track = (run.track ??= { writes: [], skips: [] });
	const prior = track.manuscriptAdoptions?.find(
		(row) => row.userMessageId === userMessageId,
	);
	if (prior) {
		if (
			prior.source.messageId !== source.messageId ||
			prior.source.revision !== source.revision
		)
			throw new Error("这条消息已绑定其他稿件修订。");
		return;
	}
	const record = await readManuscript(
		{ chatId: run.chatId, projectId: source.projectId ?? "" },
		`operation/${source.messageId}`,
	);
	if (
		!record ||
		record.chatId !== run.chatId ||
		record.messageId !== source.messageId ||
		record.revision !== source.revision ||
		manuscriptSource(record).taskId !== source.taskId ||
		manuscriptSource(record).projectId !== source.projectId ||
		(record.skuId && record.skuId !== run.skuId) ||
		(record.productId && record.productId !== run.productId)
	)
		throw new Error("请在本对话中指定已保存、与本次商品规格相符的稿件版本。");
	const previous = run.prepared;
	const {
		saved,
		latest,
		baseline,
		baseSceneId,
		inheritedFork,
		sourceArrangement,
	} = await readChangeBaseline(run, editor, attempt);
	const before = track.arrangement;
	if (
		before &&
		previous &&
		(before.copy.text !== previous.copy.text ||
			before.copy.revision !== previous.copy.revision)
	)
		throw new Error(
			"当前工作轨采用稿与任务记录不同，请核对该版本及其保留范围。",
		);
	const revision =
		1 +
		Math.max(
			run.copyRevision,
			...(previous?.segments ?? []).map((s) => s.criteriaRevision),
		);
	const copy = { ...record.copy, skuId: run.skuId, revision };
	const next = await semanticCall<NonNullable<SemanticRun["prepared"]>>({
		input: {
			action: "analyze",
			productionRequest: storyboardRequestForRun(run),
			projectId: run.projectId,
			productId: run.productId,
			taskId: run.taskId,
			skuId: run.skuId,
			copy,
			copyRevision: revision,
			criteriaRevision: revision,
		},
		signal,
	});
	if (
		next.copy.text !== copy.text ||
		next.copy.skuId !== copy.skuId ||
		next.copy.revision !== revision
	)
		throw new Error("分段回执与指定稿件或商品规格不符。");
	const plan = reconcileTaskManuscript(previous ?? { copy, segments: [] }, {
		...next,
		copy,
	});
	// Narration and subtitles are jointly timed. A changed transcript needs actual alignment before reuse.
	const fixedPrefix = new Set(
		requestsExistingNarration(run.instruction) &&
			previous?.copy.text !== copy.text
			? []
			: plan.prefix,
	);
	const retainedWrites = track.writes.filter((w) =>
		fixedPrefix.has(w.segmentId),
	);
	const changedWrites = track.writes.filter(
		(w) => !fixedPrefix.has(w.segmentId),
	);
	const rows =
		before?.segments
			.filter((row) => fixedPrefix.has(row.id))
			.map((row) => ({
				...row,
				selection: { ...row.selection, copyRevision: revision },
			})) ?? [];
	const activeSkips = track.skips.filter((s) => plan.retained.has(s.segmentId));
	const fork = Boolean(
		baseline &&
		(saved ||
			inheritedFork ||
			changedWrites.length ||
			before?.segments.some((s) => !fixedPrefix.has(s.id))),
	);
	track.manuscriptAdoptions = [
		...(track.manuscriptAdoptions ?? []),
		{
			userMessageId,
			source: manuscriptSource(record),
			previousSource: run.manuscriptSource,
			previousRevision: run.copyRevision,
			copyRevision: revision,
			baselineVersion: latest?.number ?? 0,
			baseline,
			forkPending: fork,
			baselineArrangement: fork ? sourceArrangement : undefined,
			affected: plan.affected,
			retainedWrites,
			supersededWrites: changedWrites,
			supersededSkips: track.skips.filter((s) => !activeSkips.includes(s)),
		},
	];
	track.latestChangeId = userMessageId;
	if (fork) run.sceneId = crypto.randomUUID();
	if (
		run.generationApproval?.sceneId === baseSceneId &&
		run.generationApproval.copyRevision === run.copyRevision
	)
		run.generationApproval = {
			sceneId: run.sceneId,
			eventId: userMessageId,
			copyRevision: revision,
			arrangementRevision: revision,
		};
	for (const skip of track.skips)
		if (!activeSkips.includes(skip) && skip.impact?.duration)
			run.durationConstraint = skip.impact.duration;
	track.writes = [...retainedWrites];
	track.skips = activeSkips;
	track.verifiedVersion = undefined;
	track.finalizing = false;
	track.decision = undefined;
	track.repair = undefined;
	track.gap = undefined;
	track.arrangement =
		before && rows.length
			? {
					...before,
					copy,
					revision,
					segments: rows,
					sourceSegments: plan.segments,
				}
			: undefined;
	run.arrangement = undefined;
	run.workbenchWait = undefined;
	run.narrationFingerprint = undefined;
	run.selections = run.selections
		?.filter(
			(s) =>
				plan.retained.has(s.segmentId) &&
				!s.resume?.length &&
				(before?.segments.some((row) => row.id === s.segmentId) ||
					s.coverage.every((c) => c.status === "covered")),
		)
		.map((s) => ({ ...s, copyRevision: revision }));
	run.copyRevision = revision;
	run.request = { mode: "adopt", copy };
	run.manuscriptRef = record.messageId;
	run.manuscriptSource = manuscriptSource(record);
	run.manuscript = { copy, skills: run.manuscript?.skills ?? [] };
	run.prepared = { ...next, copy, segments: plan.segments };
	await saveSemanticRun(run, attempt);
}
