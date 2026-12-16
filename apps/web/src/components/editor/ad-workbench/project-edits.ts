import type { EditorCore } from "@/core";
import type { TScene } from "@/timeline/types";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { readSceneElements, timelineRevision } from "@/lib/ad-timeline/receipt";
import { NativeEditConflict, nativeEditTarget, nativeSegmentElements, verifyNativeEditTarget } from "@/lib/ad-timeline/native-project-edit";
import { compareProjectPictures, isProjectObjectRef, matchesProjectRef, projectVersionRef, type ProjectObjectRef } from "../../../../../../rust/ad-script/project-facts";
import { matchesConditionalEdit, matchesConditionWorkingTrack, type CheckedEditCondition } from "../../../../../../rust/ad-script/project-edit-condition";
import { bindPictureEditSelection } from "../../../../../../rust/ad-script/project-edit-selection";
import type { EditWorkerBaseline } from "../../../../../../rust/ad-script/edit-recovery";
import { verifyRetryPermission, type RetryPermission } from "../../../../../../rust/ad-script/rolling-chat";
import { productFactsKey } from "../../../../../../rust/ad-script/semantic-product.mjs";
import type { EditSupplementRef } from "../../../../../../rust/ad-script/worker-execution";
import { canonical } from "../../../../../../rust/ad-script/tool-registry";
import { readSemanticEdits, readSemanticEditChanges, selectSemanticEdit, type SemanticEditRecord } from "./semantic-edit-history";
import { delivered } from "./semantic-io";
import {
	readLatestSemanticVersion, readSemanticPublication, readSemanticRun, readSemanticVersion,
	readSemanticVersionRun, reserveSemanticRun, type SavedSemanticVersion, type SemanticRevisionCheckpoint, type SemanticRun,
} from "./semantic-ledger";
import { verifiedAssetSelection } from "./project-assets";
import { replacementRequirement, replaceProjectSegment } from "../../../../../../rust/ad-script/project-picture-edit";
import { planSemanticPictureEdit } from "../../../../../../rust/ad-script/semantic-picture-edit";
import { projectStepInstruction } from "../../../../../../rust/ad-script/project-turn";
import { semanticEditRequest, versionRestoreConflict } from "../../../../../../rust/ad-script/semantic-edit-request";
import { executeSemanticRevision, nativeShotRequest } from "./semantic-revision-run";
import { api } from "../ad-library/client";
import { saveEditSupplementReceipt } from "./worker-executions";

type Receipt = { name: string; callId: string; status?: string; value: unknown; args?: Record<string, unknown> };
type Mode = "apply" | "propose" | "preview";
type Input = {
	editor: EditorCore; projectId: string; taskId?: string; chatId: string; runId: string;
	message: string; instruction?: string; signal: AbortSignal; status: (detail: string) => void;
	access: Mode; args: Record<string, unknown>; receipts: readonly Receipt[]; proposalId?: string; editCondition?: CheckedEditCondition;
	editSupplement?: EditSupplementRef;
	recoveryBaseline?: EditWorkerBaseline;
	resume?: RetryPermission & { operationId: string; answer?: string; restart?: boolean };
};

class WorkingRevisionConflict extends Error {
	constructor(readonly target: ProjectObjectRef, readonly actualRevision: string) {
		super("工作轨已变化，请重新定位目标。");
	}
}

class ProjectEditIssue extends Error {
	constructor(readonly status: "retryable" | "expired" | "no-match", readonly code: string, detail: string,
		readonly context?: Record<string, unknown>) {
		super(detail);
	}
}

function row(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function replacementProof(input: Input, target: ProjectObjectRef) {
	const { args } = input;
	const edit = { ref: target, elementId: typeof args.elementId === "string" ? args.elementId : undefined,
		actionText: typeof args.actionText === "string" ? args.actionText : undefined,
		visual: args.visual, selectionRef: args.selectionRef };
	const searches = input.receipts.filter(receipt => receipt.name === "project_search_assets");
	const observed = searches.flatMap(receipt => {
		const value = row(receipt.value);
		const proof = verifiedAssetSelection(value);
		const ref = proof?.ref ?? value.ref;
		if (!isProjectObjectRef(ref)) return [];
		const elementId = proof?.nativeTarget?.elementId ?? (typeof value.elementId === "string" ? value.elementId : undefined);
		const visual = proof?.visual ?? (elementId && proof?.segment.targets.map(({ description }) => description).join("；"));
		const usable = receipt.args?.coverage !== "candidate" && value.complete === true && value.outcome === "found" &&
			value.placementScope === (elementId ? "shot" : "segment") && proof?.selection.pictures.length;
		const actionText = typeof receipt.args?.actionText === "string" ? receipt.args.actionText : undefined;
		return [{ callId: receipt.callId, status: receipt.status, proof: usable ? proof : undefined, ref, elementId,
			visual, actionText, sourceScope: row(value.sourceScope) }];
	});
	const { selection, matching, scopedSearch } = bindPictureEditSelection(observed, edit);
	if (selection || matching.length) return selection ?? matching.at(-1);
	if (scopedSearch) {
		const reason = row(searches.find(receipt => receipt.callId === scopedSearch.callId)?.value).reason;
		throw new ProjectEditIssue(scopedSearch.status === "no-match" ? "no-match" : "retryable", "scoped_selection_unavailable",
			typeof reason === "string" && reason.trim() ? reason : "指定素材尚无满足本次要求的查片回执。",
			{ targetRef: target, elementId: edit.elementId, searchCallId: scopedSearch.callId });
	}
}

async function versionFor(ref: ProjectObjectRef) {
	const stored = await readSemanticVersion({ projectId: ref.projectId, taskId: ref.taskId, number: ref.version });
	if (!stored || !matchesProjectRef(stored, ref))
		throw new ProjectEditIssue("expired", "project_reference_changed", "版本或段落已变化，请重新定位。", { targetRef: ref });
	return stored;
}

export async function verifyConditionalEditEvidence(editor: EditorCore, condition: CheckedEditCondition, signal: AbortSignal) {
	const { target, versions, assetRevisions, ordinal, atSec, elementId } = condition;
	const { projectId, taskId } = target;
	const stale = () => new Error("条件查证所用的项目、目标、版本或修订已变化，请重新查询并判断条件。");
	signal.throwIfAborted();
	const [latest] = await Promise.all([readLatestSemanticVersion({ projectId, taskId }), ...versions.map(versionFor)]);
	if (!latest || !matchesProjectRef(latest, target) ||
		ordinal !== undefined && latest.arrangement.segments[ordinal - 1]?.id !== target.segmentId) throw stale();
	if (assetRevisions.length) {
		const skuId = latest.arrangement.copy.skuId;
		const index = await api.command<{ projectId: string; taskId: string; targetSkuId?: string; queryStatus: string;
			outcome: string; publishRevision?: string; unprocessedAssetIds?: string[]; productFacts?: Record<string, unknown> }>({
			projectId, name: "clip_search", input: { protocol: "v3.2", taskId, skuId, terms: [], tags: [] }, signal,
		});
		const facts = await productFactsKey(index.productFacts);
		if (index.projectId !== projectId || index.taskId !== taskId || index.targetSkuId !== skuId ||
			index.queryStatus !== "succeeded" || index.outcome === "unavailable" || index.unprocessedAssetIds?.length ||
			assetRevisions.some(ref => ref.publishRevision !== index.publishRevision || ref.productFactsKey !== facts)) throw stale();
	}
	signal.throwIfAborted();
	const scene = editor.scenes.getActiveSceneOrNull();
	if (!scene || !matchesConditionWorkingTrack(condition, { projectId: editor.project.getActiveOrNull()?.metadata.id,
		sceneId: scene.id, revision: timelineRevision(scene.tracks) }) || elementId &&
		![scene.tracks.main, ...scene.tracks.overlay].some(track => track.elements.some(el => el.id === elementId && el.ad?.rowId === target.segmentId))) throw stale();
	if (atSec !== undefined && target.segmentId) {
		const { shots, subtitles } = readSceneElements(scene, editor.media.getAssets());
		const shot = shots.get(target.segmentId);
		const elements = [...(shot?.segments ?? []), ...subtitles.filter(row => row.segmentId === target.segmentId)];
		if (!elements.some(row => (!elementId || row.elementId === elementId) && row.start <= atSec && atSec < row.start + row.duration) &&
			!(shot?.gap && !elementId && shot.start <= atSec && atSec < shot.start + shot.duration)) throw stale();
	}
}

class UndoBindingError extends Error {
	constructor(readonly receipt: PiWorkbenchReply) { super("撤销对象需要核对。"); }
}

export function bindProjectUndo(records: SemanticEditRecord[], ref: ProjectObjectRef,
	instruction: string, args: Record<string, unknown>) {
	const requested = semanticEditRequest(instruction);
	const expected = requested?.kind === "undo" ? selectSemanticEdit(records, requested.ordinal, requested.filter) : undefined;
	if (requested?.kind === "undo" && !expected)
		throw new UndoBindingError({status:"no-match", value:{code:"undo_no_matching_edit", action:"undo", detail:"此任务的已保存操作中没有与本步骤类型和顺序匹配的调整。"}});
	const record = args.operationId !== undefined ? records.find(r => r.operationId === args.operationId)
		: args.ordinal !== undefined ? records.find(r => r.ordinal === args.ordinal) : expected;
	if (record && (!expected || record === expected) && (args.ordinal === undefined || record.ordinal === args.ordinal) &&
		(!ref.segmentId || record.target?.segmentId === ref.segmentId)) {
		if (record.undoneBy)
			throw new UndoBindingError({status:"no-match", value:{code:"edit_already_undone", action:"undo", detail:`这次修改已由操作 ${record.undoneBy} 撤销。`}});
		return record;
	}
	const candidates = (expected ? [expected] : records).filter(r => !r.undoneBy &&
		(!ref.segmentId || r.target?.segmentId === ref.segmentId)).slice(-8).map(({ordinal, kind, operationId}) => ({ordinal, kind, operationId}));
	const {operationId, ...retryArgs} = args;
	throw new UndoBindingError({status:"unresolved", value:{code:"undo_reference_unresolved", action:"undo",
		detail:candidates.length ? "请选择匹配的历史操作，提供该操作的 ordinal 或 operationId。"
			: "当前版本没有匹配的编辑记录。",
		submitted:{operationId, ordinal:args.ordinal}, candidates,
		...(expected && candidates.length && { retry:{...retryArgs, action:"undo", ordinal:expected.ordinal} }),
	}});
}

type Condition = { left: ProjectObjectRef; right: ProjectObjectRef; onlyChangedSegmentIds: string[]; receiptId: string };
async function checkCondition(condition: Condition, target: ProjectObjectRef, source?: ProjectObjectRef, wholeVersion = false, getLive?: () => TScene | null) {
	const [left, right] = await Promise.all([versionFor(condition.left), versionFor(condition.right)]);
	if (![left, right].some(v => matchesProjectRef(v, target)) || (source && ![left, right].some(v => matchesProjectRef(v, source))))
		throw new Error("比较回执与本次调整所用的版本不一致。");
	const live = getLive?.();
	if (getLive && live?.id !== target.sceneId) throw new Error("当前工作轨已切换，原比较条件需要重新核对。");
	const working = (stored: SavedSemanticVersion) => {
		const scene = live && matchesProjectRef(stored, target) ? live : stored.snapshot.scene;
		if (scene !== live && !scene.tracks.main.adSemanticGeneration?.nativeEdit) return stored;
		const segmentElements = nativeSegmentElements(scene, stored.arrangement);
		const known = new Set(segmentElements.flatMap(({pictures}) => pictures.map(({elementId}) => elementId)));
		if (scene.tracks.main.elements.some(({ id }) => !known.has(id)))
			throw new Error("最新轨道有未归入文案段的画面，无法确认当前版本差异只在指定范围。请先查证这些画面。");
		return { ...stored, segmentElements };
	};
	const actual = compareProjectPictures(working(left), working(right));
	const expected = condition.onlyChangedSegmentIds;
	if (!actual.complete || !expected.length || expected.length !== actual.changedSegmentIds.length ||
		!expected.every(id => actual.changedSegmentIds.includes(id)) ||
		(!wholeVersion && (!target.segmentId || !expected.includes(target.segmentId))))
		throw new Error("实际画面差异未满足指定范围，或有未能核实的段落。");
}

function comparison(input: Input, target: ProjectObjectRef): Condition | undefined {
	const { conditionRef, onlyChangedSegmentIds } = input.args;
	if (onlyChangedSegmentIds === undefined) return;
	const receipt = input.receipts.find(item => item.name === "project_compare" && item.callId === conditionRef);
	const { left, right } = row(receipt?.value);
	if (!receipt || !isProjectObjectRef(left) || !isProjectObjectRef(right) ||
		left.projectId !== target.projectId || right.projectId !== target.projectId || left.taskId !== target.taskId || right.taskId !== target.taskId ||
		!Array.isArray(onlyChangedSegmentIds) || !onlyChangedSegmentIds.length || !onlyChangedSegmentIds.every(id => typeof id === "string") ||
		new Set(onlyChangedSegmentIds).size !== onlyChangedSegmentIds.length)
		throw new ProjectEditIssue("retryable", "edit_condition_reference_missing", "缺少对应的条件回执或段落范围。");
	return { left, right, onlyChangedSegmentIds, receiptId: receipt.callId };
}

async function prepare(input: Input, baseline: SavedSemanticVersion, ref: ProjectObjectRef, preview: boolean, instruction: string) {
	const { args } = input;
	const segment = baseline.arrangement.segments.find(item => item.id === ref.segmentId);
	const edit = { baselineRevision: ref.revision, baselineVersion: ref.version, baselineSceneId: ref.sceneId };
	if (args.action === "restore") {
		const source = args.sourceRef;
		if (ref.segmentId || args.elementId !== undefined || !isProjectObjectRef(source) || source.segmentId ||
			source.projectId !== ref.projectId || source.taskId !== ref.taskId || source.version >= ref.version)
			throw new Error("整版恢复需要当前保存版和同一任务历史保存版的完整版本引用。");
		await versionFor(source);
		return { ...edit, restoreSource: source, request: { kind: "restore", sourceVersion: source.version, preview } } satisfies SemanticRevisionCheckpoint;
	}
	if (args.action === "undo") {
		const records = await readSemanticEdits(ref);
		const record = bindProjectUndo(records, ref, instruction, args);
		const original = await readSemanticVersion({ projectId: ref.projectId, taskId: ref.taskId, number: record.version });
		const patch = original?.edit?.nativePatch;
		return { ...edit, ...(patch && { nativePatch: { before: patch.after, after: patch.before } }),
			request: { kind: "undo", operationId: record.operationId, ordinal: record.ordinal, preview } } satisfies SemanticRevisionCheckpoint;
	}
	if (!segment) throw new ProjectEditIssue("retryable", "edit_segment_missing", "缺少定位后的文案段引用。");
	const target = { segmentId: segment.id };
	const scene = input.editor.scenes.getActiveSceneOrNull();
	const localKind = args.action === "subtitle" ? "subtitle" : args.action === "replace" || args.action === "reference" ? "picture" : undefined;
	const elementId = typeof args.elementId === "string" ? args.elementId : undefined;
	const local = localKind && scene ? nativeEditTarget(scene, localKind, segment.id, segment.timeline, elementId) : undefined;
	if (args.action === "subtitle" || args.action === "copy") {
		if (typeof args.text !== "string") throw new ProjectEditIssue("retryable", "replacement_text_missing", "缺少替换文字。");
		if (args.action === "copy") {
			const original = typeof args.original === "string" && args.original.length ? args.original : segment.text;
			const start = segment.text.indexOf(original);
			if (start < 0 || segment.text.lastIndexOf(original) !== start) throw new Error("采用稿中未能唯一定位待改的实际原文。");
			return { ...edit, target, range: { start: segment.range.start + start, end: segment.range.start + start + original.length },
				request: { kind: "copy", original, replacement: args.text, preview } } satisfies SemanticRevisionCheckpoint;
		}
		const segmentNumber = baseline.arrangement.segments.indexOf(segment) + 1;
		const original = typeof args.original === "string" && args.original.length ? args.original : undefined;
		if (!local) throw new Error("请先打开当前工作轨并定位实际字幕。");
		const liveText = local.before.flatMap(({element}) => element.type === "text" ? [String(element.params.content ?? "")] : []);
		if (elementId || original && original.trim() !== liveText.join("").trim()) {
			const matches = liveText.flatMap((text, index) => !original || text.includes(original) && text.indexOf(original) === text.lastIndexOf(original) ? [index] : []);
			if (matches.length !== 1) throw new Error("请在当前工作轨唯一定位待替换的字幕原句或指定字幕元素。");
			const index = matches[0];
			const element = local.before[index].element;
			const range = element.ad?.copyRange;
			const nativeSubtitleText = original ? liveText[index].replace(original, () => args.text as string) : args.text;
			return { ...edit, target: { ...target, elementId: element.id }, range, nativeSubtitleText,
				nativeTarget: nativeEditTarget(scene!, "subtitle", segment.id, segment.timeline, element.id),
				request: { kind: "subtitle", target: original ? { original } : { segmentNumber }, replacement: args.text, preview } } satisfies SemanticRevisionCheckpoint;
		}
		return { ...edit, target, nativeTarget: local, nativeSubtitleText: args.text,
			request: { kind: "subtitle", target: { segmentNumber }, replacement: args.text, preview } } satisfies SemanticRevisionCheckpoint;
	}
	if (!local || elementId && !segment.pictures.some(({ pictureId }) => local.before[0].element.ad?.pictureId === pictureId))
		throw new Error("没有找到能与该段对应的目标画面。请从工作轨选择已标识的画面或明确更换整段。");
	const picture = elementId ? { target: { ...target, elementId }, nativeTarget: local }
		: { target, nativeTarget: local, segmentPictureIds: local.before.map(({ element }) => element.id) };
	if (args.action === "replace" && typeof args.visual === "string" && args.visual.trim())
		return { ...edit, ...picture, requestedVisual: args.visual.trim(), request: { kind: "replace", target: {}, preview } } satisfies SemanticRevisionCheckpoint;
	if (args.action === "reference" && isProjectObjectRef(args.sourceRef) && args.sourceRef.segmentId &&
		args.sourceRef.projectId === ref.projectId && args.sourceRef.taskId === ref.taskId &&
		(args.sourceRef.version !== ref.version || args.sourceRef.segmentId !== ref.segmentId) && !elementId) {
		await versionFor(args.sourceRef);
		return { ...edit, ...picture, sourceSegmentId: args.sourceRef.segmentId, request: { kind: "reference", target: {}, source: {}, sourceVersion: args.sourceRef.version, preview } } satisfies SemanticRevisionCheckpoint;
	}
	throw new ProjectEditIssue("retryable", "picture_edit_input_missing", args.action === "replace"
		? "缺少换片要求或匹配的查片回执。" : "缺少历史段落引用或目标范围。");
}

async function editProject(input: Input): Promise<PiWorkbenchReply> {
	const { args, projectId, chatId, runId, message, signal, editor } = input;
	const instruction = input.instruction ?? projectStepInstruction(message, args.actionText);
	const requested = semanticEditRequest(instruction);
	if (args.action !== "undo" && requested?.kind === "undo")
		throw new Error("用户要撤销一次已保存的修改。请读取该任务的操作历史并使用 action=undo，保留原操作与撤销版本的关联。");
	if (args.action !== "restore" && requested?.kind === "restore")
		throw new Error("本步骤委托恢复整个保存版，请定位当前版本与指定历史版本并使用 restore。");
	if (args.sourceRef !== undefined && args.action !== "reference" && args.action !== "restore")
		throw new Error("历史段落画面通过 reference 引用，整版快照通过 restore 引用。");
	const taskId = input.taskId ?? (isProjectObjectRef(args.targetRef) ? args.targetRef.taskId : undefined);
	signal.throwIfAborted();
	if (!projectId || !taskId || !chatId || !runId || !message.trim()) throw new Error("请先确定请求所属工程、任务和会话。");
	if (!["apply","propose","preview"].includes(input.access)) throw new Error("缺少可核验的编辑权限。");
	const mode = input.access === "preview" || args.mode === "preview" ? "preview" :
		input.access === "propose" || args.mode === "propose" ? "propose" : "apply";
	const confirming = args.action === "confirm";
	if (args.action === "restore" && isProjectObjectRef(args.sourceRef) && isProjectObjectRef(args.targetRef)) {
		const conflict = versionRestoreConflict(instruction, args.sourceRef.version, args.targetRef.version, { mode, message, delegated: true });
		if (conflict) return {status:"unresolved", value:{code:"restore_scope_unconfirmed", action:args.action, detail:conflict}};
	}
	if (confirming && (mode !== "apply" || !input.proposalId || args.proposalId !== input.proposalId)) throw new Error("当前回合未绑定可确认的提案。");

	const signature = canonical({ args, mode, message, runId, chatId, projectId, taskId });
	const stepId = typeof args.stepId === "string" && /^[\p{L}\p{N}_-]{1,64}$/u.test(args.stepId) ? args.stepId :
		Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature))),
			byte => byte.toString(16).padStart(2, "0")).join("");
	const operationId = confirming ? input.proposalId + "/confirmed" : runId + "/edit/" + stepId;
	const prior = await readSemanticRun({ projectId, operationId });
	if (input.resume && (!prior || prior.workflow !== "rolling-v3.6.2" || operationId !== input.resume.operationId))
		throw new ProjectEditIssue("expired", "edit_checkpoint_changed", "原调整检查点已失效，请核对项目任务。");
	if (input.resume) verifyRetryPermission(input.resume, prior?.rolling?.core);
	if (prior && (prior.edit?.projectStep?.signature !== signature || prior.taskId !== taskId || prior.chatId !== chatId))
		throw new ProjectEditIssue("retryable", "edit_step_conflict", "步骤 ID 已绑定其他调整，请核对原回执。", { operationId });
	const result = async (card: NonNullable<Awaited<ReturnType<typeof readSemanticPublication>>>) => {
		const delivery = await delivered({projectId,card});
		const version = await readSemanticVersion({projectId, taskId, number:card.number}).catch(() => undefined);
		if (!version?.edit || version.operationId !== operationId) return { ...delivery, operationId };
		const edit = await readSemanticEditChanges({projectId,taskId},
			{operationId, version:card.number, baselineVersion:version.edit.baselineVersion}).catch(() => undefined);
		const supplement = version.edit.editSupplement;
		const applied = supplement && edit?.changes.length && await saveEditSupplementReceipt(supplement,
			{ projectId, taskId, operationId, sceneId: card.sceneId, version: card.number }).catch(() => undefined);
		return { ...delivery, operationId, ...(edit && { edit }), ...(applied && supplement && { appliedSupplementRef: supplement.messageId }) };
	};
	const saved = prior && await readSemanticPublication({ projectId, operationId });
	if (saved) return { status: "completed", value: await result(saved) };

	const proposal = confirming ? await readSemanticRun({ projectId, operationId: input.proposalId! }) : undefined;
	if (confirming && (!proposal?.arrangement || proposal.chatId !== chatId || proposal.taskId !== taskId ||
		!proposal.edit?.projectStep || !proposal.edit.request.preview || proposal.edit.reviewOnly))
		throw new Error("找不到当前会话中可执行的待确认提案。");
	if (confirming && proposal?.edit?.request.kind === "restore") {
		const conflict = versionRestoreConflict(instruction, proposal.edit.request.sourceVersion, proposal.edit.baselineVersion,
			{ mode, confirming, message, delegated: true });
		if (conflict) return {status:"unresolved", value:{code:"restore_scope_unconfirmed", action:args.action, detail:conflict}};
	}
	const implicitUndoVersion = args.action === "undo" && args.targetRef === undefined
		? await readLatestSemanticVersion({projectId, taskId}) : undefined;
	const target = confirming && proposal?.edit ? {
		projectId, taskId, sceneId: proposal.edit.baselineSceneId, revision: proposal.edit.baselineRevision, version: proposal.edit.baselineVersion,
		...(proposal.edit.target && {segmentId:proposal.edit.target.segmentId}),
	} : implicitUndoVersion ? projectVersionRef(implicitUndoVersion) : args.targetRef;
	if (!isProjectObjectRef(target) || target.projectId !== projectId || target.taskId !== taskId) {
		throw new ProjectEditIssue("retryable", "edit_target_invalid", args.action === "restore"
			? "缺少当前保存版引用。"
			: "缺少有效目标引用。");
	}
	const baseline = await versionFor(target);
	const source = proposal?.edit?.restoreSource ?? prior?.edit?.restoreSource ??
		(isProjectObjectRef(args.sourceRef) ? args.sourceRef : undefined);
	const restoring = args.action === "restore" || proposal?.edit?.request.kind === "restore" || prior?.edit?.request.kind === "restore";
	const verifyLiveRevision = async (edit?: SemanticRevisionCheckpoint, planningLocal = false) => {
		signal.throwIfAborted();
		const active = editor.scenes.getActiveSceneOrNull();
		if (editor.project.getActiveOrNull()?.metadata.id !== projectId || active?.id !== baseline.sceneId)
			throw new ProjectEditIssue("expired", "working_scene_changed", "项目或场景已切换，请重新定位。", { targetRef: target });
		const liveRevision = timelineRevision(active.tracks);
		if (input.recoveryBaseline && (!matchesProjectRef(baseline, input.recoveryBaseline.version) ||
			liveRevision !== input.recoveryBaseline.workingRevision))
			throw new ProjectEditIssue("expired", "recovery_baseline_changed", "续接基线已变化，请重新定位。", { targetRef: target });
		if (edit?.nativeTarget) verifyNativeEditTarget(active, edit.nativeTarget);
		else if (!edit?.nativePatch && !planningLocal && liveRevision !== target.revision) throw new WorkingRevisionConflict(target, liveRevision);
		const latest = await readLatestSemanticVersion({projectId,taskId});
		if (latest?.number !== target.version)
			throw new ProjectEditIssue("expired", "latest_version_changed", "保存版本已变化，请重新定位。",
				{ targetRef: target, ...(latest && { currentVersion: projectVersionRef(latest) }) });
	};
	if (!prior?.arrangement && !prior?.rolling?.core.pending) await verifyLiveRevision(proposal?.edit ?? prior?.edit, !confirming &&
		["replace", "reference", "subtitle", "undo"].includes(String(args.action)));
	const observedCondition = prior?.edit?.handoffCondition ?? proposal?.edit?.handoffCondition ?? input.editCondition;
	const handoffCondition = observedCondition && matchesConditionalEdit(observedCondition, target,
		confirming ? proposal?.edit?.target?.elementId : args.elementId) ? observedCondition : undefined;
	if (handoffCondition?.outcome === "not_met") {
		const current = await verifyConditionalEditEvidence(editor, handoffCondition, signal).then(() => true, () => false);
		signal.throwIfAborted();
		if (current) return { status: "no-match", value: { code: "edit_condition_not_met", detail: handoffCondition.reason, target } };
	}
	const binding = args.action === "replace" && !prior ? replacementProof(input, target) : undefined;
	const verification = binding?.proof;
	const savedEdit = proposal?.edit ?? prior?.edit;
	const condition = savedEdit ? savedEdit.projectCondition : comparison(input, target);
	const verifiedVisual = binding?.visual;
	const prepareInput = verifiedVisual ? { ...input, args: { ...args, visual: verifiedVisual } } : input;
	const edit: SemanticRevisionCheckpoint = prior?.edit ?? (proposal?.edit ? {
		...proposal.edit, proposalId: proposal.operationId, request: { ...proposal.edit.request, preview: false },
	} : await prepare(prepareInput, baseline, target, mode !== "apply", instruction));
	const verifyProjectGrant = async () => {
		await verifyLiveRevision(edit);
		if (restoring && source) await versionFor(source);
		if (condition) await checkCondition(condition, target, source, restoring,
			edit.nativeTarget ? () => editor.scenes.getActiveSceneOrNull() : undefined);
	};
	// Unknown writes must first be checked against the operation marker. Any
	// subsequent write still has to pass verifyProjectGrant in the revision writer.
	if (!prior?.arrangement && !prior?.rolling?.core.pending) await verifyProjectGrant();
	edit.projectStep = { messageId: runId, stepId, signature };
	edit.projectCondition = condition;
	edit.handoffCondition = handoffCondition;
	if (!prior && !proposal && input.editSupplement) edit.editSupplement = input.editSupplement;
	edit.reviewOnly = mode === "preview";
	let verifiedArrangement = proposal?.arrangement;
	if (verification) {
		const segment = baseline.arrangement.segments.find(item => item.id === target.segmentId);
		if (!segment || verifiedVisual !== edit.requestedVisual || !edit.requestedVisual)
			throw new ProjectEditIssue("retryable", "selection_scope_changed", "查片要求或目标已变化，请重新查证。");
		let placed = verification.selection.pictures;
		if (edit.nativeTarget?.elementId) {
			const checked = verification.nativeTarget;
			if (!checked || checked.elementId !== edit.nativeTarget.elementId)
				throw new ProjectEditIssue("retryable", "selection_target_mismatch", "请查证同一工作轨镜头。");
			verifyNativeEditTarget(editor.scenes.getActiveSceneOrNull()!, checked);
			const plan = planSemanticPictureEdit({ ...nativeShotRequest(baseline, edit.nativeTarget), selection: verification.selection });
			verifiedArrangement = plan.arrangement;
			placed = plan.arrangement.segments.find(row => row.id === target.segmentId)!.selection.pictures
				.filter(item => plan.changes.pictureIds.includes(item.id));
		} else {
			if (!edit.segmentPictureIds || verification.nativeTarget)
				throw new ProjectEditIssue("retryable", "selection_scope_mismatch", "整段换片需要整段查片回执。");
			const requirement = replacementRequirement(segment, edit.requestedVisual, segment.criteriaRevision + 1);
			if (canonical(requirement.targets) !== canonical(verification.segment.targets))
				throw new ProjectEditIssue("expired", "selection_criteria_changed", "画面要求已变化，请重新查证。");
			verifiedArrangement = replaceProjectSegment(baseline.arrangement, requirement, verification.selection);
		}
		edit.summary = placed.map(({source,reason}) =>
			`${source.sourceName} 原片 ${source.sourceIn}–${source.sourceOut} 秒 · ${reason}`).join("\n");
	}
	const origin = prior ?? await readSemanticVersionRun(baseline);
	if (!origin) throw new Error("当前版本的制作运行或素材范围无法核实。");
	const seed = {
		workflow: "rolling-v3.6.2" as const, projectSlots: origin.projectSlots, taskAssetScope: origin.taskAssetScope,
		projectId, taskId, chatId, operationId, sceneId: crypto.randomUUID(), instruction: message,
		sourceUserMessageId: runId, productionId: origin.productionId, productId: origin.productId,
		skuId: baseline.arrangement.copy.skuId, mediaTaskId: baseline.arrangement.mediaTaskId, durationConstraint: origin.durationConstraint,
		request: { mode: "adopt" as const, copy: baseline.arrangement.copy }, edit, arrangement: verifiedArrangement,
		...(proposal && { n4SkillVersion: proposal.n4SkillVersion, n4SkillFingerprint: proposal.n4SkillFingerprint, selectionTraces: proposal.selectionTraces }),
		...(binding && verification && target.segmentId && { n4SkillVersion: verification.skillVersion, n4SkillFingerprint: verification.skillFingerprint,
			selectionTraces: { [target.segmentId]: { selection: verification.selection, operationId: verification.operationId, callId: binding.callId } } }),
	};
	const run: SemanticRun = prior ?? (mode === "preview" ? { ...seed, copyRevision: baseline.arrangement.copy.revision + 1 } :
		await reserveSemanticRun(seed, baseline.arrangement.copy.revision));
	if (run.edit?.projectStep?.signature !== signature)
		throw new ProjectEditIssue("retryable", "edit_step_conflict", "步骤 ID 已绑定其他调整，请核对原回执。", { operationId });
	const reply = await executeSemanticRevision({ run, editor, signal, status: input.status, verifyProjectGrant,
		answer: input.resume?.answer, restart: input.resume?.restart, retryWrite: input.resume?.retryWrite });
	if ("semanticCard" in reply && reply.semanticCard) return { status: "completed", value: await result(reply.semanticCard) };
	if (run.rolling?.core.wait) return { status: "waiting", value: { ...reply, operationId, taskId,
		rollingWait: run.rolling.core.wait.kind, detail: run.rolling.core.wait.reason } };
	if (run.workbenchWait?.reason === "footage") return { status: "no-match", value: { ...reply, operationId, evidence: "no-verified-footage", target, visual: run.edit.requestedVisual } };
	if ("semanticWaiting" in reply && reply.semanticWaiting) return {status:"waiting",value:{...reply,operationId}};
	return { status: mode === "apply" ? "waiting" : "completed", value: { ...reply, operationId, mode, target, condition } };
}

/** Re-enter the original project tool, including its scope and live-version checks. */
export async function resumeProjectEdit({ run, editor, signal, status, answer, restart, retryWrite, retryIntent }: RetryPermission & {
	run: SemanticRun; editor: EditorCore; signal: AbortSignal; status: Input["status"];
	answer?: string; restart?: boolean;
}) {
	const step = run.edit?.projectStep;
	if (!step || run.edit?.reviewOnly) throw new Error("未找到可恢复的原项目调整。");
	const request = row(JSON.parse(step.signature));
	const args = row(request.args);
	const { projectId, taskId, chatId, instruction: message, operationId } = run;
	const runId = step.messageId;
	const mode = request.mode;
	if ((mode !== "apply" && mode !== "propose") ||
		canonical({ args, mode, message, runId, chatId, projectId, taskId }) !== step.signature)
		throw new Error("原项目、调整要求或授权范围已变化，请重新定位。");
	const result = await editProject({
		editor, signal, status, args, projectId, taskId, chatId, runId, message, access: mode, receipts: [],
		proposalId: run.edit?.proposalId, resume: { operationId, answer, restart, retryWrite, retryIntent },
	});
	const value = row(result.value);
	if (typeof value.text !== "string") throw new Error(String(value.detail ?? "原调整尚未取得明确回执。"));
	return { text: value.text, semanticTaskId: taskId,
		semanticCard: (value as { semanticCard?: import("./semantic-ledger").SemanticCard }).semanticCard,
		semanticProposal: typeof value.semanticProposal === "string" ? value.semanticProposal : undefined,
		semanticWaiting: result.status !== "completed" || value.semanticWaiting === true };
}

export async function executeProjectEdit(input: Input): Promise<PiWorkbenchReply> {
	try { return await editProject(input); }
	catch (error) {
		if (input.signal.aborted)
			return { status: "cancelled", value: { code: "edit_cancelled", detail: "本次编辑已取消。", action: input.args.action } };
		if (error instanceof UndoBindingError) return error.receipt;
		if (error instanceof ProjectEditIssue) return { status: error.status, value: {
			code: error.code, detail: error.message, action: input.args.action, ...error.context,
		} };
		if (error instanceof NativeEditConflict) return { status: "expired", value: { code: "working_target_changed",
			detail: error.message, action: input.args.action, segmentId: error.segmentId, candidates: error.candidates } };
		if (error instanceof WorkingRevisionConflict)
			return {status:"expired",value:{code:"working_revision_changed",detail:error.message,action:input.args.action,
				targetRef:error.target,segmentId:error.target.segmentId,expectedRevision:error.target.revision,actualRevision:error.actualRevision}};
		return { status: "unresolved", value: { code: "edit_failed",
			detail: error instanceof Error ? error.message : "工程调整未完成。", action: input.args.action } };
	}
}
