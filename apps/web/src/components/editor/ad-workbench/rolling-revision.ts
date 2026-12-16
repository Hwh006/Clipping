import type { EditorCore } from "@/core";
import { aiRequestHeaders } from "@/lib/ad-runtime/ai-settings-client";
import { executeCurrent, reflectCurrent } from "@/lib/ad-runtime/rolling-client";
import { prepareNativeEditPatch } from "@/lib/ad-timeline/semantic-revision";
import { nativeWindow, type NativeEditPatch } from "@/lib/ad-timeline/native-project-edit";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { mergeProjectAssetScope } from "../../../../../../rust/ad-script/project-slots";
import { adjustmentDiff, reviewSegment, type AdjustmentPlan } from "../../../../../../rust/ad-script/rolling-adjustment";
import { chargeEditorialRound, type CurrentInput, type RollingSession } from "../../../../../../rust/ad-script/rolling-agent";
import { advance, proposalView, reportProgress, resumeWorkflow, RollingWait } from "../../../../../../rust/ad-script/rolling-workflow";
import type { SemanticSegment, TimelineWindow, UsedSemanticSource } from "../../../../../../rust/ad-script/semantic-cut";
import { canonical } from "../../../../../../rust/ad-script/tool-registry";
import type { SavedSemanticVersion, SemanticRun } from "./semantic-ledger";
import { saveRollingRun } from "./rolling-checkpoint";

// Refresh can interrupt a long tool call before executeSemanticRevision reaches its finally block.
const clocks = new WeakMap<SemanticRun, () => number>();

export function trackAdjustmentTime({ run, elapsedMs }: { run: SemanticRun; elapsedMs: () => number }) {
	clocks.set(run, elapsedMs);
	return () => clocks.delete(run);
}

export async function persistAdjustment(run: SemanticRun) {
	const elapsedMs = clocks.get(run);
	if (elapsedMs && run.rolling) run.rolling.elapsedMs = elapsedMs();
	if (!run.edit?.projectStep || !run.edit.reviewOnly) await saveRollingRun({ run });
}

export async function startAdjustment({
	run, baseline, signal, answer, restart, attempt = 1,
}: {
	run: SemanticRun; baseline: SavedSemanticVersion; signal: AbortSignal;
	answer?: string; restart?: boolean; attempt?: number;
}) {
	const edit = run.edit!;
	const { projectId, taskId, sceneId, operationId } = run;
	const { copy } = baseline.arrangement;
	const targetId = edit.target?.segmentId ?? (edit.range ? "range-" + edit.range.start + "-" + edit.range.end : baseline.sceneId);
	const cp = run.rolling = resumeWorkflow(run.rolling, {
		projectId, taskId, runId: operationId, sceneId, mode: "adjust", targets: [targetId],
		manuscript: copy.text, copyRevision: copy.revision, attempt,
	}, answer, restart);
	if (cp.core.phase === "planning" || cp.replan) {
		const scope = { projectId, taskId, sceneId: baseline.sceneId, version: baseline.number, revision: baseline.revision,
			request: edit.request, target: edit.target, range: edit.range, requestedVisual: edit.requestedVisual,
			targetWindow: edit.nativeTarget?.window, assetScope: run.taskAssetScope };
		cp.session = chargeEditorialRound(cp.session);
		await persistAdjustment(run);
		const response = await fetch("/api/ad-runtime/plan/adjust", { signal, method: "POST", headers: await aiRequestHeaders(signal),
			body: JSON.stringify({ projectId, taskId, manuscript: copy.text, instruction: run.instruction.replaceAll(copy.text, "【采用稿】"),
				timeline: baseline.segmentElements.map(({ segmentId, pictures }) => ({ segmentId, pictures })), scope,
				feedback: cp.replan ?? cp.feedback }) });
		const result = await response.json();
		signal.throwIfAborted();
		if (!response.ok) throw new Error(result.error ?? "调整计划不可用。");
		const decision: AdjustmentPlan = result;
		advance(cp, { type: "plan", segmentId: targetId, reason: cp.replan, detail: { scope, decision } });
		cp.replan = undefined;
		await persistAdjustment(run);
	}
	return cp;
}

function editorialInput({ run, segment, copyRevision }: {
	run: SemanticRun; segment: SemanticSegment; copyRevision: number;
}): CurrentInput {
	const { projectId, taskId, skuId, operationId, mediaTaskId } = run;
	const cp = run.rolling!;
	const plan = cp.core.plan!;
	const { detail } = plan;
	if (!detail || typeof detail !== "object" || !("decision" in detail))
		throw new Error("当前调整计划缺少决策内容，请重新规划。");
	const grant = mergeProjectAssetScope(run.projectSlots?.assetScope, run.taskAssetScope);
	if (grant.blocked) throw new Error("调整所需素材不在当前授权范围内。");
	const key = JSON.stringify([projectId, taskId, operationId, segment.id]);
	if (cp.session?.scope && cp.session.scope !== key) {
		const prior = cp.sessions.findIndex(session => session.scope === key);
		cp.sessions.push(cp.session);
		cp.session = prior >= 0 ? cp.sessions.splice(prior, 1)[0] : undefined;
	}
	return {
		projectId, taskId, mediaTaskId, skuId, runId: operationId, attempt: cp.core.attempt, planId: plan.id, revision: plan.revision,
		segment, mode: "adjust", copyRevision, state: cp.session, instruction: run.instruction,
		feedback: { plan: detail.decision, feedback: cp.feedback },
		allowedAssetIds: grant.allowedAssetIds, excludedAssetIds: grant.excludedAssetIds,
	};
}

function checkpoint({ run, signal }: { run: SemanticRun; signal: AbortSignal }) {
	return (state: RollingSession) => {
		signal.throwIfAborted();
		run.rolling!.session = state;
		return persistAdjustment(run);
	};
}

export async function selectAdjustment(input: {
	run: SemanticRun; segment: SemanticSegment; copyRevision: number; signal: AbortSignal;
	window?: TimelineWindow; usedSources: UsedSemanticSource[]; replaceSource?: unknown;
}) {
	const { run, segment, copyRevision, signal, window, usedSources, replaceSource } = input;
	const cp = run.rolling!;
	const reply = await executeCurrent({
		input: {
			...editorialInput({ run, segment, copyRevision }), window,
			timeline: { usedSources, replaceSource, baselineVersion: run.edit!.baselineVersion },
		},
		signal,
		checkpoint: checkpoint({ run, signal }),
	});
	signal.throwIfAborted();
	reportProgress(cp, reply);
	if (reply.status !== "proposed") throw new ReviseCurrentPlan();
	await persistAdjustment(run);
	return reply.selection;
}

export class ReviseCurrentPlan extends Error {}

const videos = (rows: NativeEditPatch["before"]) => rows.flatMap(({ trackId, element }) =>
	element.type === "video" ? [{ trackId, mediaId: element.mediaId, startTime: element.startTime,
		duration: element.duration, trimStart: element.trimStart, trimEnd: element.trimEnd, retime: element.retime }] : []);

export async function approveAdjustment({
	run, editor, baseline, reference, signal, checkBaseline,
}: {
	run: SemanticRun; editor: EditorCore; baseline: SavedSemanticVersion; reference?: SavedSemanticVersion;
	signal: AbortSignal; checkBaseline: () => Promise<void>;
}) {
	const cp = run.rolling!;
	const edit = run.edit!;
	const arrangement = run.arrangement!;
	await checkBaseline();
	if (edit.nativeTarget && !edit.nativePatch) {
		edit.nativePatch = await prepareNativeEditPatch({ input: {
			arrangement, editor, reference, nativeEdit: { target: edit.nativeTarget, text: edit.nativeSubtitleText,
				record: async patch => { edit.nativePatch = patch; } },
		}, provider: { editor, projectId: run.projectId, signal, mediaTaskId: run.mediaTaskId ?? run.taskId, updateProjectFrameRate: false } });
	}
	const live = () => editor.scenes.getScenes().find(scene => scene.id === baseline.sceneId);
	const scene = live();
	if (!scene) throw new Error("当前目标时间线不可读。");
	const version = timelineRevision(scene.tracks);
	const { beforePictures, afterPictures, changed } = adjustmentDiff(baseline.arrangement, arrangement);
	const patch = () => ({
		arrangement, nativePatch: edit.nativePatch, range: edit.range, target: edit.target, request: edit.request,
		verification: edit.projectStep?.signature, baselineVersion: baseline.number, sceneId: baseline.sceneId,
		grant: mergeProjectAssetScope(run.projectSlots?.assetScope, run.taskAssetScope),
	});
	if (cp.core.phase === "executing") {
		advance(cp, { type: "submit", baseline: version, patch: patch(),
			beforePictures: [...beforePictures, ...videos(edit.nativePatch?.before ?? [])],
			afterPictures: [...afterPictures, ...videos(edit.nativePatch?.after ?? [])] });
		await persistAdjustment(run);
	}
	const proposal = cp.core.proposal!;
	if (version !== proposal.baseline || canonical(patch()) !== canonical(proposal.patch)) {
		advance(cp, { type: "withdraw", reason: "工作轨、授权或方案已变化，原质检失效。" });
		throw new RollingWait("blocked", "原时间线或调整方案已变化，请重新核对目标范围。");
	}
	if (cp.core.phase === "reflecting") {
		const timeline = scene.tracks.main.elements.flatMap(element => {
			if (element.type !== "video") return [];
			const asset = editor.media.getAssets().find(a => a.id === element.mediaId);
			return [{ segmentId: element.ad?.rowId, elementId: element.id, timeline: nativeWindow(element),
				assetId: asset?.adSource?.sourceAssetId ?? element.mediaId }];
		});
		const affected = changed.length ? changed : arrangement.segments.filter(s => s.id === edit.target?.segmentId);
		if (!affected.length) throw new RollingWait("blocked", "未能核对实际变化的画面区间，已保留原版本。");
		const reviews = [];
		for (const original of affected) {
			const before = beforePictures.filter(pic => pic.segmentId === original.id);
			const placements = afterPictures.filter(pic => pic.segmentId === original.id);
			const changedIndex = placements.map(pic => !before.some(prior => canonical(prior) === canonical(pic)));
			const row = !changedIndex.includes(true) ? original : { ...original,
				pictures: original.pictures.filter((_, i) => changedIndex[i]),
				selection: { ...original.selection, pictures: original.selection.pictures.filter((_, i) => changedIndex[i]) } };
			const selection = row.selection;
			const reply = await reflectCurrent({
				input: {
					...editorialInput({ run, segment: reviewSegment(row), copyRevision: arrangement.copy.revision }),
					timeline, selection, fingerprint: proposal.fingerprint,
					proposal: { ...proposalView(row), actualPlacements: edit.nativePatch?.after.flatMap(({ element }) =>
						element.type === "video" ? [{ pictureId: element.ad?.pictureId, timeline: nativeWindow(element) }] : []) },
				},
				signal,
				checkpoint: checkpoint({ run, signal }),
			});
			signal.throwIfAborted();
			if (reply.status !== "passed") {
				reportProgress(cp, reply);
				if (reply.status !== "failed") throw new RollingWait("blocked", reply.detail);
				run.arrangement = undefined;
				edit.nativePatch = undefined;
				await persistAdjustment(run);
				if (edit.request.kind === "replace" || edit.request.kind === "fill" || edit.request.kind === "copy")
					throw new ReviseCurrentPlan();
				throw new RollingWait("blocked", reply.detail + "。指定的历史版本不能擅自替换。");
			}
			reviews.push(reply);
		}
		reportProgress(cp, { ...reviews.at(-1)!, detail: reviews.map(r => r.detail).join("\n"),
			evidence: reviews.flatMap(r => r.evidence) });
		await persistAdjustment(run);
	}
	await checkBaseline();
	const checked = live();
	if (!checked || timelineRevision(checked.tracks) !== version)
		throw new RollingWait("blocked", "质检后目标时间线已变化，请重新定位。");
	advance(cp, { type: "write", actor: "main", operationId: run.operationId, baseline: version,
		fingerprint: proposal.fingerprint, patch: patch() });
	await persistAdjustment(run);
}
