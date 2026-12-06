import { mayNameSourceFile } from "../../../../../../rust/ad-script/project-source-scope";
import type { EditorCore } from "@/core";
import type { TScene } from "@/timeline/types";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { readSceneElements, timelineRevision } from "@/lib/ad-timeline/receipt";
import { NativeEditConflict, nativeEditTarget, nativeSegmentElements, verifyNativeEditTarget } from "@/lib/ad-timeline/native-project-edit";
import { compareProjectPictures, isProjectObjectRef, matchesProjectRef, projectVersionRef, type ProjectObjectRef } from "../../../../../../rust/ad-script/project-facts";
import { matchesConditionalEdit, matchesConditionWorkingTrack, type CheckedEditCondition } from "../../../../../../rust/ad-script/project-edit-condition";
import type { EditWorkerBaseline } from "../../../../../../rust/ad-script/edit-recovery";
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
import { canVerifyFootageCondition, replacementRequirement, replaceProjectSegment } from "../../../../../../rust/ad-script/project-picture-edit";
import { planSemanticPictureEdit } from "../../../../../../rust/ad-script/semantic-picture-edit";
import { canVerifyPictureChange, checkNamedChangeScope, hasProjectCondition, projectStepInstruction } from "../../../../../../rust/ad-script/project-turn";
import { semanticEditRequest, versionRestoreConflict } from "../../../../../../rust/ad-script/semantic-edit-request";
import { executeSemanticRevision, nativeShotRequest } from "./semantic-revision-run";
import { api } from "../ad-library/client";
import { saveEditSupplementReceipt } from "./worker-executions";

type Receipt = { name: string; callId: string; status?: string; value: unknown };
type Mode = "apply" | "propose" | "preview";
type Input = {
	editor: EditorCore; projectId: string; taskId?: string; chatId: string; runId: string;
	message: string; instruction?: string; signal: AbortSignal; status: (detail: string) => void;
	access: Mode; args: Record<string, unknown>; receipts: readonly Receipt[]; proposalId?: string; editCondition?: CheckedEditCondition;
	editSupplement?: EditSupplementRef;
	recoveryBaseline?: EditWorkerBaseline;
};

class WorkingRevisionConflict extends Error {
	constructor(readonly target: ProjectObjectRef, readonly actualRevision: string) {
		super(`目标 ${target.segmentId ?? "工作轨"} 原先读取的修订为 ${target.revision}，当前手动工作轨已变更为 ${actualRevision}。保留了当前修改，可读取 working_track 核对差异。`);
	}
}

function row(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Only accept typed references from domain receipts. A user's manuscript may itself contain JSON. */
function receiptRows(value: unknown) {
	const data = row(value);
	return [data, ...(Array.isArray(data.rows) ? data.rows.map(row) : [])];
}
export function hasReadRef(receipts: readonly Receipt[], ref: ProjectObjectRef) {
	return receipts.some(({ name, status, value }) => {
		if (name === "context_get") {
			const current = row(row(value).currentVersion).ref;
			return status === "completed" && isProjectObjectRef(current) && !current.segmentId && canonical(current) === canonical(ref);
		}
		if (name === "project_search_assets") {
			const source = verifiedAssetSelection(value)?.ref;
			return source !== undefined && canonical(source) === canonical(ref);
		}
		if (name === "project_compare") {
			const compared = row(value);
			const changes = Array.isArray(compared.changes) ? compared.changes.map(row) : [];
			const refs = [compared.left, compared.right, ...changes.flatMap(change => [change.leftRef, change.rightRef])];
			return refs.some(candidate => isProjectObjectRef(candidate) && canonical(candidate) === canonical(ref));
		}
		return (name === "project_locate" || name === "project_read") &&
			receiptRows(value).some(item => canonical(item.ref) === canonical(ref));
	});
}

async function versionFor(ref: ProjectObjectRef) {
	const stored = await readSemanticVersion({ projectId: ref.projectId, taskId: ref.taskId, number: ref.version });
	if (!stored || !matchesProjectRef(stored, ref)) throw new Error("工程引用的版本或段落已变化，请重新读取。");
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

export function bindProjectUndo(records: SemanticEditRecord[], ref: ProjectObjectRef, receipts: readonly Receipt[],
	instruction: string, args: Record<string, unknown>) {
	const requested = semanticEditRequest(instruction);
	const expected = requested?.kind === "undo" ? selectSemanticEdit(records, requested.ordinal, requested.filter) : undefined;
	if (requested?.kind === "undo" && !expected)
		throw new UndoBindingError({status:"no-match", value:{code:"undo_no_matching_edit", action:"undo", detail:"此任务的已保存操作中没有与本步骤类型和顺序匹配的调整。"}});
	const observed = new Set<string>();
	for (const receipt of receipts) {
		const value = row(receipt.value);
		const history = value.ref;
		if (receipt.name !== "project_read" || receipt.status !== "completed" || value.field !== "history" || !isProjectObjectRef(history) ||
			history.projectId !== ref.projectId || history.taskId !== ref.taskId || history.version !== ref.version ||
			history.sceneId !== ref.sceneId || history.revision !== ref.revision || !Array.isArray(value.rows)) continue;
		for (const item of value.rows) if (typeof item?.operationId === "string") observed.add(item.operationId);
	}
	const record = args.operationId !== undefined ? records.find(r => r.operationId === args.operationId)
		: args.ordinal !== undefined ? records.find(r => r.ordinal === args.ordinal) : expected;
	if (record && (!expected || record === expected) && (args.ordinal === undefined || record.ordinal === args.ordinal) &&
		(!ref.segmentId || record.target?.segmentId === ref.segmentId) &&
		(observed.has(record.operationId) || (expected === record && args.operationId === record.operationId))) {
		if (record.undoneBy)
			throw new UndoBindingError({status:"no-match", value:{code:"edit_already_undone", action:"undo", detail:`这次修改已由操作 ${record.undoneBy} 撤销。`}});
		return record;
	}
	const candidates = (expected ? [expected] : records).filter(r => observed.has(r.operationId) && !r.undoneBy &&
		(!ref.segmentId || r.target?.segmentId === ref.segmentId)).slice(-8).map(({ordinal, kind, operationId}) => ({ordinal, kind, operationId}));
	const {operationId, ...retryArgs} = args;
	throw new UndoBindingError({status:"unresolved", value:{code:"undo_reference_unresolved", action:"undo",
		detail:candidates.length ? "请从本轮已读的编辑历史选取匹配行，传该行的 ordinal 或完整 operationId。stepId 标识本次新的撤销操作。"
			: "请用当前保存版引用读取 project_read(field=history)，选择实际操作所在页再撤销。",
		submitted:{operationId, ordinal:args.ordinal}, candidates,
		...(expected && candidates.length && { retry:{...retryArgs, action:"undo", ordinal:expected.ordinal} }),
	}});
}

type Condition = { left: ProjectObjectRef; right: ProjectObjectRef; onlyChangedSegmentIds: string[]; receiptId: string; instruction?: string };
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
	if (condition.instruction) checkNamedChangeScope(condition.instruction, expected,
		(matchesProjectRef(left, target) ? left : right).arrangement.segments);
	if (!actual.complete || !expected.length || expected.length !== actual.changedSegmentIds.length ||
		!expected.every(id => actual.changedSegmentIds.includes(id)) ||
		(!wholeVersion && (!target.segmentId || !expected.includes(target.segmentId))))
		throw new Error("实际画面差异未满足指定范围，或有未能核实的段落。");
}

function comparison(input: Input, target: ProjectObjectRef, instruction: string): Condition | undefined {
	const { conditionRef, onlyChangedSegmentIds } = input.args;
	const hasCondition = hasProjectCondition(instruction);
	if (input.args.action === "replace" && typeof conditionRef === "string" && conditionRef === input.args.selectionRef &&
		onlyChangedSegmentIds === undefined && (!hasCondition || canVerifyFootageCondition(instruction))) {
		const receipt = input.receipts.find(r => r.callId === conditionRef && r.name === "project_search_assets" && r.status === "completed");
		const selected = verifiedAssetSelection(receipt?.value);
		if (!selected || canonical(selected.ref) !== canonical(target) || !selected.selection.pictures.length)
			throw new Error("该查证回执未证实目标段存在可采用的素材。");
		return;
	}
	if (!conditionRef && onlyChangedSegmentIds === undefined) {
		if (hasCondition)
			throw new Error("此步骤包含执行条件，请先取得覆盖该条件的工具回执。对于独立事项，用 actionText 提交该事项的完整原句。");
		return;
	}
	if (hasCondition && !canVerifyPictureChange(instruction))
		throw new Error("版本比较只能核对各段实际画面、顺序与原片区间的变化。当前条件仍需要与它相符的工程证据。");
	const receipt = input.receipts.find(item => item.name === "project_compare" && item.callId === conditionRef);
	const { left, right } = row(receipt?.value);
	if (!receipt || !isProjectObjectRef(left) || !isProjectObjectRef(right) ||
		left.projectId !== target.projectId || right.projectId !== target.projectId || left.taskId !== target.taskId || right.taskId !== target.taskId ||
		!Array.isArray(onlyChangedSegmentIds) || !onlyChangedSegmentIds.length || !onlyChangedSegmentIds.every(id => typeof id === "string") ||
		new Set(onlyChangedSegmentIds).size !== onlyChangedSegmentIds.length)
		throw new Error("条件所需的比较、前置步骤或段落范围缺失。");
	return { left, right, onlyChangedSegmentIds, receiptId: receipt.callId, instruction };
}

async function prepare(input: Input, baseline: SavedSemanticVersion, ref: ProjectObjectRef, preview: boolean, instruction: string) {
	const { args } = input;
	const segment = baseline.arrangement.segments.find(item => item.id === ref.segmentId);
	const edit = { baselineRevision: ref.revision, baselineVersion: ref.version, baselineSceneId: ref.sceneId };
	if (args.action === "restore") {
		const source = args.sourceRef;
		if (ref.segmentId || args.elementId !== undefined || !isProjectObjectRef(source) || source.segmentId ||
			source.projectId !== ref.projectId || source.taskId !== ref.taskId || source.version >= ref.version ||
			!hasReadRef(input.receipts, source))
			throw new Error("整版恢复需要当前保存版和同一任务历史保存版的完整版本引用。请用 project_locate(kind=versions) 核对。段落画面使用 reference。");
		await versionFor(source);
		return { ...edit, restoreSource: source, request: { kind: "restore", sourceVersion: source.version, preview } } satisfies SemanticRevisionCheckpoint;
	}
	if (args.action === "undo") {
		const records = await readSemanticEdits(ref);
		const record = bindProjectUndo(records, ref, input.receipts, instruction, args);
		const original = await readSemanticVersion({ projectId: ref.projectId, taskId: ref.taskId, number: record.version });
		const patch = original?.edit?.nativePatch;
		return { ...edit, ...(patch && { nativePatch: { before: patch.after, after: patch.before } }),
			request: { kind: "undo", operationId: record.operationId, ordinal: record.ordinal, preview } } satisfies SemanticRevisionCheckpoint;
	}
	if (!segment) throw new Error("该动作需要已定位的文案段引用。");
	const target = { segmentId: segment.id };
	const scene = input.editor.scenes.getActiveSceneOrNull();
	const localKind = args.action === "subtitle" ? "subtitle" : args.action === "replace" || args.action === "reference" ? "picture" : undefined;
	const elementId = typeof args.elementId === "string" ? args.elementId : undefined;
	const local = localKind && scene ? nativeEditTarget(scene, localKind, segment.id, segment.timeline, elementId) : undefined;
	if (args.action === "subtitle" || args.action === "copy") {
		if (typeof args.text !== "string") throw new Error("缺少替换文字。");
		if (args.action === "copy") {
			const original = args.original;
			const start = typeof original === "string" && original.length ? segment.text.indexOf(original) : -1;
			if (typeof original !== "string" || start < 0 || segment.text.lastIndexOf(original) !== start) throw new Error("采用稿中未能唯一定位待改的实际原文。");
			return { ...edit, target, range: { start: segment.range.start + start, end: segment.range.start + start + original.length },
				request: { kind: "copy", original, replacement: args.text, preview } } satisfies SemanticRevisionCheckpoint;
		}
		const segmentNumber = baseline.arrangement.segments.indexOf(segment) + 1;
		const stated = semanticEditRequest(instruction);
		const wholeSegment = stated?.kind === "subtitle" && "segmentNumber" in stated.target &&
			stated.target.segmentNumber === segmentNumber && stated.replacement === args.text;
		const original = typeof args.original === "string" && args.original.length ? args.original : undefined;
		if (!local) throw new Error("请先打开当前工作轨并定位实际字幕。");
		const liveText = local.before.flatMap(({element}) => element.type === "text" ? [String(element.params.content ?? "")] : []);
		if (elementId || original && !wholeSegment && original.trim() !== liveText.join("").trim()) {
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
		args.sourceRef.projectId === ref.projectId && args.sourceRef.taskId === ref.taskId && args.sourceRef.version !== ref.version &&
		hasReadRef(input.receipts, args.sourceRef) && !elementId) {
		await versionFor(args.sourceRef);
		return { ...edit, ...picture, sourceSegmentId: args.sourceRef.segmentId, request: { kind: "reference", target: {}, source: {}, sourceVersion: args.sourceRef.version, preview } } satisfies SemanticRevisionCheckpoint;
	}
	throw new Error("画面动作缺少已读取的历史段落、替换内容或完整作用范围。");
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
	if (args.selectionRef !== undefined && args.action !== "replace")
		throw new Error("selectionRef 仅绑定 project_search_assets 的选片回执。历史版画面使用 reference 和 sourceRef，比较回执填在 conditionRef。");
	const taskId = input.taskId ?? (isProjectObjectRef(args.targetRef) ? args.targetRef.taskId : undefined);
	signal.throwIfAborted();
	if (!projectId || !taskId || !chatId || !runId || !message.trim()) throw new Error("请先确定请求所属工程、任务和会话。");
	const stepId = args.stepId;
	if (typeof stepId !== "string" || !/^[\p{L}\p{N}_-]{1,64}$/u.test(stepId)) throw new Error("每个调整步骤需要一个稳定且独立的步骤 ID。");
	if (!["apply","propose","preview"].includes(String(args.mode)) || !["apply","propose","preview"].includes(input.access)) throw new Error("缺少可核验的编辑权限。");
	const mode = input.access === "preview" || args.mode === "preview" ? "preview" :
		input.access === "propose" || args.mode === "propose" ? "propose" : "apply";
	const confirming = args.action === "confirm";
	if (args.action === "restore" && isProjectObjectRef(args.sourceRef) && isProjectObjectRef(args.targetRef)) {
		const conflict = versionRestoreConflict(instruction, args.sourceRef.version, args.targetRef.version, { mode, message });
		if (conflict) return {status:"unresolved", value:{code:"restore_scope_unconfirmed", action:args.action, detail:conflict}};
	}
	if (confirming && (mode !== "apply" || !input.proposalId || args.proposalId !== input.proposalId)) throw new Error("当前回合未绑定可确认的提案。");

	const operationId = confirming ? input.proposalId + "/confirmed" : runId + "/edit/" + stepId;
	const signature = canonical({ args, mode, message, runId, chatId, projectId, taskId });
	const prior = await readSemanticRun({ projectId, operationId });
	if (prior && (prior.edit?.projectStep?.signature !== signature || prior.taskId !== taskId || prior.chatId !== chatId))
		throw new Error("此操作身份已绑定其他输入。请先对账，变化的请求需分配新的步骤 ID。");
	const result = async (card: NonNullable<Awaited<ReturnType<typeof readSemanticPublication>>>) => {
		const version = await readSemanticVersion({projectId, taskId, number:card.number});
		if (!version?.edit || version.operationId !== operationId) throw new Error("该操作的历史影响尚未核对。");
		const delivery = await delivered({projectId,card});
		const edit = await readSemanticEditChanges({projectId,taskId},
			{operationId, version:card.number, baselineVersion:version.edit.baselineVersion});
		const supplement = version.edit.editSupplement;
		const applied = supplement && edit.changes.length > 0 && await saveEditSupplementReceipt(supplement,
			{ projectId, taskId, operationId, sceneId: card.sceneId, version: card.number }).catch(() => undefined);
		return { ...delivery, operationId, edit, ...(applied && supplement && { appliedSupplementRef: supplement.messageId }) };
	};
	const saved = prior && await readSemanticPublication({ projectId, operationId });
	if (saved) return { status: "completed", value: await result(saved) };

	const proposal = confirming ? await readSemanticRun({ projectId, operationId: input.proposalId! }) : undefined;
	if (confirming && (!proposal?.arrangement || proposal.chatId !== chatId || proposal.taskId !== taskId ||
		!proposal.edit?.projectStep || !proposal.edit.request.preview || proposal.edit.reviewOnly))
		throw new Error("找不到当前会话中可执行的待确认提案。");
	if (confirming && proposal?.edit?.request.kind === "restore") {
		const conflict = versionRestoreConflict(instruction, proposal.edit.request.sourceVersion, proposal.edit.baselineVersion,
			{ mode, confirming, message });
		if (conflict) return {status:"unresolved", value:{code:"restore_scope_unconfirmed", action:args.action, detail:conflict}};
	}
	const implicitUndoVersion = args.action === "undo" && args.targetRef === undefined
		? await readLatestSemanticVersion({projectId, taskId}) : undefined;
	const target = confirming && proposal?.edit ? {
		projectId, taskId, sceneId: proposal.edit.baselineSceneId, revision: proposal.edit.baselineRevision, version: proposal.edit.baselineVersion,
		...(proposal.edit.target && {segmentId:proposal.edit.target.segmentId}),
	} : implicitUndoVersion ? projectVersionRef(implicitUndoVersion) : args.targetRef;
	if (!isProjectObjectRef(target) || target.projectId !== projectId || target.taskId !== taskId ||
		(!confirming && !prior && !implicitUndoVersion && !hasReadRef(input.receipts, target))) {
		throw new Error(args.action === "restore"
			? "整版恢复的 targetRef 需要当前保存版完整引用。请使用 context_get 的 currentVersion.ref，或 project_locate(kind=versions, selector=current) 的 rows[].ref。"
			: "targetRef 需要工具实际返回的引用。请读取 project_compare 差异项的段引用，或用 project_locate 在指定版本查找对应段。");
	}
	const baseline = await versionFor(target);
	const source = proposal?.edit?.restoreSource ?? prior?.edit?.restoreSource ??
		(isProjectObjectRef(args.sourceRef) ? args.sourceRef : undefined);
	const restoring = args.action === "restore" || proposal?.edit?.request.kind === "restore" || prior?.edit?.request.kind === "restore";
	const verifyLiveRevision = async (edit?: SemanticRevisionCheckpoint, planningLocal = false) => {
		signal.throwIfAborted();
		const active = editor.scenes.getActiveSceneOrNull();
		if (editor.project.getActiveOrNull()?.metadata.id !== projectId || active?.id !== baseline.sceneId)
			throw new Error("工作台的项目或场景已切换。请读取当前工作轨和目标归属，再核对操作范围。");
		const liveRevision = timelineRevision(active.tracks);
		if (input.recoveryBaseline && (!matchesProjectRef(baseline, input.recoveryBaseline.version) ||
			liveRevision !== input.recoveryBaseline.workingRevision))
			throw new Error("续接时确认的版本或工作轨已变化，请重新核对调整目标。");
		if (edit?.nativeTarget) verifyNativeEditTarget(active, edit.nativeTarget);
		else if (!edit?.nativePatch && !planningLocal && liveRevision !== target.revision) throw new WorkingRevisionConflict(target, liveRevision);
		if ((await readLatestSemanticVersion({projectId,taskId}))?.number !== target.version)
			throw new Error("此任务有新的保存版本，请重新定位最新版并核对操作范围。");
	};
	if (!prior?.arrangement) await verifyLiveRevision(proposal?.edit ?? prior?.edit, !confirming &&
		["replace", "reference", "subtitle", "undo"].includes(String(args.action)));
	const handoffCondition = prior?.edit?.handoffCondition ?? proposal?.edit?.handoffCondition ?? input.editCondition;
	if (handoffCondition && (handoffCondition.outcome !== "met" || !matchesConditionalEdit(handoffCondition, target,
		confirming ? proposal?.edit?.target?.elementId : args.elementId)))
		throw new Error("操作对象超出这次条件查证绑定的范围，请重新核对项目、版本、段落与元素。");
	const hasHandoffDecision = handoffCondition && (confirming || instruction.includes(handoffCondition.quote));
	const condition = proposal?.edit?.projectCondition ?? prior?.edit?.projectCondition ??
		(hasHandoffDecision && args.conditionRef === undefined && args.onlyChangedSegmentIds === undefined ? undefined : comparison(input, target, instruction));
	const selectionOptions = input.receipts.filter(r => r.name === "project_search_assets" && r.status === "completed")
		.map(r => ({callId:r.callId, selection:verifiedAssetSelection(r.value)}))
		.filter(r => r.selection?.ref && canonical(r.selection.ref) === canonical(target));
	const verification = selectionOptions.find(r => r.callId === args.selectionRef)?.selection;
	if (args.action === "replace" && !prior && !verification && mayNameSourceFile(input.message))
		throw new Error("本轮提及原片名。先用 project_search_assets 核对本次替换与该文件的关系，并在整段查证后沿用 selectionRef。");
	if (args.selectionRef !== undefined && !prior && !verification) {
		const options = selectionOptions.map(r => r.callId).join("、");
		throw new Error("selectionRef 需要该段 project_search_assets 的回执 callId。" + (options ? "已核对可用的 callId 为 " + options : "请先查证该段候选。"));
	}
	if (verification && args.visual !== undefined && args.visual !== verification.visual)
		throw new Error(`本次 N4 查证对应画面要求「${verification.visual}」。沿用该回执时可省略 visual，修改要求需重新查证。`);
	const verifiedVisual = verification?.visual ?? (verification?.nativeTarget && verification.segment.targets.map(({description}) => description).join("；"));
	const prepareInput = verifiedVisual && args.visual === undefined ? { ...input, args: { ...args, visual: verifiedVisual } } : input;
	const edit: SemanticRevisionCheckpoint = prior?.edit ?? (proposal?.edit ? {
		...proposal.edit, proposalId: proposal.operationId, request: { ...proposal.edit.request, preview: false },
	} : await prepare(prepareInput, baseline, target, mode !== "apply", instruction));
	const verifyProjectGrant = async () => {
		await verifyLiveRevision(edit);
		if (restoring && source) await versionFor(source);
		if (condition) await checkCondition(condition, target, source, restoring,
			edit.nativeTarget ? () => editor.scenes.getActiveSceneOrNull() : undefined);
		if (handoffCondition) await verifyConditionalEditEvidence(editor, handoffCondition, signal);
	};
	if (!prior?.arrangement) await verifyProjectGrant();
	edit.projectStep = { messageId: runId, stepId, signature };
	edit.projectCondition = condition;
	edit.handoffCondition = handoffCondition;
	if (!prior && !proposal && input.editSupplement) edit.editSupplement = input.editSupplement;
	edit.reviewOnly = mode === "preview";
	let verifiedArrangement = proposal?.arrangement;
	if (args.selectionRef !== undefined && !prior) {
		const segment = baseline.arrangement.segments.find(item => item.id === target.segmentId);
		if (!verification || !segment || args.action !== "replace" || canonical(verification.ref) !== canonical(target) ||
			verifiedVisual !== edit.requestedVisual || !edit.requestedVisual)
			throw new Error("查证回执与本次画面要求、版本或范围不匹配。");
		let placed = verification.selection.pictures;
		if (edit.nativeTarget?.elementId) {
			const checked = verification.nativeTarget;
			if (!checked || checked.elementId !== edit.nativeTarget.elementId)
				throw new Error("请使用同一工作轨镜头的实帧查证回执。整段候选无法约束这一个元素。");
			verifyNativeEditTarget(editor.scenes.getActiveSceneOrNull()!, checked);
			const plan = planSemanticPictureEdit({ ...nativeShotRequest(baseline, edit.nativeTarget), selection: verification.selection });
			verifiedArrangement = plan.arrangement;
			placed = plan.arrangement.segments.find(row => row.id === target.segmentId)!.selection.pictures
				.filter(item => plan.changes.pictureIds.includes(item.id));
		} else {
			if (!edit.segmentPictureIds || verification.nativeTarget) throw new Error("镜头查证回执只能用于对应元素，整段换片需要整段回执。");
			const requirement = replacementRequirement(segment, edit.requestedVisual, segment.criteriaRevision + 1);
			if (canonical(requirement.targets) !== canonical(verification.segment.targets)) throw new Error("替代素材的查证条件已变化。");
			verifiedArrangement = replaceProjectSegment(baseline.arrangement, requirement, verification.selection);
		}
		edit.summary = placed.map(({source,reason}) =>
			`${source.sourceName} 原片 ${source.sourceIn}–${source.sourceOut} 秒 · ${reason}`).join("\n");
	}
	const origin = prior ?? await readSemanticVersionRun(baseline);
	if (!origin) throw new Error("当前版本的制作运行或素材范围无法核实。");
	const seed = {
		projectId, taskId, chatId, operationId, sceneId: crypto.randomUUID(), instruction: message,
		sourceUserMessageId: runId, productionId: origin.productionId, productId: origin.productId,
		skuId: baseline.arrangement.copy.skuId, mediaTaskId: baseline.arrangement.mediaTaskId, durationConstraint: origin.durationConstraint,
		request: { mode: "adopt" as const, copy: baseline.arrangement.copy }, edit, arrangement: verifiedArrangement,
		...(proposal && { n4SkillVersion: proposal.n4SkillVersion, n4SkillFingerprint: proposal.n4SkillFingerprint, selectionTraces: proposal.selectionTraces }),
		...(verification && target.segmentId && { n4SkillVersion: verification.skillVersion, n4SkillFingerprint: verification.skillFingerprint,
			selectionTraces: { [target.segmentId]: { selection: verification.selection, operationId: verification.operationId } } }),
	};
	const run: SemanticRun = prior ?? (mode === "preview" ? { ...seed, copyRevision: baseline.arrangement.copy.revision + 1 } :
		await reserveSemanticRun(seed, baseline.arrangement.copy.revision));
	if (run.edit?.projectStep?.signature !== signature) throw new Error("操作身份已被另一项调整占用。");
	const reply = await executeSemanticRevision({ run, editor, signal, status: input.status, verifyProjectGrant });
	if ("semanticCard" in reply && reply.semanticCard) return { status: "completed", value: await result(reply.semanticCard) };
	if (run.workbenchWait?.reason === "footage") return { status: "no-match", value: { ...reply, operationId, evidence: "no-verified-footage", target, visual: run.edit.requestedVisual } };
	if ("semanticWaiting" in reply && reply.semanticWaiting) return {status:"waiting",value:{...reply,operationId}};
	return { status: mode === "apply" ? "waiting" : "completed", value: { ...reply, operationId, mode, target, condition } };
}

export async function executeProjectEdit(input: Input): Promise<PiWorkbenchReply> {
	try { return await editProject(input); }
	catch (error) {
		if (error instanceof UndoBindingError) return error.receipt;
		if (error instanceof NativeEditConflict) return { status: "expired", value: { code: "working_target_changed",
			detail: error.message, action: input.args.action, segmentId: error.segmentId, candidates: error.candidates } };
		if (error instanceof WorkingRevisionConflict)
			return {status:"expired",value:{code:"working_revision_changed",detail:error.message,action:input.args.action,
				targetRef:error.target,segmentId:error.target.segmentId,expectedRevision:error.target.revision,actualRevision:error.actualRevision}};
		return { status: input.signal.aborted ? "cancelled" : "expired",
			value: { detail: error instanceof Error ? error.message : "工程调整未完成。", action: input.args.action } };
	}
}
