import { editFailureFromReceipts, workerHandoffFeedback, type WorkerReport } from "../../../../../../rust/ad-script/worker-report";
import { readProjectManuscript } from "./project-manuscript";
import { saveConversationManuscript } from "./manuscript-store";
import { productionTarget } from "../../../../../../rust/ad-script/production";
import { asksForExplanation } from "../../../../../../rust/ad-script/chat";
import { currentProjectMemory, type ProjectMemoryChange, type ProjectMemoryRef } from "../../../../../../rust/ad-script/project-memory";
import { readProjectMemory, selectedProjectMemory, writeProjectMemory } from "./project-memory-store";
import { readProjectSlots, saveProjectSlots } from "./project-slot-store";
import { affectedProductionSlots, recordProductionSlotChange } from "./production-slot-change";
import { recordProductionMemoryAnswer } from "./production-memory-conflict";
import type { ProjectSlots } from "../../../../../../rust/ad-script/project-slots";
import { fetchCatalog } from "./projection";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { exportProjectFromChat, uploadProjectFiles } from "./project-transfer";
import { readEditSupplement, recordRunProgress, workerExecutions } from "./worker-executions";
import { projectChats } from "./chat-store";
import { conversationCheckpoints } from "./conversation-checkpoints";
import { misplacedResumeSearch, rollingResumeTarget, type RollingHandoff } from "../../../../../../rust/ad-script/rolling-chat";
import { verifiedDelivery } from "./project-delivery";
import { isProjectObjectRef, matchesProjectRef, projectVersionRef } from "../../../../../../rust/ad-script/project-facts";
import type { CheckedEditCondition } from "../../../../../../rust/ad-script/project-edit-condition";
import { type projectConversationScope, projectReadScopeFailure, resolveReadProject } from "../../../../../../rust/ad-script/project-references";
import { EditorCore } from "@/core";
import { runPiWorkbench } from "@/lib/ad-runtime/pi-workbench-client";
import type { RequestUnderstanding } from "../../../../../../rust/ad-script/request-understanding";
import { loadAiSettings } from "@/lib/ad-runtime/ai-settings-client";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { clarificationText, collectProjectRefs, narrowProjectAccess, projectConflictFeedback, scopedTaskDetails, type DeliveryRef, type EditHandoff, type ProjectAccess, type ProjectObjectRef } from "../../../../../../rust/ad-script/project-turn";
import type { TaskCheckpoint } from "../../../../../../rust/ad-script/query-rewrite";
import { executeProjectEdit } from "./project-edits";
import type { EditWorkerBaseline } from "../../../../../../rust/ad-script/edit-recovery";
import { pendingEditWorkerQuestions, readEditWorkerBaseline } from "./edit-worker-recovery";
import { currentWorkerExecutions } from "../../../../../../rust/ad-script/worker-execution";
import { compareVerifiedDeliveries, readProjectFacts } from "./project-facts";
import { readProjectAssets, verifiedAssetSelection } from "./project-assets";
import { readLatestSemanticVersion, readSemanticRun, readSemanticVersion, type SemanticCard, type SemanticRun } from "./semantic-ledger";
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
	rollingWait?: { operationId: string; reason: string };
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
	requestUnderstanding?: RequestUnderstanding;
	actor?: "editor";
	editRecoveryBaseline?: EditWorkerBaseline;
	evidence?: { name: string; callId: string; excerpt: string }[];
	editCondition?: CheckedEditCondition;
	editHandoff?: EditHandoff;
	memoryRefs?: ProjectMemoryRef[];
	sourceUserMessageId?: string;
	attachedFiles?: File[];
	workerControl?: (args: Record<string, unknown>) => Promise<PiWorkbenchReply>;
	rollingTasks?: RollingHandoff[];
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
	let resolvedClarification: string | undefined;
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
		.slice(-12).map(m => ({ role: m.role, sourceMessageId: m.id, text: m.text.slice(0, 1600) }));
	const currentMessageId = options.sourceUserMessageId && chat.messages.some(m =>
		m.id === options.sourceUserMessageId && m.role === "user" && m.text === message) ? options.sourceUserMessageId : runId;
	const fullMessages = new Set([currentMessageId, runId, ...history.map(m => m.sourceMessageId)]);
	const active = editor.project.getActiveOrNull();
	const context = { conversationId: chat.id, runId, ...(projectId && { projectId }), ...(taskId && { taskId }), ...(productionId && { productionId }) };
	const openingScene = active ? editor.scenes.getActiveSceneOrNull()?.id : undefined;
	const offered = pending?.candidates.filter(isProjectObjectRef) ?? [];
	const first = offered[0];
	const offeredVersion = first && offered.every(ref => ref.projectId === first.projectId && ref.taskId === first.taskId &&
		ref.version === first.version && ref.sceneId === first.sceneId && ref.revision === first.revision) ? first : undefined;
	const scope = { rollingTasks: options.rollingTasks?.length ? options.rollingTasks : undefined,
		recoveryCandidates: options.recoveryCandidates?.map(candidate => ({ ...candidate,
		title: candidate.title.slice(0, 300), stateDetail: candidate.stateDetail?.slice(0, 500) })),
		workerReport: options.workerReport && {
		...options.workerReport, detail: options.workerReport.detail.slice(0, 4000),
		question: options.workerReport.question && { ...options.workerReport.question, prompt: options.workerReport.question.prompt.slice(0, 2000) },
	}, attachedFiles: options.attachedFiles?.map(file => ({ name: file.name, size: file.size, type: file.type })), evidence: options.evidence,
		editHandoff: options.editHandoff, sourceUserMessageId: options.sourceUserMessageId,
		editCondition: options.editCondition && { quote: options.editCondition.quote, reason: options.editCondition.reason,
			targetRef: options.editCondition.target, elementId: options.editCondition.elementId, workingRevision: options.editCondition.workingRevision },
		projectMemory: await selectedProjectMemory(projectId, options.memoryRefs).catch(() => []), selected: projectId || null, open: active?.metadata.id, sceneId: openingScene,
		discussion: chat.discussionProjectId ? {projectId:chat.discussionProjectId,...chat.discussions?.[chat.discussionProjectId]} : undefined,
		recentUserMessages: recentSources.map(({ id, text }) => ({
			sourceMessageId: id, ...(!fullMessages.has(id) && { preview: text.slice(0, 500) }),
		})),
		productionId, taskId, access, ...(!projectId && {readableProjects,
			...(options.binding?.ambiguous.length && {ambiguousProjects:options.binding.ambiguous,
				detail:"存在同名项目，须用工作台的 @ 项目选择明确归属。其他已明确的工程仍可分别读取。"}),
		}), checkpoints: options.checkpoints.filter(inScope).slice(0,12)
			.map(c => ({ projectId:c.projectId,taskId:c.taskId,operationId:c.operationId,checkpointId:c.operationId,stage:c.stage,segmentId:c.segmentId })),
		pendingClarification: original && pending ? {
			...pending, original: originalText?.slice(0,2000),
			...(offeredVersion && offeredVersion.sceneId !== openingScene && {bindingStatus:"scene-changed", detail:"候选版本与当前工作轨不同。使用原 continuationId 重新定位，只有仍有歧义才提问。"}),
		} : undefined, deliveries: options.deliveries?.map((d,index,list) => ({
			...d, role: index === list.length - 1 ? "delivered" : "reference",
		})), pendingProposalId: options.proposalId };
	const rollingResume = !options.actor && !options.workerReport && !pending && access === "apply" && options.workerControl
		? rollingResumeTarget(options.requestUnderstanding, options.rollingTasks ?? [], chat.id) : undefined;
	const turn = { currentMessageId, history, scope: JSON.stringify(scope), constraints: [access], references, rollingResume,
		requestUnderstanding: options.requestUnderstanding };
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
		if (name === "project_search_assets" && access === "apply") {
			const redirect = misplacedResumeSearch(rollingResume, args);
			if (redirect) return { status: "unresolved", value: redirect };
		}
		if (name === "worker_return_fact" || options.workerReport && name === "project_search_assets") {
			const report = options.workerReport;
			const checkpoint = report && options.checkpoints.find(c => c.projectId === report.projectId && c.taskId === report.taskId &&
				c.operationId === report.operationId && c.stage === "footage" && c.targetId);
			if (name === "project_search_assets" && checkpoint && args.ref === undefined &&
				(args.operationId === undefined || args.operationId === checkpoint.operationId)) {
				args = { ...args,
					operationId: args.operationId ?? checkpoint.operationId, segmentId: args.segmentId ?? checkpoint.segmentId,
					targetId: args.targetId ?? checkpoint.targetId };
			}
			if (name === "worker_return_fact") {
				if (!checkpoint || !options.returnWorkerFact)
					return { status: "unresolved", value: "本回执没有关联的待查目标。" };
				const observation = observations.find(item => item.callId === args.callId && item.name === "project_search_assets" && item.status === "completed");
				const proof = verifiedAssetSelection(observation?.value);
				const source = proof?.selection.pictures.find(picture =>
					picture.source.assetId === args.assetId && picture.targetIds.includes(checkpoint.targetId!))?.source;
				if (!source || !proof?.selection.publishRevision || proof.operationId !== checkpoint.operationId ||
					proof.segment.id !== checkpoint.segmentId)
					return { status: "unresolved", value: "缺少当前待查目标及已核验原片的实际回执。" };
				return options.returnWorkerFact({ assetId: source.assetId, sourceName: source.sourceName,
					publishRevision: proof.selection.publishRevision });
			}
		}
		if (name === "project_constrain") {
			access = narrowProjectAccess(access, args, message);
			memory.access = access;
			return { status:"completed", value:{ access, quote: args.quote } };
		}
		if (name === "project_clarify") {
			const refs = Array.isArray(args.candidates) ? args.candidates.filter(isProjectObjectRef) : [];
			if (typeof args.question !== "string" || !args.question.trim())
				return { status:"unresolved", value:"请提供可回答的问题。" };
			memory.clarification = { id:runId, ...(options.sourceUserMessageId && { sourceMessageId:options.sourceUserMessageId }), question:clarificationQuestion(args.question, refs), candidates:refs,
				forAction: args.forAction === "edit" && !asksForExplanation(message) ? "edit" : "read" };
			return {status:"waiting",value:memory.clarification};
		}
		const scopedAction = name === "project_edit" || name === "project_search_assets";
		const scopedText = typeof args.actionText === "string" && args.actionText.trim() ? args.actionText : undefined;
		const editRef = args.targetRef ?? args.ref;
		if (options.actor === "editor" && name === "project_search_assets" && args.sourceQueries === undefined &&
			isProjectObjectRef(editRef) && editRef.segmentId) {
			const targets = options.editHandoff?.targets?.filter(({ ref }) =>
				ref.taskId === editRef.taskId && ref.projectId === editRef.projectId && ref.segmentId === editRef.segmentId) ?? [];
			const sourceQueries = (targets.find(t => t.elementId === args.elementId) ?? targets.find(t => !t.elementId))?.sourceQueries;
			if (sourceQueries) args = { ...args, sourceQueries };
		}
		let source = message;
		if (scopedAction && args.continuationId !== undefined) {
			const offeredNow = memory.clarification?.id === runId ? memory.clarification : undefined;
			const question = [offeredNow, pending].find(item => item?.id === args.continuationId);
			if (question?.forAction === "edit") {
				memory.clarification = question;
				if (question !== offeredNow && originalText) source = originalText + "\n用户补充：" + message;
			}
		}
		const stepInstruction = scopedText ?? source;
		const failed = scopedAction && failedComparison(stepInstruction);
		if (failed) return failed;
		if (name === "project_slots_get" || (!options.actor && (name === "project_slots_set" || name === "project_slots_sync"))) {
			const owner = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (!owner || !options.projects.some(project => project.id === owner))
				return { status: "unresolved", value: "项目槽位需明确实际项目。" };
			const current = await readProjectSlots(owner);
			if (name === "project_slots_sync") {
				if (access !== "apply" || !options.resumeSlotChange)
					return { status: "waiting", value: "本轮只读，项目槽位保持原状态。" };
				if (!current || args.revision !== undefined && current.revision !== args.revision)
					return { status: "expired", value: "项目槽位不存在或修订已变化。" };
				const target = (await affectedProductionSlots(owner)).find(row => row.executionId === args.executionId);
				if (!target || target.closed)
					return { status: "unresolved", value: "指定的原任务已关闭或当前不可定位。" };
				if (target.currentRevision === current.revision)
					return { status: "completed", value: { projectId: owner, taskId: target.taskId, revision: current.revision } };
				const needsNewVersion = target.savedVersion || current.skuId && current.skuId !== target.skuId;
				if (args.mode === "remaining" && needsNewVersion)
					return { status: "unresolved", value: "所选规格或保存状态需要另存版本才能应用。" };
				const mode = args.mode === "new_version" || needsNewVersion ? "new_version" : "remaining";
				const applied = await recordProductionSlotChange({
					id: runId, projectId: owner, taskId: target.taskId, operationId: target.operationId,
					productionId: target.productionId, mode, slots: current,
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
			if (access !== "apply") return { status: "waiting", value: "本轮只读，项目槽位保持原状态。" };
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
				if (ids.some(id => !assets.some(asset => asset.assetId === id && (!skuId || asset.boundSkuId === skuId))))
					return { status: "retryable", value: "指定的素材不在项目和规格范围内。" };
			}
			const result = await saveProjectSlots(owner, typeof args.revision === "number" ? args.revision : current?.revision ?? 0, {
				productId: productId || (skuOwner ? skuOwner.id : undefined), skuId, assetScope,
			}, { chatId: chat.id, messageId: runId, originalText: message });
			return result ? { status: "completed", value: { projectId: owner, slots: result, affected: await affectedProductionSlots(owner) } }
				: { status: "expired", value: "槽位已变化，请按当前修订重新核对。" };
		}
		if (!options.actor && (name === "asset_upload" || name === "export_start")) {
			const owner = resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (!owner || access !== "apply")
				return { status: "waiting", value: "请先核对实际项目和本轮用户的执行授权。" };
			if (name === "export_start") return exportProjectFromChat({
				editor, projectId: owner, taskId: owner === projectId ? taskId : undefined, runId,
				request: message, ref: args.ref, format: args.format, signal,
			});
			const category = args.category === "操作演示" || args.category === "产品展示" ? args.category : undefined;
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
			const owner = offered && (args.projectId === undefined || offered.projectId === args.projectId)
				? offered.projectId : resolveReadProject(projectId, readableProjectIds, args.projectId);
			const decision = args.decision;
			const operationId = typeof args.operationId === "string" ? args.operationId : offered ? offered.operationId : undefined;
			if (!owner || !operationId ||
				typeof args.questionId !== "string" || typeof args.memoryId !== "string" || !Number.isInteger(args.revision) ||
				decision !== "task_exception" && decision !== "keep_requirement" && decision !== "use_updated_requirement")
				return { status: "unresolved", value: "需提供实际任务、待答和项目记忆修订。" };
			if (access !== "apply" || !options.resumeMemoryConflict)
				return { status: "waiting", value: "本轮只读，待答保持原状态。" };
			const target = await readSemanticRun({ projectId: owner, operationId });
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
			const rows = currentWorkerExecutions(await workerExecutions(args.projectId && owner ? { projectId: owner } : { chatId: chat.id }));
			const current = (await projectChats(chat.projectId)).find(c => c.id === chat.id) ?? chat;
			const pendingEdits = pendingEditWorkerQuestions(current);
			const recoverableHere = !args.projectId && currentChatTaskScope;
			for (const row of rows) {
				if (recoverableHere && row.projectId && row.recoverable && row.chatIds.includes(chat.id) &&
					options.projects.some(project => project.id === row.projectId)) offeredRecoveries.set(row.id, row.projectId);
			}
			return { status: "completed", value: rows.filter(row => row.projectId
				? readableProjectIds.includes(row.projectId) || offeredRecoveries.has(row.id) :
				row.chatIds.includes(chat.id)).slice(0, 30).map(({ id, projectId, taskId, productionId, operationId, kind, state, live, currentTool,
					recoverable, closed, endedAt, endReason, stateDetail, messages }) => {
					const pendingEdit = !live && kind === "edit" && pendingEdits.find(q => q.projectId === projectId && q.operationId === operationId);
					return { id, projectId, taskId, productionId, operationId, kind, state: !live && (state === "running" || state === "starting") ? "interrupted" : state,
						live, currentTool: live ? currentTool : undefined, projectName: options.projects.find(project => project.id === projectId)?.name,
						recoverable, closed, endedAt, endReason, stateDetail: stateDetail?.slice(0, 500),
						...(pendingEdit && { pendingEdit, nextAction: "edit_video" }),
						messages: messages.slice(-5).map(({ messageId, state, scope, tool }) => ({ messageId, state, scope, tool })) };
				}) };
		}
		if (name === "worker_control" && !options.actor && options.workerControl) {
			if (access !== "apply") return { status: "waiting", value: "当前用户未授权变更任务状态。" };
			if (args.action === "pause_all" || args.action === "resume" && args.checkpointId)
				return options.workerControl(args);
			const offered = typeof args.executionId === "string" && offeredRecoveries.get(args.executionId);
			const recoveryProject = offered && (args.action === "resume" || args.action === "close") &&
				(args.projectId === undefined || args.projectId === offered) ? offered : undefined;
			const owner = recoveryProject ?? resolveReadProject(projectId, readableProjectIds, args.projectId);
			if (args.projectId && !owner)
				return { status: "unresolved", value: "需要实际项目。" };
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
			if (access !== "apply") return { status: "waiting", value: "本轮只读，项目记忆保持原状态。" };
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
			const current = (await projectChats(chat.projectId).catch(() => [])).find(c => c.id === chat.id) ?? chat;
			const checkpoints = await conversationCheckpoints(current, options.projects).catch(() => options.checkpoints);
			const canUse = (id: string | undefined) => !!id && readableProjectIds.includes(id);
			const speech = checkpoints.some(c => c.stage === "narration" && canUse(c.projectId))
				? await loadAiSettings().catch(() => undefined) : undefined;
			const opened = active?.metadata.id === projectId ? editor.scenes.getActiveSceneOrNull()?.id : undefined;
			const card = opened && cards.findLast(c => c.sceneId === opened && inScope({projectId,taskId:c.taskId}));
			const owner = taskId || (card ? card.taskId : undefined);
			const version = owner && await readLatestSemanticVersion({projectId,taskId:owner}).catch(() => undefined);
			const editTarget = version && version.edit?.target;
			const editOrdinal = version && editTarget ? version.arrangement.segments.findIndex(s => s.id === editTarget.segmentId) + 1 : 0;
			const currentVersion = version && version.sceneId === opened ? {
				ref: projectVersionRef(version), adoptedCopyRevision: version.arrangement.copy.revision,
				...(editTarget && editOrdinal && { lastEditTarget: {
					ref: projectVersionRef(version, editTarget.segmentId), ordinal: editOrdinal, elementId: editTarget.elementId,
				} }),
				detail: "该保存版关联实际采用稿和成片段落，可按此版本查读。",
			} : undefined;
			return { status: "completed", value: {
			...scope, access, projects: options.projects, references, currentVersion,
			...(speech && { narrationService: { configured: !!speech.dashscopeSource, defaultVoice: speech.defaultVoice } }),
			...(memory.clarification?.id === runId && { pendingClarification: {...memory.clarification, original:message} }),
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
			workerQuestions: pendingEditWorkerQuestions(current).filter(row => canUse(row.projectId)),
			pending: current.questionLedger?.questions.filter(q => canUse(q.projectId) &&
				["asked", "queued", "deferred"].includes(q.status)).map(q => {
				const owner = current.messages.find(row => row.id === q.messageId && row.projectId === q.projectId);
				const slot = q.kind === "slot" ? owner?.waitingSlot : undefined;
				const choices = slot?.choices ?? owner?.pendingProject?.candidates.map(({ id, name }) => ({ id, label: name }));
				return { questionId: q.id, kind: q.kind, status: q.status, projectId: q.projectId, taskId: q.taskId,
					productionId: q.productionId, checkpointId: q.sourceId, gap: q.gap, prompt: q.prompt.slice(0, 800),
					...(q.kind === "gap" && q.gap?.targetId && { visualUpdate: "apply_pending 的 answer.type=update-segment 可更新此目标的画面要求。" }),
					...(slot && { field: slot.field, requestedDetail: slot.modelField,
						choices: choices?.map(({ id, label }, index) => ({ id, label, ordinal: index + 1 })) }) };
			}),
		} };
		}
		if (name === "task_handoff") return !options.actor && (access === "apply" || args.action === "edit_video")
			? options.handoff({ ...args, editAccess: access }, observations)
			: { status: "waiting", value: { access, reason: "本轮只展示方案，任务保持原状态。" } };
		if (name === "manuscript_record") {
			const source = args.sourceMessageId === undefined || args.sourceMessageId === runId ? {id:runId,text:message} :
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
			if (name === "project_locate" && args.kind === "versions") {
				const rows = await Promise.all(matches.map(async candidate => {
					const actual = await verifiedDelivery(candidate).catch(() => undefined);
					return actual && { ref: projectVersionRef(actual) };
				}));
				return { status: "completed", value: { rows: rows.filter(Boolean) } };
			}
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
				return compareVerifiedDeliveries(actual,target);
			}
			const scopedArgs = name === "project_locate" ? { ...args, taskId: d.taskId, selector: "version", version: d.number } : args;
			return readProjectFacts({ name, args: scopedArgs, projectId: d.projectId, taskId: d.taskId, cards:[d], editor, signal });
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
		if (["asset_get", "asset_list", "project_search_assets"].includes(name)) {
			const requestedProject = args.projectId ?? (isProjectObjectRef(args.ref) ? args.ref.projectId : undefined);
			const owner = resolveReadProject(projectId, readableProjectIds, requestedProject);
			if (!owner) return { status: "waiting", value: { reason: "这个操作需要明确一个目标工程。", readableProjects } };
			return readProjectAssets({ projectId: owner, taskId: owner === projectId ? taskId : undefined, signal, name, args, message: source, editor });
		}
		if (!projectId) return { status: "waiting", value: { reason: "这个操作需要明确一个目标工程。", readableProjects, ambiguousProjects: options.binding?.ambiguous } };
		const scoped = { projectId, taskId, signal, name, args };
		if (name === "project_edit" && options.actor === "editor") {
			const editSupplement = args.supplementRef === undefined || args.action === "confirm" ? undefined :
				await readEditSupplement(context, args.supplementRef).catch(() => undefined);
			const reply = await executeProjectEdit({ ...scoped, editor, chatId: chat.id, runId, message:source, instruction:stepInstruction, access, receipts: observations,
				recoveryBaseline: memory.semanticCard ? undefined : options.editRecoveryBaseline,
				status: options.status, proposalId: options.proposalId, editCondition: options.editCondition, editSupplement });
			if (reply.status === "completed" && typeof args.continuationId === "string") resolvedClarification = args.continuationId;
			return reply;
		}
		return { status: "unresolved", value: { reason: "此工程回合未登记该工具。" } };
	}
	if (options.actor === "editor" && projectId && taskId)
		memory.editRecoveryBaseline = options.editRecoveryBaseline ?? await readEditWorkerBaseline(editor, projectId, taskId).catch(() => undefined);
	const persistMemory = () => options.persist(memory).catch(() => undefined);
	await persistMemory();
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
		const { name, args, callId } = command;
		options.status("正在处理 " + name + "…");
		const start = performance.now();
		const reply = await execute(name, args, toolSignal).catch((error: unknown): PiWorkbenchReply => ({
			status: toolSignal.aborted ? "cancelled" : "retryable",
			value: error instanceof Error ? error.message : "工作台工具执行失败。",
		}));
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
				...(typeof body?.detail === "string" ? { detail: body.detail } :
					typeof body?.reason === "string" && { detail: body.reason }),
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
			if ("rollingWait" in value && "operationId" in value && typeof value.operationId === "string" &&
				"text" in value && typeof value.text === "string") {
				memory.rollingWait = { operationId: value.operationId, reason: value.text };
				if ("taskId" in value && typeof value.taskId === "string") memory.taskId ??= value.taskId;
			}
			if ("semanticProposal" in value && typeof value.semanticProposal === "string" && access !== "preview")
				memory.semanticProposal = value.semanticProposal;
			if (reply.status === "completed" && "semanticCard" in value && isCard(value.semanticCard)) {
				if (value.semanticCard.operationId === memory.rollingWait?.operationId) delete memory.rollingWait;
				memory.semanticCard = value.semanticCard;
				memory.taskId ??= value.semanticCard.taskId;
			}
		}
		memory.receipts.push({ name, callId, status: reply.status, bytes: new TextEncoder().encode(JSON.stringify(value)).length,
			ms: Math.round(performance.now() - start) });
		await persistMemory();
		return { ...reply, value: value && typeof value === "object" && !Array.isArray(value)
			? { ...value, callId } : { result: value, callId } };
	} }).catch(async error => {
		await recordSession("unknown");
		throw error;
	});
	await recordSession(result?.type === "done" && result.reason === "complete" ? "completed" : "unknown");
	if (!result || result.type === "fallback") throw new Error(result?.reason ?? "Pi 工程会话暂时不可用。");
	if (memory.clarification?.id === resolvedClarification) delete memory.clarification;
	if (result.trace) {
		const events = result.trace.events.filter((event): event is Record<string, unknown> => !!event && typeof event === "object");
		memory.trace = { used: result.trace.used, reason: result.trace.reason, error: result.trace.error,
			tools: [...new Set(events.flatMap(e => e.type === "model_request" && Array.isArray(e.tools)
				? e.tools.filter((t): t is string => typeof t === "string") : []))],
			results: events.flatMap(e => e.type === "tool_finished" && typeof e.name === "string" &&
				typeof e.status === "string" && typeof e.callId === "string" ? [{ name: e.name, status: e.status, callId: e.callId }] : []) };
		await persistMemory();
	}
	const complete = result.reason === "complete";
	const pendingEdit = projectConflictFeedback(observations);
	const handoffFeedback = !options.actor && !options.workerReport && workerHandoffFeedback(observations);
	const independentResult = handoffFeedback && observations.some(entry => entry.status === "completed" &&
		!["context_get", "worker_executions", "worker_control", "asset_list", "asset_get"].includes(entry.name));
	const answer = pendingEdit && memory.clarification ? pendingEdit + "\n" + memory.clarification.question :
		pendingEdit ?? (handoffFeedback ? [handoffFeedback, independentResult && result.text.trim()].filter(Boolean).join("\n\n") : result.text.trim());
	const finalQuestion = memory.clarification;
	const lastHostResolution = observations.findLast(o => o.name === "project_search_assets" || o.name === "project_edit" || o.name === "project_clarify");
	const grounded = finalQuestion && lastHostResolution?.status === "waiting" && lastHostResolution.name !== "project_clarify" &&
		!observations.some(o => o.name === "project_edit" && o.status === "completed") ? finalQuestion.question :
		finalQuestion ? clarificationQuestion(answer, finalQuestion.candidates) : answer;
	const editFailure = options.actor === "editor" && !finalQuestion && !memory.semanticProposal ? editFailureFromReceipts(observations) : undefined;
	const text = [grounded, ...(result.reason === "complete" ? [] :
		["本轮停止（" + result.reason + "），已记录 " + memory.receipts.length + " 次工具回执。"])].filter(Boolean).join("\n") || "本轮没有取得答复。";
	return { complete, text: editFailure ?? text, editFailure, endReason: result.reason, projectTurn: memory,
		semanticCard: memory.semanticCard, semanticProposal: memory.semanticProposal };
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
