import type { WorkerReport } from "../../../../../../rust/ad-script/worker-report";
import { segmentLocation } from "../../../../../../rust/ad-script/semantic-edit-request";
import { unresolvedProjectTarget, verifyCandidatePosition } from "../../../../../../rust/ad-script/project-target-guard";
import { readProjectManuscript } from "./project-manuscript";
import { saveConversationManuscript } from "./manuscript-store";
import { productionTarget } from "../../../../../../rust/ad-script/production";
import { asksForExplanation } from "../../../../../../rust/ad-script/chat";
import { currentProjectMemory, type ProjectMemoryChange, type ProjectMemoryRef } from "../../../../../../rust/ad-script/project-memory";
import { readProjectMemory, selectedProjectMemory, writeProjectMemory } from "./project-memory-store";
import { readProjectSlots, saveProjectSlots } from "./project-slot-store";
import { affectedProductionSlots, recordProductionSlotChange } from "./production-slot-change";
import { recordProductionMemoryAnswer } from "./production-memory-conflict";
import { explicitProjectSlotScope, mergeProjectAssetScope, type ProjectSlots } from "../../../../../../rust/ad-script/project-slots";
import { fetchCatalog } from "./projection";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { exportProjectFromChat, uploadProjectFiles } from "./project-transfer";
import { requestText } from "../../../../../../rust/ad-script/chat";
import { readEditSupplement, recordRunProgress, workerExecutions } from "./worker-executions";
import { projectChats } from "./chat-store";
import { conversationCheckpoints } from "./conversation-checkpoints";
import { verifiedDelivery } from "./project-delivery";
import { isProjectObjectRef, matchesProjectRef, projectVersionRef, rebindSegmentCandidates } from "../../../../../../rust/ad-script/project-facts";
import type { CheckedEditCondition } from "../../../../../../rust/ad-script/project-edit-condition";
import { type projectConversationScope, projectReadScopeFailure, resolveReadProject } from "../../../../../../rust/ad-script/project-references";
import { EditorCore } from "@/core";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { clarifiedProjectStep, clarificationText, collectProjectRefs, matchesProjectCandidate, narrowProjectAccess, projectConflictFeedback, projectStepInstruction, scopedTaskDetails, type DeliveryRef, type ProjectAccess, type ProjectObjectRef } from "../../../../../../rust/ad-script/project-turn";
import type { TaskCheckpoint } from "../../../../../../rust/ad-script/query-rewrite";
import { executeProjectEdit } from "./project-edits";
import type { EditWorkerBaseline } from "../../../../../../rust/ad-script/edit-recovery";
import { readEditWorkerBaseline } from "./edit-worker-recovery";
import { compareVerifiedDeliveries, readProjectFacts, savedSegmentTime } from "./project-facts";
import { readProjectAssets, verifiedAssetSelection } from "./project-assets";
import { readSemanticRun, readSemanticVersion, type SemanticCard, type SemanticRun } from "./semantic-ledger";
import type { Chat } from "./chat-sidebar";
import type { RecoveryCandidate } from "./worker-run-messages";

export type ProjectObservation = { name: string; callId: string; status: PiWorkbenchReply["status"]; value: unknown; args?:Record<string,unknown> };
export interface ProjectTurnMemory {
	projectId: string;
	taskId?: string;
	readableProjectIds?: string[];
	ambiguousProjectIds?: string[];
	access: ProjectAccess;
	references: ProjectObjectRef[];
	receipts: { name: string; callId: string; status: string; bytes: number; ms: number }[];
	trace?: { used: unknown; reason: string; error?: string; tools: string[]; results: { name: string; status: string; callId: string }[] };
	semanticProposal?: string;
	semanticCard?: SemanticCard;
	editRecoveryBaseline?: EditWorkerBaseline;
	handoffBindings?: { projectId:string; productionId?:string; taskId?:string }[];
	clarification?: { id: string; sourceMessageId?: string; question: string; forAction: "read" | "edit"; candidates: ProjectObjectRef[] };
}
export type ProjectHandoff = (args: Record<string, unknown>, receipts: ProjectObservation[]) => Promise<PiWorkbenchReply>;

export async function runProjectChat(options: {
	editor: EditorCore; chat: Chat; message: string; runId: string; projectId: string; taskId?: string; productionId?: string;
	binding?: ReturnType<typeof projectConversationScope>; deliveries?: DeliveryRef[]; projects: { id: string; name: string }[]; checkpoints: TaskCheckpoint[]; cards: SemanticCard[];
	access: ProjectAccess; signal: AbortSignal; references: ProjectObjectRef[]; proposalId?: string;
	clarification?: ProjectTurnMemory["clarification"];
	actor?: "editor";
	editRecoveryBaseline?: EditWorkerBaseline;
	evidence?: { name: string; callId: string; excerpt: string }[];
	editCondition?: CheckedEditCondition;
	memoryRefs?: ProjectMemoryRef[];
	sourceUserMessageId?: string;
	attachedFiles?: File[];
	workerControl?: (args: Record<string, unknown>) => Promise<PiWorkbenchReply>;
	resumeSlotChange?: (target: Awaited<ReturnType<typeof affectedProductionSlots>>[number]) => Promise<PiWorkbenchReply>;
	resumeMemoryConflict?: (run: SemanticRun) => Promise<PiWorkbenchReply>;
	workerReport?: WorkerReport;
	recoveryCandidates?: RecoveryCandidate[];
	returnWorkerFact?: (fact: { assetId: string; sourceName: string; publishRevision: string }) => Promise<PiWorkbenchReply>;
	status: (detail: string) => void; persist: (memory: ProjectTurnMemory) => Promise<void>; handoff: ProjectHandoff;
}) {
	const { editor, chat, message, runId, projectId, taskId, productionId, signal, cards } = options;
	let access = options.access;
	const readableProjectIds = projectId ? [projectId] : options.binding?.explicit ?? [];
	const currentChatTaskScope = !options.binding?.explicit.length && !options.binding?.ambiguous.length;
	const readableProjects = options.projects.filter(p => readableProjectIds.includes(p.id));
	const recentSources = [...chat.messages.filter(m => m.role === "user" && m.id !== runId &&
		(!m.productionId || readableProjectIds.includes(m.projectId))), {id:runId,text:message}].slice(-5);
	const recentMessageIds = recentSources.map(m => m.id);
	const memory: ProjectTurnMemory = { projectId, taskId, access, references: [], receipts: [],
		...(!projectId && {readableProjectIds, ambiguousProjectIds:options.binding?.ambiguous.map(p => p.id)}) };
	const observations: ProjectObservation[] = [];
	const offeredMemoryQuestions = new Map<string, { projectId: string; operationId: string }>();
	const offeredRecoveries = new Map<string, string>();
	const uploads = new Map<string, Promise<PiWorkbenchReply>>();
	const pending = options.clarification;
	const original = pending && (chat.messages.find(m => m.id === (pending.sourceMessageId ?? pending.id) &&
		m.role === "user" && (m.projectId === projectId || options.actor && m.id === pending.sourceMessageId)) ??
		(options.actor && chat.messages.find(m => m.projectId === projectId && m.sourceMessageId === pending.id &&
			m.queryTask?.task.handoffAction === "edit_video")));
	const originalText = original?.queryTask?.task.user_request ?? original?.text;
	let changedClarification: ProjectTurnMemory["clarification"];
	const readDeliveries = new Set<string>();
	const inScope = scopedTaskDetails(projectId, taskId, options.deliveries);
	const ownerOf = (m: Chat["messages"][number]) => m.projectTurn?.taskId ?? m.semanticTaskId ?? m.semanticCard?.taskId ??
		(m.productionId && chat.productions?.[m.productionId]?.taskId) ?? m.taskId;
	const sourceTasks = new Map(chat.messages.flatMap(m => {
		const owner = ownerOf(m);
		return m.role === "assistant" && owner ? [[m.runId, owner], [m.sourceMessageId ?? m.id, owner]] as [string, string][] : [];
	}));
	const references = options.references.filter(ref => inScope(ref) || !projectId && readableProjectIds.includes(ref.projectId));
	const relatedTurns = new Set<string>();
	if (!projectId && options.binding && !options.binding.ambiguous.length) {
		for (const m of chat.messages) {
			const ids = m.projectTurn?.readableProjectIds;
			if (m.projectTurn?.projectId === "" && !m.projectTurn.ambiguousProjectIds?.length && ids?.length === readableProjectIds.length &&
				readableProjectIds.every(id => ids.includes(id))) {
				relatedTurns.add(m.id);
				if (m.sourceMessageId) relatedTurns.add(m.sourceMessageId);
			}
		}
	}
	const lastAnswer = chat.messages.findLast(m => m.role === "assistant" && m.state === "done");
	if (projectId && options.binding?.explicit.includes(projectId) && lastAnswer?.projectTurn?.ambiguousProjectIds?.includes(projectId)) {
		relatedTurns.add(lastAnswer.id);
		if (lastAnswer.sourceMessageId) relatedTurns.add(lastAnswer.sourceMessageId);
	}
	const history = chat.messages.filter(m => m.state === "done" && m.text && m.id !== runId &&
		(relatedTurns.has(m.id) || projectId && inScope({projectId:m.projectId, taskId:ownerOf(m) ?? sourceTasks.get(m.runId)})))
		.slice(-12).map(m => ({ role: m.role, text: m.text.slice(0, 1600) }));
	const active = editor.project.getActiveOrNull();
	const context = { conversationId: chat.id, runId, ...(projectId && { projectId }), ...(taskId && { taskId }), ...(productionId && { productionId }) };
	const openingScene = active ? editor.scenes.getActiveSceneOrNull()?.id : undefined;
	const offered = pending?.candidates.filter(isProjectObjectRef) ?? [];
	const first = offered[0];
	const offeredVersion = first && offered.every(ref => ref.projectId === first.projectId && ref.taskId === first.taskId &&
		ref.version === first.version && ref.sceneId === first.sceneId && ref.revision === first.revision) ? first : undefined;
	const scope = { recoveryCandidates: options.recoveryCandidates?.map(candidate => ({ ...candidate,
		title: candidate.title.slice(0, 300), stateDetail: candidate.stateDetail?.slice(0, 500) })),
		workerReport: options.workerReport && {
		...options.workerReport, detail: options.workerReport.detail.slice(0, 4000),
		question: options.workerReport.question && { ...options.workerReport.question, prompt: options.workerReport.question.prompt.slice(0, 2000) },
	}, attachedFiles: options.attachedFiles?.map(file => ({ name: file.name, size: file.size, type: file.type })), evidence: options.evidence,
		editCondition: options.editCondition && { quote: options.editCondition.quote, reason: options.editCondition.reason,
			targetRef: options.editCondition.target, elementId: options.editCondition.elementId, workingRevision: options.editCondition.workingRevision },
		projectMemory: await selectedProjectMemory(projectId, options.memoryRefs), selected: projectId || null, open: active?.metadata.id, sceneId: openingScene,
		discussion: chat.discussionProjectId ? {projectId:chat.discussionProjectId,...chat.discussions?.[chat.discussionProjectId]} : undefined,
		recentUserMessages: recentSources.map(({id,text}) => ({sourceMessageId:id, preview:text.slice(0,500)})),
		productionId, taskId, access, ...(!projectId && {readableProjects,
			...(options.binding?.ambiguous.length && {ambiguousProjects:options.binding.ambiguous,
				detail:"存在同名项目，须用工作台的 @ 项目选择明确归属。其他已明确的工程仍可分别读取。"}),
		}), checkpoints: options.checkpoints.filter(inScope).slice(0,12)
			.map(c => ({ projectId:c.projectId,taskId:c.taskId,operationId:c.operationId,checkpointId:c.operationId,stage:c.stage,segmentId:c.segmentId })),
		pendingClarification: original && pending ? {
			...pending, original: originalText?.slice(0,2000),
			...(offeredVersion && offeredVersion.sceneId !== openingScene && {bindingStatus:"scene-changed", detail:"候选所属版本与当前工作轨不同。继续原委托时，使用原 continuationId 核对当前范围并取得确认。"}),
		} : undefined, deliveries: options.deliveries?.map((d,index,list) => ({
			...d, role: index === list.length - 1 ? "delivered" : "reference",
		})), pendingProposalId: options.proposalId };
	const turn = { history, scope: JSON.stringify(scope), constraints: [access], references };
	function clarificationQuestion(question: string, candidates: ProjectObjectRef[]) {
		return clarificationText(observations.filter(o => o.name === "project_locate" && o.status === "completed")
			.map(o => o.value), candidates, question);
	}
	function failedComparison(instruction: string): PiWorkbenchReply | undefined {
		for (let i = observations.length - 1; i >= 0; i--) {
			const observation = observations[i];
			if (observation.name !== "project_compare" || observation.status !== "completed" ||
				!observation.value || typeof observation.value !== "object" || !("changeCondition" in observation.value)) continue;
			const condition = observation.value.changeCondition as { matched: boolean; quote: string; detail: string };
			if (!condition.matched && instruction.includes(condition.quote))
				return {status:"no-match", value:{code:"condition_false", detail:condition.detail, proofCallId:observation.callId}};
		}
	}
	async function execute(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<PiWorkbenchReply> {
		if (options.recoveryCandidates && !["context_get", "worker_executions"].includes(name))
			return { status: "waiting", value: "等待用户选择需要继续或关闭跟踪的原执行。" };
		if (options.workerReport && !["context_get", "project_locate", "project_read", "project_compare",
			"project_memory_list", "project_slots_get", "asset_list", "asset_get", "manuscript_get", "worker_executions",
			"project_search_assets", "worker_return_fact", "worker_memory_questions"].includes(name))
			return { status: "unresolved", value: "此轮只核对剪辑回执和组织用户反馈。" };
		if (name === "worker_return_fact" || options.workerReport && name === "project_search_assets") {
			const report = options.workerReport;
			const checkpoint = report && options.checkpoints.find(c => c.projectId === report.projectId && c.taskId === report.taskId &&
				c.operationId === report.operationId && c.stage === "footage" && c.targetId);
			if (!checkpoint || !options.returnWorkerFact)
				return { status: "unresolved", value: "本回执没有可在原授权内补查的唯一画面目标。" };
			if (name === "project_search_assets") {
				if (args.operationId !== checkpoint.operationId || args.segmentId !== checkpoint.segmentId ||
					args.targetId !== checkpoint.targetId || args.visual !== undefined || args.sources !== undefined || args.ref !== undefined)
					return { status: "unresolved", value: "只可按原画面条件核对当前待查目标。" };
				return readProjectAssets({ projectId, taskId, signal, name, args, message, editor });
			}
			const observation = observations.find(item => item.callId === args.callId && item.name === "project_search_assets" && item.status === "completed");
			const proof = verifiedAssetSelection(observation?.value);
			const source = proof?.selection.pictures.find(picture =>
				picture.source.assetId === args.assetId && picture.targetIds.includes(checkpoint.targetId!))?.source;
			if (!source || !proof?.selection.publishRevision)
				return { status: "unresolved", value: "缺少当前待查目标及已核验原片的实际回执。" };
			return options.returnWorkerFact({ assetId: source.assetId, sourceName: source.sourceName,
				publishRevision: proof.selection.publishRevision });
		}
		if (name === "project_constrain") {
			access = narrowProjectAccess(access, args, message);
			memory.access = access;
			return { status:"completed", value:{ access, quote: args.quote } };
		}
		const resumedTarget = args.targetRef ?? args.ref;
		const nativeLocalEdit = name === "project_edit" && ["replace","reference","subtitle"].includes(String(args.action)) ||
			name === "project_search_assets" && typeof args.elementId === "string";
		if (changedClarification && (name === "project_clarify" ||
			((name === "project_edit" || name === "project_search_assets") &&
				(args.continuationId === pending?.id || args.continuationId === changedClarification.id ||
				 matchesProjectCandidate(resumedTarget, changedClarification.candidates)))))
			return {status:"waiting",value:{...changedClarification, reason:"当前范围已变，需要用户在下一轮确认。请交付这个问题，并继续处理其他独立事项。"}};
		if (name === "project_clarify") {
			const refs = args.candidates ?? memory.clarification?.candidates ?? [];
			if (typeof args.question !== "string" || !args.question.trim() || !Array.isArray(refs) ||
				!refs.every(ref => matchesProjectCandidate(ref, memory.references) || matchesProjectCandidate(ref, memory.clarification?.candidates ?? [])) || !["edit","read"].includes(String(args.forAction)))
				return { status:"unresolved", value:"需要实际查到的候选与一个可回答的问题。" };
			memory.clarification = { id:runId, ...(options.sourceUserMessageId && { sourceMessageId:options.sourceUserMessageId }), question:clarificationQuestion(args.question, refs), candidates:refs,
				forAction: args.forAction === "edit" && !asksForExplanation(message) ? "edit" : "read" };
			return {status:"waiting",value:memory.clarification};
		}
		if (name === "project_search_assets" || name === "project_edit") {
			const delegated = observations.findLast(o => o.name === "task_handoff" && o.status === "completed" &&
				o.args?.action === "resume" && o.value && typeof o.value === "object" && "state" in o.value &&
				(o.value.state === "accepted" || o.value.state === "running"));
			const owner = delegated?.args;
			const belongs = owner && (args.operationId === owner.checkpointId ||
				resumedTarget && typeof resumedTarget === "object" && "operationId" in resumedTarget &&
				resumedTarget.operationId === owner.checkpointId);
			const otherRequest = name === "project_edit" ? args.actionText : args.visual;
			const independent = typeof otherRequest === "string" && otherRequest.trim() && message.includes(otherRequest) &&
				typeof owner?.request === "string" && !owner.request.includes(otherRequest);
			if (belongs && !independent) return { status: "waiting", value: { code: "checkpoint_in_progress",
				taskId: owner.taskId, checkpointId: owner.checkpointId, handoffCallId: delegated!.callId,
				reason: "该检查点的查片和写入已由恢复任务接手。请交付受理状态，后续由工作台更新。" } };
		}
		const changedCheckpoint = observations.find(r=>r.name === "task_handoff" && r.status === "expired" &&
			r.value && typeof r.value === "object" && "code" in r.value && r.value.code === "checkpoint_changed");
		if (changedCheckpoint && (name === "project_search_assets" || name === "project_edit") && taskId &&
			typeof changedCheckpoint.value === "object" && changedCheckpoint.value && "taskId" in changedCheckpoint.value && changedCheckpoint.value.taskId === taskId)
			return {status:"expired",value:changedCheckpoint.value};
		const scopedAction = name === "project_edit" || name === "project_search_assets";
		let stepInstruction = scopedAction && !args.continuationId ? projectStepInstruction(message, args.actionText) : message;
		const failed = scopedAction && !args.continuationId && failedComparison(stepInstruction);
		if (failed) return failed;
		let candidates = unresolvedProjectTarget(name, args, stepInstruction, observations, options.references);
		const currentScene = editor.scenes.getActiveSceneOrNull();
		const staleFollowup = candidates && !args.continuationId && pending && offeredVersion && isProjectObjectRef(resumedTarget) &&
			offered.some(ref => ref.segmentId === resumedTarget.segmentId && ref.taskId === resumedTarget.taskId && ref.projectId === resumedTarget.projectId) &&
			(currentScene?.id !== offeredVersion.sceneId || timelineRevision(currentScene.tracks) !== offeredVersion.revision);
		if (staleFollowup) args = {...args, continuationId:pending.id};
		let verifiedPosition: ProjectObservation | undefined;
		if (candidates && !args.continuationId && !pending && isProjectObjectRef(resumedTarget) &&
			resumedTarget.projectId === projectId && (!taskId || resumedTarget.taskId === taskId)) {
			const {segmentNumber, atSec} = segmentLocation(stepInstruction);
			if (segmentNumber !== undefined || atSec !== undefined) {
				const selector = nativeLocalEdit && atSec !== undefined
					? {kind:"working_track",ordinal:segmentNumber,atSec,limit:100}
					: {kind:"segments",selector:"version",version:resumedTarget.version,ordinal:segmentNumber,atSec};
				const located = await readProjectFacts({name:"project_locate",projectId,taskId:resumedTarget.taskId,args:selector,cards,editor,signal});
				const value = located.value;
				const matching = selector.kind === "working_track" && value && typeof value === "object" &&
					"rows" in value && Array.isArray(value.rows) ? value.rows.filter(r =>
						r.type === (args.action === "subtitle" ? "subtitle" : "picture") &&
						(!args.elementId || args.elementId === r.elementId)) : value;
				const refs = collectProjectRefs(matching,projectId).filter(isProjectObjectRef).filter(ref => ref.segmentId !== undefined);
				if (located.status !== "completed" || refs.length !== 1 || !matchesProjectCandidate(resumedTarget,refs))
					return {status:"unresolved",value:{code:"position_mismatch",reason:"所给引用与用户指定的位置不符。按此位置读取实际段落再继续。", selector, candidates:refs}};
				verifiedPosition = {name:"project_locate", callId:runId+"/verify-position", status:located.status, value:located.value};
				candidates = undefined;
			}
		}
		if (candidates && !args.continuationId) {
			let sourceRows: unknown;
			// An exact quote copied from the track can conceal other matches for the user's description.
			if (!candidates.length && isProjectObjectRef(resumedTarget) && resumedTarget.projectId === projectId &&
				resumedTarget.taskId === taskId && !pending) {
				const located = await readProjectFacts({name:"project_locate", projectId, taskId, cards, editor, signal,
					args:{kind:"segments",selector:"version",version:resumedTarget.version,query:message,limit:100}});
				if (located.status === "completed" && located.value && typeof located.value === "object" && "rows" in located.value &&
					Array.isArray(located.value.rows) && "total" in located.value && located.value.total === located.value.rows.length) {
					const refs = located.value.rows.map(row => row.ref).filter(isProjectObjectRef);
					if (refs.length > 1 && matchesProjectCandidate(resumedTarget, refs)) {
						candidates = refs;
						sourceRows = located.value;
					}
				}
			}
			if (!candidates.length) return {status:"unresolved",value:{code:"user_target_unresolved",
				reason:"用户原话尚未唯一指定这个段。请用 project_locate(kind=segments,query=用户原话中的目标描述) 查询。工作轨上读到的原句只证明段落存在。"}};
			const prompt = "本轮线索对应多个候选。请指出要处理哪一段。";
			const question = sourceRows ? clarificationText([sourceRows], candidates, prompt) : clarificationQuestion(prompt, candidates);
			memory.clarification = { id: runId, question, candidates, forAction: asksForExplanation(message) ? "read" : "edit" };
			return { status: "waiting", value: { ...memory.clarification, reason: "候选范围尚未确定。" } };
		}
		let source = message;
		if (args.continuationId !== undefined) {
			const target = args.targetRef ?? args.ref;
			if (!pending || !original || args.continuationId !== pending.id || pending.forAction !== "edit" || asksForExplanation(message))
				return { status:"expired", value:"补答或原委托不匹配，请重新定位。" };
			const validTarget = isProjectObjectRef(target) && matchesProjectCandidate(target,pending.candidates);
			const baseline = validTarget ? target : offeredVersion;
			const scene = editor.scenes.getActiveSceneOrNull();
			const liveRevision = scene ? timelineRevision(scene.tracks) : undefined;
			if (baseline && (baseline.projectId !== editor.project.getActiveOrNull()?.metadata.id ||
				baseline.sceneId !== scene?.id || !nativeLocalEdit && name !== "project_search_assets" && baseline.revision !== liveRevision)) {
				const card = cards.findLast(c => c.sceneId === scene?.id && c.taskId === taskId);
				const current = card && await readSemanticVersion({projectId, taskId:card.taskId, number:card.number});
				const old = await readSemanticVersion({projectId, taskId:baseline.taskId, number:baseline.version});
				const verifiedCurrent = current?.sceneId === scene?.id && current?.revision === liveRevision ? current : undefined;
				const rows = verifiedCurrent && old?.revision === baseline.revision && old.sceneId === baseline.sceneId
					? rebindSegmentCandidates(old, verifiedCurrent, pending.candidates.filter(isProjectObjectRef)).map(row =>
						({...row, timeline:savedSegmentTime(verifiedCurrent, row.segmentId)}))
					: [];
				const candidates = rows.map(row => row.ref);
				const destination = verifiedCurrent ? `当前打开的是 V${verifiedCurrent.number}` : "当前工作轨修订已变化";
				const question = clarificationText([{rows}], candidates, `上次的候选来自 V${baseline.version}，${destination}。请确认要在哪个版本、哪一段继续原来的调整。`);
				changedClarification = memory.clarification = {id:runId, sourceMessageId:original.id, forAction:"edit", candidates, question};
				return {status:"expired",value:{code:"clarification_target_changed",detail:question, candidates,
					targetRef:baseline, currentSceneId:scene?.id, actualRevision:liveRevision}};
			}
			if (!validTarget) return {status:"unresolved",value:{reason:"请在原候选中明确目标，并带上该段的完整引用。", candidates:pending.candidates}};
			const saved = await readSemanticVersion({projectId:target.projectId,taskId:target.taskId,number:target.version});
			if (!saved || saved.sceneId !== target.sceneId || saved.revision !== target.revision)
				return {status:"expired",value:"之前澄清的保存版已变化，请重新定位候选。"};
			const ordered = saved.arrangement.segments.flatMap((seg,i) =>
				matchesProjectCandidate({...target,segmentId:seg.id},pending.candidates) ? [{segmentId:seg.id,ordinal:i+1}] : []);
			const position = verifyCandidatePosition(message,target.segmentId ?? "",ordered);
			if (position === "ambiguous" || position === "mismatch") {
				memory.clarification = pending;
				return {status:"waiting",value:{...pending,reason:"补答的位置仍不能确定这个候选，请按原句或段序明确。",ordered}};
			}
			source = originalText + "\n用户补充：" + message;
			try {
				stepInstruction = clarifiedProjectStep(originalText ?? original.text, message, args.actionText);
			} catch {
				return { status: "retryable", value: { code: "clarification_step_mismatch",
					detail: "宿主已绑定原委托和完整补答。单项委托可省略 actionText，多项委托请逐字引用原委托中的相应步骤。", continuationId: pending.id } };
			}
			const failed = scopedAction && failedComparison(stepInstruction);
			if (failed) return failed;
		}
		if (name === "project_slots_get" || (!options.actor && (name === "project_slots_set" || name === "project_slots_sync"))) {
			const owner = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (!owner || !options.projects.some(project => project.id === owner))
				return { status: "unresolved", value: "项目槽位需明确实际项目。" };
			const current = await readProjectSlots(owner);
			if (name === "project_slots_sync") {
				if (access !== "apply" || !options.resumeSlotChange || typeof args.quote !== "string" || !args.quote.trim() ||
					!message.includes(args.quote) || args.mode !== "remaining" && args.mode !== "new_version")
					return { status: "waiting", value: "需要用户选定受影响任务以及如何调整。" };
				if (!current || current.revision !== args.revision)
					return { status: "waiting", value: "请先核对已登记的槽位修订，并确认同步范围和方式。" };
				const target = (await affectedProductionSlots(owner)).find(row => row.executionId === args.executionId);
				if (!target || target.closed || target.currentRevision === current.revision)
					return { status: "unresolved", value: "指定的原任务已关闭、已采用该修订或当前不可定位。" };
				if (args.mode === "remaining" && (target.savedVersion || current.skuId && current.skuId !== target.skuId))
					return { status: "waiting", value: "更换规格或调整已保存作品时，请确认保留原作品并另存新版本。" };
				const applied = await recordProductionSlotChange({
					id: runId, projectId: owner, taskId: target.taskId, operationId: target.operationId,
					productionId: target.productionId, mode: args.mode, slots: current,
					confirmation: { chatId: chat.id, messageId: runId, originalText: message },
				});
				if (applied.id !== runId) return { status: "expired", value: "原任务已登记更新的槽位修订。" };
				if (target.live) return { status: "completed", value: { projectId: owner, taskId: target.taskId,
					productionId: target.productionId, changeId: applied.id, state: "queued",
					detail: "已交接给运行中的原任务，将在完成当前安全检查后采用。" } };
				return options.resumeSlotChange(target);
			}
			const catalog = (name === "project_slots_set" || args.includeCatalog === true) && await fetchCatalog({ projectId: owner, signal });
			const products = catalog ? catalog.products.filter(product => !product.status || product.status === "active") : [];
			if (name === "project_slots_get") return { status: "completed", value: { projectId: owner, revision: current?.revision ?? 0,
				slots: current ?? null, ...(catalog && { products: products.map(({ id, name, skus }) => ({ id, name, skus })) }),
				...(!options.actor && args.includeAffected === true && { affected: await affectedProductionSlots(owner) }) } };
			if (access !== "apply" || typeof args.quote !== "string" || !args.quote.trim() || !message.includes(args.quote) || !Number.isInteger(args.revision))
				return { status: "waiting", value: "保存槽位需要本轮明确授权和当前修订。" };
			if (!explicitProjectSlotScope(requestText(args.quote)))
				return { status: "waiting", value: "本次商品规格请随制作任务交接。项目共用槽位须有用户明确的持续范围。" };
			const productId = args.productId === null ? undefined : typeof args.productId === "string" ? args.productId : current?.productId;
			const skuId = args.skuId === null ? undefined : typeof args.skuId === "string" ? args.skuId :
				productId === current?.productId ? current?.skuId : undefined;
			const skuOwner = skuId && products.find(product => product.skus.some(sku => sku.id === skuId));
			if (productId && !products.some(product => product.id === productId) || skuId && (!skuOwner || productId && skuOwner.id !== productId))
				return { status: "retryable", value: "商品和规格无法在实际商品目录中匹配。" };
			const assetScope = args.assetScope === null ? undefined : args.assetScope !== undefined
				? args.assetScope as ProjectSlots["assetScope"] : current?.assetScope;
			if (assetScope) {
				const { assets } = await api.command<{ assets: Asset[] }>({ projectId: owner, name: "asset_list", signal });
				const ids = [...(assetScope.allowedAssetIds ?? []), ...(assetScope.excludedAssetIds ?? [])];
				if (mergeProjectAssetScope(assetScope, undefined).blocked ||
					ids.some(id => !assets.some(asset => asset.assetId === id && (!skuId || asset.boundSkuId === skuId))))
					return { status: "retryable", value: "指定的素材不在项目和规格范围内，或全部被当前要求排除。" };
			}
			const result = await saveProjectSlots(owner, Number(args.revision), {
				productId: productId || (skuOwner ? skuOwner.id : undefined), skuId, assetScope,
			}, { chatId: chat.id, messageId: runId, originalText: message });
			return result ? { status: "completed", value: { projectId: owner, slots: result, affected: await affectedProductionSlots(owner) } }
				: { status: "expired", value: "槽位已变化，请按当前修订重新核对。" };
		}
		if (!options.actor && (name === "asset_upload" || name === "export_start")) {
			const owner = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (!owner || access !== "apply" || typeof args.quote !== "string" || !args.quote.trim() || !message.includes(args.quote))
				return { status: "waiting", value: "请先核对实际项目和本轮用户的执行授权。" };
			const request = projectStepInstruction(message, args.quote);
			if (name === "export_start") return exportProjectFromChat({
				editor, projectId: owner, runId, request, ref: args.ref, format: args.format, signal,
			});
			const words = requestText(request);
			if (!/上传|导入|添加.{0,10}(?:文件|素材|附件)/u.test(words) || /如果|暂不|不要|先别|怎么|如何|[？?]$/u.test(words))
				return { status: "waiting", value: "需要用户明确委托上传附件。" };
			const category = args.category === "操作演示" || args.category === "产品展示" ? args.category : undefined;
			if (category && !words.includes(category)) return { status: "waiting", value: "上传类别需要来自用户的要求。" };
			const skuId = typeof args.skuId === "string" ? args.skuId : undefined;
			const prior = uploads.get(owner);
			if (prior) return prior;
			const uploading = uploadProjectFiles({ editor, projectId: owner, files: options.attachedFiles ?? [], skuId, category, signal });
			uploads.set(owner, uploading);
			const reply = await uploading;
			if (reply.status !== "completed" && !(typeof reply.value === "object" && reply.value && "receipts" in reply.value)) uploads.delete(owner);
			return reply;
		}
		if (name === "worker_memory_questions" && !options.actor) {
			const owner = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (args.projectId && !owner) return { status: "unresolved", value: "请先定位原任务所属的项目。" };
			const rows = (await workerExecutions(args.projectId && owner ? { projectId: owner } : { chatId: chat.id }))
				.filter(row => !row.live && !row.closed && row.kind === "production" &&
					row.projectId && (readableProjectIds.includes(row.projectId) || !args.projectId && currentChatTaskScope &&
						row.chatIds.includes(chat.id) && options.projects.some(project => project.id === row.projectId)));
			const unique = [...new Map(rows.map(row => [JSON.stringify([row.projectId, row.operationId]), row])).values()].slice(0, 30);
			const questions = await Promise.all(unique.map(async row => {
				const run = await readSemanticRun({ projectId: row.projectId!, operationId: row.operationId });
				const conflict = run?.memoryConflict;
				if (!run || !conflict || conflict.answer || run.taskId !== row.taskId || run.productionId !== row.productionId) return;
				offeredMemoryQuestions.set(conflict.questionId, { projectId: run.projectId, operationId: run.operationId });
				return { questionId: conflict.questionId, projectId: run.projectId, taskId: run.taskId, productionId: run.productionId,
					operationId: run.operationId, goal: run.instruction.slice(0, 300), memory: conflict.memory, requirement: conflict.requirement,
					requestQuote: conflict.requestQuote, prompt: conflict.prompt, reason: conflict.reason, completedWork: conflict.completedWork };
			}));
			return { status: "completed", value: { questions: questions.filter(Boolean) } };
		}
		if (name === "worker_resolve_memory" && !options.actor) {
			const offered = typeof args.questionId === "string" && offeredMemoryQuestions.get(args.questionId);
			const owner = offered && offered.projectId === args.projectId ? offered.projectId : undefined;
			const decision = args.decision;
			if (!owner || !offered || offered.projectId !== owner || offered.operationId !== args.operationId ||
				typeof args.questionId !== "string" || typeof args.memoryId !== "string" || !Number.isInteger(args.revision) ||
				decision !== "task_exception" && decision !== "keep_requirement" && decision !== "use_updated_requirement")
				return { status: "unresolved", value: "需使用本轮读到的原待答和实际项目记忆修订。" };
			if (access !== "apply" || !options.resumeMemoryConflict || typeof args.quote !== "string" ||
				!args.quote.trim() || !message.includes(args.quote) || asksForExplanation(args.quote))
				return { status: "waiting", value: "需要用户对这项待答给出实际决定。" };
			const target = await readSemanticRun(offered);
			if (!target || target.memoryConflict?.questionId !== args.questionId || target.memoryConflict.memory.id !== args.memoryId)
				return { status: "expired", value: "原记忆待答已发生变化，请重新核对。" };
			const answer = await recordProductionMemoryAnswer(target, { questionId: args.questionId, decision, chatId: chat.id,
				messageId: runId, text: message, memoryRef: { id: args.memoryId, revision: Number(args.revision) } });
			if (answer.status !== "accepted") return { status: "expired", value: answer.reason ?? "原记忆待答已发生变化。" };
			return options.resumeMemoryConflict(target);
		}
		if (name === "worker_executions" && !options.actor) {
			const owner = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (args.projectId && !owner) return { status: "unresolved", value: "请先确定有权访问的项目。" };
			const rows = await workerExecutions(args.projectId && owner ? { projectId: owner } : { chatId: chat.id });
			const recoverableHere = !args.projectId && currentChatTaskScope;
			for (const row of rows) {
				if (recoverableHere && row.projectId && row.recoverable && row.chatIds.includes(chat.id) &&
					options.projects.some(project => project.id === row.projectId)) offeredRecoveries.set(row.id, row.projectId);
			}
			return { status: "completed", value: rows.filter(row => row.projectId
				? readableProjectIds.includes(row.projectId) || offeredRecoveries.has(row.id) :
				row.chatIds.includes(chat.id)).slice(0, 30).map(({ id, projectId, taskId, productionId, operationId, kind, state, live, currentTool,
					recoverable, closed, messages }) => ({ id, projectId, taskId, productionId, operationId, kind, state, live, currentTool,
					projectName: options.projects.find(project => project.id === projectId)?.name,
					recoverable, closed, messages: messages.slice(-5).map(({ messageId, state, scope, tool }) => ({ messageId, state, scope, tool })) })) };
		}
		if (name === "worker_control" && !options.actor && options.workerControl) {
			const offered = typeof args.executionId === "string" && offeredRecoveries.get(args.executionId);
			const recoveryProject = offered && (args.action === "resume" || args.action === "close") &&
				(args.projectId === undefined || args.projectId === offered) ? offered : undefined;
			const owner = recoveryProject ?? resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (args.projectId && !owner || typeof args.quote !== "string" || !args.quote.trim() || !message.includes(args.quote) ||
				asksForExplanation(args.quote))
				return { status: "unresolved", value: "需要实际项目及本轮用户原话。" };
			if (access !== "apply") return { status: "waiting", value: "当前用户未授权变更任务状态。" };
			return options.workerControl({ ...args, projectId: args.projectId || recoveryProject ? owner : undefined, recoveryProject });
		}
		if (name === "project_memory_list" || name === "project_memory_change") {
			const target = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (!target || !options.projects.some(project => project.id === target))
				return { status: "unresolved", value: { detail: "请先唯一确定可访问的项目。" } };
			if (name === "project_memory_list") return { status: "completed", value: await readProjectMemory(target, {
				id: typeof args.memoryId === "string" ? args.memoryId : undefined,
				history: args.history === true, offset: Number(args.offset ?? 0),
			}) };
			if (access !== "apply" || typeof args.quote !== "string" || !args.quote.trim() || !message.includes(args.quote))
				return { status: "waiting", value: { detail: "保存项目要求需要本轮用户原话与实际写入授权。" } };
			if (args.action === "add" && !explicitProjectSlotScope(requestText(args.quote)))
				return { status: "waiting", value: "只有用户明确适用于项目后续任务的要求才能保存为长期记忆。" };
			let change: ProjectMemoryChange | undefined;
			const content = typeof args.content === "string" ? args.content : "";
			const scope = typeof args.scope === "string" ? args.scope : "";
			if (args.action === "add" && content && scope) change = { action: "add", content, scope };
			if (typeof args.memoryId === "string" && typeof args.revision === "number" && Number.isInteger(args.revision)) {
				const ref = { id: args.memoryId, revision: args.revision };
				if (args.action === "update" && content && scope) change = { action: "update", ...ref, content, scope };
				if (args.action === "deactivate") change = { action: "deactivate", ...ref };
			}
			if (!change) return { status: "retryable", value: { detail: "还需提供记忆内容及范围，或实际记忆 ID 与当前修订。" } };
			const result = await writeProjectMemory(target, change, { chatId: chat.id, messageId: runId, originalText: message });
			return "record" in result ? { status: "completed", value: currentProjectMemory(result.record) }
				: { status: "retryable", value: { ...result, detail: "未保存变更，请重新核对当前项目记忆。" } };
		}
		if (name === "context_get") {
			const current = (await projectChats(chat.projectId)).find(c => c.id === chat.id) ?? chat;
			const checkpoints = await conversationCheckpoints(current, options.projects);
			const canUse = (id: string | undefined) => !!id && readableProjectIds.includes(id);
			const opened = active?.metadata.id === projectId ? editor.scenes.getActiveSceneOrNull()?.id : undefined;
			const card = opened && cards.findLast(c => c.sceneId === opened && inScope({projectId,taskId:c.taskId}));
			const version = card ? await readSemanticVersion({projectId,taskId:card.taskId,number:card.number}) : undefined;
			const currentVersion = version && card && version.sceneId === card.sceneId && version.operationId === card.operationId ? {
				ref: projectVersionRef(version), adoptedCopyRevision: version.arrangement.copy.revision,
				detail: "该保存版关联实际采用稿和成片段落，可按此版本查读。",
			} : undefined;
			return { status: "completed", value: {
			...scope, access, projects: options.projects, references, currentVersion,
			steps: current.messages.filter(m => m.queryTask?.parentId === runId).map(m => ({
				stepId: m.queryTask!.task.query_task_id, state: m.queryTask!.receipt?.state ?? "accepted",
				sourceDelivery: m.queryTask!.task.delivery, result: m.queryTask!.receipt?.result,
			})),
			productions: Object.values(current.productions ?? {}).map(({ id, projectId, targetProjectId, taskId, manuscriptSlot, request, pending }) =>
				({ productionId:id, projectId:targetProjectId ?? projectId, taskId, manuscriptSlot, request:request.slice(0,500),
					pending:pending?.slot?.field, awaitingManuscript:pending?.brief?.awaitingCopy })).filter(p=>canUse(p.projectId)).slice(-30),
			checkpoints: checkpoints.filter(c=>canUse(c.projectId)).map(c=>({ ...c, checkpointId:c.operationId,
				ref:{projectId:c.projectId,taskId:c.taskId,operationId:c.operationId,copyRevision:c.copyRevision,
					segmentId:c.segmentId,criteriaRevision:c.criteriaRevision},
				relatedFields:c.segmentId ? ["text","targets","searches","frames","decisions","pictures"] : ["text","rules"],
				detail:"待办摘要记录当前进度。具体原文、条件和实际查证可直接按 ref 用 project_read 读取对应字段。",
			})),
			otherTaskCandidates: checkpoints.filter(c => !inScope(c)).slice(0,20)
				.map(c => ({ projectId: c.projectId, taskId: c.taskId, stage: c.stage })),
			workerQuestions: current.messages.flatMap(row => row.queryTask?.task.handoffAction === "edit_video" &&
				canUse(row.projectId) && row.queryTask.receipt?.state === "waiting" && row.projectTurn?.clarification &&
				!current.messages.some(next => next.queryTask?.task.editQuestionId === row.projectTurn?.clarification?.id)
				? [{ questionId: row.projectTurn.clarification.id, projectId: row.projectId, taskId: row.projectTurn.taskId,
					question: row.projectTurn.clarification.question, request: row.queryTask.task.user_request }] : []),
			pending: current.questionLedger?.questions.filter(q => canUse(q.projectId) &&
				["asked", "queued", "deferred"].includes(q.status)).map(q => {
				const owner = current.messages.find(row => row.id === q.messageId && row.projectId === q.projectId);
				const slot = q.kind === "slot" ? owner?.waitingSlot : undefined;
				const choices = slot?.choices ?? owner?.pendingProject?.candidates.map(({ id, name }) => ({ id, label: name }));
				return { questionId: q.id, kind: q.kind, status: q.status, projectId: q.projectId, taskId: q.taskId,
					productionId: q.productionId, checkpointId: q.sourceId, gap: q.gap, prompt: q.prompt.slice(0, 800),
					...(slot && { field: slot.field, requestedDetail: slot.modelField,
						choices: choices?.map(({ id, label }, index) => ({ id, label, ordinal: index + 1 })) }) };
			}),
		} };
		}
		if (name === "task_handoff") return !options.actor && (access === "apply" || args.action === "edit_video")
			? options.handoff({ ...args, editAccess: access }, observations)
			: { status: "waiting", value: { access, reason: "本轮只展示方案，任务保持原状态。" } };
		if (name === "manuscript_record") {
			const source = args.sourceMessageId === runId ? {id:runId,text:message} :
				chat.messages.find(m => m.id === args.sourceMessageId && m.role === "user" &&
					(!m.productionId || readableProjectIds.includes(m.projectId)));
			const text = args.text;
			if (!source || typeof text !== "string" || !text.trim() || text.length > 20000 || !source.text.includes(text))
				return {status:"retryable",value:{code:"manuscript_source_mismatch",field:"sourceMessageId",detail:"请引用会话中的用户消息，逐字取原稿并保留换行。",recentMessageIds}};
			const draft = await saveConversationManuscript({chatId:chat.id,sourceMessageId:source.id,rawText:source.text,text});
			return {status:"completed",value:{ref:{messageId:draft.messageId,revision:draft.revision},sourceMessageId:source.id}};
		}
		if (options.deliveries?.length && ["project_locate", "project_read", "project_compare"].includes(name)) {
			const candidates = options.deliveries;
			const requested = name === "project_locate" ? args : name === "project_read" ? args.ref : args.left;
			const ref = requested && typeof requested === "object" ? requested as Record<string, unknown> : {};
			const matches = candidates.filter(d => (!ref.projectId || d.projectId === ref.projectId) && (!ref.taskId || d.taskId === ref.taskId) &&
				(!ref.version || d.number === ref.version) && (!ref.sceneId || d.sceneId === ref.sceneId));
			if (matches.length !== 1) return { status: "waiting", value: { reason: "请选择本次交付或原始基线中的明确版本。", deliveries: candidates } };
			const d = matches[0];
			if (name === "project_locate" && !["segments", "versions"].includes(String(args.kind))) return { status: "unresolved", value: "交付后查询仅开放绑定的两份保存版。" };
			const actual = await verifiedDelivery(d);
			if (name === "project_compare") {
				const left = args.left, right = args.right;
				if (!isProjectObjectRef(left) || !isProjectObjectRef(right) || left.segmentId || right.segmentId)
					return { status:"unresolved", value:"需要两份完整版本的来源引用。" };
				const other = candidates.find(c => right.projectId === c.projectId && right.taskId === c.taskId && right.version === c.number && right.sceneId === c.sceneId);
				if (!other) return { status:"unresolved", value:"比较来源超出已交付范围。" };
				const target = await verifiedDelivery(other);
				if (actual.revision !== left.revision || target.revision !== right.revision)
					return { status:"expired", value:"版本修订已变化，请重新读取。" };
				const comparison = compareVerifiedDeliveries(actual,target);
				if (comparison.status === "completed") { readDeliveries.add(d.operationId); readDeliveries.add(other.operationId); }
				return comparison;
			}
			if (name === "project_locate" && args.kind === "versions") return { status: "completed", value: { rows: [{ ref: projectVersionRef(actual) }] } };
			const scopedArgs = name === "project_locate" ? { ...args, taskId: d.taskId, selector: "version", version: d.number } : args;
			const reply = await readProjectFacts({ name, args: scopedArgs, projectId: d.projectId, taskId: d.taskId, cards:[d], editor, signal });
			if (name === "project_read" && reply.status === "completed") readDeliveries.add(d.operationId);
			return reply;
		}
		if (["manuscript_get", "project_locate", "project_read", "project_compare"].includes(name)) {
			const reference = name === "project_read" ? args.ref : name === "project_compare" ? args.left : args;
			const requested = reference && typeof reference === "object" && "projectId" in reference ? reference.projectId : undefined;
			const owner = resolveReadProject(projectId, readableProjectIds, requested);
			if (name === "manuscript_get" && (requested === undefined || owner)) {
				if (args.selector === "adopted" || args.taskId || args.productionId) {
					const current = (await projectChats(chat.projectId)).find(c => c.id === chat.id) ?? chat;
					const records = Object.values(current.productions ?? {}).filter(p => productionTarget(p) === owner &&
						(args.productionId ? p.id === args.productionId : args.taskId ? p.taskId === args.taskId :
							productionId ? p.id === productionId : !taskId || p.taskId === taskId) && (!args.taskId || p.taskId === args.taskId));
					const slot = records.length === 1 ? records[0].manuscriptSlot : undefined;
					if (slot) return readProjectManuscript({projectId:owner ?? "",chatId:chat.id,
						args:{ ...args, selector:undefined, messageId:slot.messageId, revision:slot.revision },
						projectIds:[...readableProjectIds, ...(slot.projectId ? [slot.projectId] : [])]});
					if (args.taskId || args.productionId || records.length > 1)
						return {status:"no-match",value:{code:"manuscript_slot_unavailable",reason:"未取得唯一制作的稿源槽位。旧制作可用保存版读取实际采用稿。",
							candidates:records.map(p=>({productionId:p.id,taskId:p.taskId}))}};
				}
				return readProjectManuscript({projectId:owner ?? "",chatId:chat.id,args,projectIds:readableProjectIds,recentMessageIds});
			}
			if (!owner) return projectReadScopeFailure({selected:projectId, readableProjects, ambiguousProjects:options.binding?.ambiguous ?? [],
				projects:options.projects, requested, message, name, unknown:options.binding?.unknown});
			if (name === "project_compare" && !projectId) {
				const {left, right} = args;
				if (!isProjectObjectRef(left) || !isProjectObjectRef(right) || left.segmentId || right.segmentId ||
					!resolveReadProject(projectId, readableProjectIds, right.projectId))
					return {status:"unresolved",value:"比较需要本轮已明确工程中的两份完整保存版引用。"};
				const [first, second] = await Promise.all([left,right].map(ref =>
					readSemanticVersion({projectId:ref.projectId, taskId:ref.taskId, number:ref.version})));
				if (!first || !second || !matchesProjectRef(first,left) || !matchesProjectRef(second,right))
					return {status:"expired",value:"保存版引用已变化，请重新读取。"};
				return compareVerifiedDeliveries(first,second,message);
			}
			const scopedCards = owner === projectId ? cards : chat.messages.flatMap(m => m.projectId === owner && m.semanticCard ? [m.semanticCard] : []);
			const read = (scopedEditor: EditorCore) => readProjectFacts({ projectId: owner, taskId: owner === projectId ? taskId : undefined,
				signal, name, args, cards: scopedCards, editor: scopedEditor, instruction: message });
			return name === "project_locate" && args.kind === "working_track" ? EditorCore.withProject(editor, owner, read) : read(editor);
		}
		if (!projectId) return { status: "waiting", value: { reason: "这个操作需要明确一个目标工程。", readableProjects, ambiguousProjects: options.binding?.ambiguous } };
		const scoped = { projectId, taskId, signal, name, args };
		if (name === "project_edit" && options.actor === "editor") {
			const editSupplement = args.supplementRef === undefined ? undefined : await readEditSupplement(context, args.supplementRef);
			if (args.supplementRef !== undefined && (!editSupplement || args.action === "confirm"))
				return { status: "retryable", value: { code: "edit_supplement_unresolved",
					detail: "只能在使用本任务实际补充的编辑步骤引用该消息。确认已有提案时沿用原提案的补充引用。" } };
			return executeProjectEdit({ ...scoped, editor, chatId: chat.id, runId, message:source, instruction:stepInstruction, access, receipts: verifiedPosition ? [...observations,verifiedPosition] : observations,
				recoveryBaseline: memory.semanticCard ? undefined : options.editRecoveryBaseline,
				status: options.status, proposalId: options.proposalId, editCondition: options.editCondition, editSupplement });
		}
		if (["asset_get", "asset_list", "project_search_assets"].includes(name)) return readProjectAssets({ ...scoped, message:source, editor });
		return { status: "unresolved", value: { reason: "此工程回合未登记该工具。" } };
	}
	if (options.actor === "editor" && projectId && taskId)
		memory.editRecoveryBaseline = options.editRecoveryBaseline ?? await readEditWorkerBaseline(editor, projectId, taskId);
	await options.persist(memory);
	let sessionRef: string | undefined;
	const progressScope = { chatId: chat.id, projectId: projectId || undefined, taskId, productionId, runId,
		sourceMessageId: options.sourceUserMessageId ?? (options.workerReport || options.recoveryCandidates ? undefined : runId),
		goal: options.workerReport ? "核对剪辑回执" : options.recoveryCandidates ? "核对待恢复任务" : message.slice(0, 500) };
	const recordSession = async (state: "running" | "completed" | "unknown") => {
		if (!options.actor && sessionRef) await recordRunProgress({ scope: progressScope,
			entry: { id: sessionRef, agent: "main", label: options.workerReport ? "核对剪辑回执" : "处理用户请求",
				state, sessionRef } }).catch(() => undefined);
	};
	const result = await runPiWorkbench({ kind: "project", actor: options.actor, message, context, turn, signal,
		history: { sourceMessageId: progressScope.sourceMessageId, goal: progressScope.goal },
		onSession: async ref => {
			sessionRef = ref;
			await recordSession("running");
		}, execute: async (command, toolSignal = signal) => {
		toolSignal.throwIfAborted();
		const { stage, name, args, callId } = command;
		if (stage !== "project") return { status: "unresolved", value: { reason: "工具阶段与工程回合不符。" } };
		options.status("正在处理 " + name + "…");
		const start = performance.now();
		const reply = await execute(name, args, toolSignal);
		const value = reply.value;
		observations.push({ name, callId, status: reply.status, value, args });
		const labels: Record<string, string> = {
			context_get: "核对项目和待办", project_locate: "定位任务和版本", project_read: "查读工程事实",
			project_compare: "核对版本差异", project_search_assets: "查证素材和画面", manuscript_get: "核对采用稿",
			manuscript_record: "登记用户稿件", task_handoff: "安排项目任务", project_clarify: "核对待答",
			project_memory_change: "维护项目记忆", project_slots_set: "登记项目槽位", project_slots_sync: "交接确认的项目槽位",
			worker_control: "协调剪辑执行", worker_return_fact: "交还已核实的素材线索", worker_memory_questions: "定位项目记忆待答",
			worker_resolve_memory: "交还项目记忆待答", asset_upload: "上传项目素材", export_start: "导出项目版本",
		};
		const label = labels[name];
		if (!options.actor && label) {
			const body = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
			const target = typeof body?.projectId === "string" ? body.projectId : typeof args.projectId === "string" ? args.projectId : undefined;
			const scopedTarget = target && (readableProjectIds.includes(target) || name === "task_handoff" && reply.status === "completed" ||
				name === "worker_control" && offeredRecoveries.get(String(args.executionId)) === target ||
				name === "worker_resolve_memory" && offeredMemoryQuestions.get(String(args.questionId))?.projectId === target)
				? target : progressScope.projectId;
			await recordRunProgress({ scope: { ...progressScope,
				projectId: scopedTarget,
				taskId: typeof body?.taskId === "string" ? body.taskId : scopedTarget === projectId ? taskId : undefined,
				productionId: typeof body?.productionId === "string" ? body.productionId : scopedTarget === projectId ? productionId : undefined,
			}, entry: { id: callId, agent: "main", label, sessionRef,
				state: reply.status === "completed" || reply.status === "no-match" ? "completed" :
					reply.status === "waiting" ? "waiting" : reply.status === "retryable" ? "failed" : "unknown" } }).catch(() => undefined);
		}
		if (reply.status === "completed") {
			const refs = readableProjectIds.flatMap(id => collectProjectRefs(value, id));
			if (refs.length) memory.references = [...new Map([...memory.references, ...refs]
				.map(ref => [JSON.stringify(ref), ref])).values()].slice(-32);
			if (name === "task_handoff" && value && typeof value === "object" && "projectId" in value && typeof value.projectId === "string") {
				const {projectId,productionId,taskId} = value as {projectId:string;productionId?:string;taskId?:string};
				memory.handoffBindings = [...(memory.handoffBindings ?? []), {projectId,productionId,taskId}];
			}
		}
		if (name === "project_edit" && value && typeof value === "object") {
			if ("semanticProposal" in value && typeof value.semanticProposal === "string" && access !== "preview")
				memory.semanticProposal = value.semanticProposal;
			if (reply.status === "completed" && "semanticCard" in value && isCard(value.semanticCard)) {
				memory.semanticCard = value.semanticCard;
				memory.taskId ??= value.semanticCard.taskId;
			}
		}
		memory.receipts.push({ name, callId, status: reply.status, bytes: new TextEncoder().encode(JSON.stringify(value)).length,
			ms: Math.round(performance.now() - start) });
		await options.persist(memory);
		return { ...reply, value: value && typeof value === "object" && !Array.isArray(value)
			? { ...value, callId } : { result: value, callId } };
	} }).catch(async error => {
		await recordSession("unknown");
		throw error;
	});
	await recordSession(result?.type === "done" && result.reason === "complete" ? "completed" : "unknown");
	if (!result || result.type === "fallback") throw new Error(result?.reason ?? "Pi 工程会话暂时不可用。");
	if (result.trace) {
		const events = result.trace.events.filter((event): event is Record<string, unknown> => !!event && typeof event === "object");
		memory.trace = { used: result.trace.used, reason: result.trace.reason, error: result.trace.error,
			tools: [...new Set(events.flatMap(e => e.type === "model_request" && Array.isArray(e.tools)
				? e.tools.filter((t): t is string => typeof t === "string") : []))],
			results: events.flatMap(e => e.type === "tool_finished" && typeof e.name === "string" &&
				typeof e.status === "string" && typeof e.callId === "string" ? [{ name: e.name, status: e.status, callId: e.callId }] : []) };
		await options.persist(memory);
	}
	const expected = new Set((options.deliveries ?? []).map(d => d.operationId)).size;
	const complete = result.reason === "complete" && readDeliveries.size >= expected;
	const pendingEdit = projectConflictFeedback(observations);
	const answer = changedClarification ? [pendingEdit, changedClarification.question].filter(Boolean).join("\n") : pendingEdit && memory.clarification ? pendingEdit + "\n" + memory.clarification.question : pendingEdit ?? result.text.trim();
	const finalQuestion = memory.clarification;
	const lastHostResolution = observations.findLast(o => o.name === "project_search_assets" || o.name === "project_edit" || o.name === "project_clarify");
	const grounded = finalQuestion && lastHostResolution?.status === "waiting" && lastHostResolution.name !== "project_clarify" &&
		!observations.some(o => o.name === "project_edit" && o.status === "completed") ? finalQuestion.question :
		finalQuestion ? clarificationQuestion(answer, finalQuestion.candidates) : answer;
	return { complete, text: [readDeliveries.size < expected ? "已保存交付版本，原查询尚未读齐所需工程事实。" : grounded, ...(result.reason === "complete" ? [] :
		["本轮停止（" + result.reason + "），已记录 " + memory.receipts.length + " 次工具回执。"])].filter(Boolean).join("\n") || "本轮没有取得答复。",
		projectTurn: memory, semanticCard: memory.semanticCard, semanticProposal: memory.semanticProposal };
}

function isCard(value: unknown): value is SemanticCard {
	if (!value || typeof value !== "object") return false;
	const c = value as Partial<SemanticCard>;
	return typeof c.taskId === "string" && typeof c.sceneId === "string" && typeof c.operationId === "string" && Number.isInteger(c.number);
}

export async function sourceDelivery(receipts: ProjectObservation[], callId: unknown, projectId: string): Promise<DeliveryRef | undefined> {
	const receipt = receipts.find(r => r.callId === callId && r.status === "completed");
	if (receipt?.name === "task_handoff" && receipt.value && typeof receipt.value === "object" && "sourceDelivery" in receipt.value) {
		const source = receipt.value.sourceDelivery;
		if (isCard(source) && "projectId" in source && source.projectId === projectId) {
			const delivery = { ...source, projectId };
			await verifiedDelivery(delivery);
			return delivery;
		}
	}
	if (receipt && ["project_read", "project_locate", "context_get"].includes(receipt.name)) {
		const record = receipt.value;
		const source = receipt.name === "context_get" ? record && typeof record === "object" && "currentVersion" in record && record.currentVersion : record;
		const refs = collectProjectRefs(source, projectId).filter(ref => "version" in ref);
		const ids = new Set(refs.map(r => JSON.stringify([r.taskId,r.version,r.sceneId,r.revision])));
		if (ids.size !== 1) return;
		const ref = refs[0];
		const saved = await readSemanticVersion({ projectId: ref.projectId, taskId: ref.taskId, number: ref.version });
		if (saved?.sceneId === ref.sceneId && saved.revision === ref.revision) return { projectId, taskId:ref.taskId, sceneId:saved.sceneId, number:saved.number, operationId:saved.operationId };
		return;
	}
	if (receipt?.name !== "project_edit") return;
	const value = receipt?.value;
	if (value && typeof value === "object" && "semanticCard" in value && isCard(value.semanticCard))
		return { projectId, ...value.semanticCard };
}
