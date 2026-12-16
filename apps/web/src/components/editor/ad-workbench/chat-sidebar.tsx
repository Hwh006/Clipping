"use client";
import { projectVersionRef } from "../../../../../../rust/ad-script/project-facts";
import { bindEditCondition, hasEditCondition } from "../../../../../../rust/ad-script/project-edit-condition";
import { runProjectChat, sourceDelivery, type ProjectHandoff, type ProjectTurnMemory } from "./project-agent";
import { verifiedAssetSelection } from "./project-assets";
import { UnavailableDeliveryProject, verifiedDelivery } from "./project-delivery";
import { pendingEditWorkerQuestions, reconcileEditWorker } from "./edit-worker-recovery";
import { boundProjectTask, handoffSource, handoffInstruction, handoffTask, manuscriptNamedProject, persistedProjectFeedback, projectAccess, selectHandoffCheckpoint } from "../../../../../../rust/ad-script/project-turn";


import { previewCaptionUrl } from "@/lib/ad-script/preview-caption";
import { aiRequestHeaders, bindAiOperation, bindModelLog, openAiSettings, saveAiSettings, useAiSettings, type AiProvider } from "@/lib/ad-runtime/ai-settings-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMcpBridge } from "@/lib/ad-runtime/use-mcp-bridge";
import { McpPairingButton } from "./mcp-pairing-button";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import {
	AtSign,
	Check,
	ChevronRight,
	CircleAlert,
	Film,
	History,
	LoaderCircle,
	MessageSquare,
	PanelRightClose,
	PanelRightOpen,
	Plus,
	X,
} from "lucide-react";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useContainerSize } from "@/hooks/use-container-size";
import { Button } from "@/components/ui/button";
import { ChatComposerAction, chatComposerMode } from "./chat-composer-action";
import { useOverlayOpenChange } from "@/components/ui/use-overlay-open-change";
import { recordRunProgress, closeWorkerExecution, linkWorkerRecovery, stopWorkerExecution, stopChatWorkers, supplementWorker, workerExecutions } from "./worker-executions";
import { editWorkerOutcome, shortWorkerCause, workerReportKey, workerReportText, type WorkerReport } from "../../../../../../rust/ad-script/worker-report";
import { currentWorkerExecutions } from "../../../../../../rust/ad-script/worker-execution";
import { WorkerRunMessages, type RecoveryCandidate, type RecoveryFeedback } from "./worker-run-messages";
import { requestsCurrentCut, type PendingAdBrief } from "@/lib/ad-script";
import { handleResourceIntent } from "./resource-intent";
import { bindAgentQuestionAction, openQuestion, type QuestionDecision, type QuestionLedger } from "../../../../../../rust/ad-script/pending-questions";
import { syncChatQuestions, currentChatQuestion, chatQuestionForMessage, captureQuestionMessage,
	acceptQuestionReply, claimChatDecision, settleChatDecision, readGapDecisionResult } from "./pending-questions";
import { manuscriptSource, readManuscript, conversationManuscript, resolveManuscriptReference, saveConversationManuscript } from "./manuscript-store";
import type { AdoptTaskDraft } from "../../../../../../rust/ad-script/task-manuscript";
import { conversationCheckpoints } from "./conversation-checkpoints";
import { readRollingHandoffs } from "./rolling-handoffs";
import { bindRollingHandoff, offeredChatTasks, type RetryPermission } from "../../../../../../rust/ad-script/rolling-chat";
import { allocateVideoProject, createChatProject } from "./video-project";
import { bindTaskContinuation, type ContinuationTurn } from "../../../../../../rust/ad-script/task-continuation";
import { chatDb, projectChats, upgradeChat } from "./chat-store";
import type { PendingProjectChoice, ProjectReply } from "./project-chat";
import { chooseProduction, productionTarget, projectForProductionView, type ProductionBinding } from "../../../../../../rust/ad-script/production";
import { planPiProjectBatch } from "../../../../../../rust/ad-script/pi-project-batch";
import { dispatchIndependentTasks, intentDispatchGate, planIntentDispatch, type IntentDispatchReceipt, type IntentDispatchTask } from "../../../../../../rust/ad-script/multi-intent-dispatch";
import { visualDispatchCondition } from "../../../../../../rust/ad-script/visual-dispatch-condition";
import { SemanticPictureEditError } from "../../../../../../rust/ad-script/semantic-picture-edit";
import { projectConversationScope, projectReferencesInText, verifiedProjectReferences } from "../../../../../../rust/ad-script/project-references";
import { preserveSuppliedManuscript, semanticCutRequest } from "../../../../../../rust/ad-script/semantic-request";
import { suppliedCopyReply } from "../../../../../../rust/ad-script/production-request";
import { declinedCopy } from "../../../../../../rust/ad-script/copy";
import { recentQueryTurns, resumeQuery, type QueryRewriteInput, type QueryRewriteResult } from "../../../../../../rust/ad-script/query-rewrite";
import { requestPath, understandRequest, type RequestStage, type RequestUnderstanding } from "../../../../../../rust/ad-script/request-understanding";
import {
	isIntent,
	parseIntentRecognition,
	productionIntent,
	recognizedIntent,
	recognizeIntentByRules,
	type IntentRecognition,
	type IntentPlan,
	type IntentRelation,
} from "../../../../../../rust/ad-script/intent-recognition";
import { editorTurnOperation } from "@/lib/ad-runtime/host";
import { useEditor } from "@/editor/use-editor";
import { EditorCore } from "@/core";
import { navigateProjectView, useProjectTabs } from "@/editor/project-tabs";
import { storageService } from "@/services/storage/service";
import { fetchCatalog } from "./projection";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { projectSourceScope } from "../../../../../../rust/ad-script/project-source-scope";
import { loadTasks } from "./task-store";
import {
	classifyConversation,
	isProjectNavigationOnly,
	nameForNewProject,
	namedProjects,
	readIntent,
	productionRequest,
	requestsSeparateVideo,
	resumesSlot,
	type Intent,
	type IntentFacts,
	type SlotChoice,
	type WaitingSlot,
} from "@/lib/ad-script/conversation";
import { RuntimeEvents } from "./runtime-events";
import { matchesGapReference, workPublicationId, type GapDecision, type ProductionTrack, type UndoSkip } from "../../../../../../rust/ad-script/production-track";
import { sameGapImpact, skipGapLabel } from "../../../../../../rust/ad-script/gap-impact";
import { readDraftCheckpoint, pauseTurn, pausedAt, continueTurn } from "@/lib/ad-runtime/storage";
import { loadProjectQueue } from "./project-queue";
import { readSemanticVersion, readSemanticRun, type SemanticCard } from "./semantic-ledger";
import { confirmsSemanticEdit } from "../../../../../../rust/ad-script/semantic-edit-request";
import { requestsSubtitleRegeneration } from "../../../../../../rust/ad-script/audio/production";
import { regenerateFromSubtitles } from "./subtitle-regeneration";
import { ProjectMentionOptions, useProjectMentionDraft } from "./project-mention-input";
import "./chat-sidebar.css";

type Role = "user" | "assistant";
interface ClipLink {
	kind?: "image" | "video";
	label: string;
	url: string;
}
type ShotReference = { taskId: string; revision: number; shotId: string };
export type SemanticGap = NonNullable<ProductionTrack["gap"]>;
interface Reply extends ProjectReply {
	projectTurn?: ProjectTurnMemory;
	semanticGap?: SemanticGap;
	manuscriptRef?: string;
	businessState?: IntentDispatchReceipt["state"];
	visualConditionMatched?: boolean;
	semanticTaskId?: string;
	semanticCard?: SemanticCard;
	semanticQueued?: boolean;
	semanticWaiting?: boolean;
	semanticApproval?: boolean;
	semanticDurationChoice?: boolean;
	semanticProposal?: string;
	shotReference?: ShotReference;
	waitingSlot?: WaitingSlot;
	choices?: SlotChoice[];
	pendingBrief?: PendingAdBrief;
	taskId?: string;
	clips?: ClipLink[];
}
interface ChatImage {
	dataUrl: string;
	name: string;
}
interface ChatMessage extends Reply {
	projectAgentReview?: { key: string; runId: string; text: string; turn?: ProjectTurnMemory };
	projectBatch?: { message: string; order: number; parent: string; intent: "fallback" | "script_generate" };
	queryTask?: { parentId: string; task: IntentDispatchTask; receipt?: IntentDispatchReceipt; openProject?: boolean; issued?: boolean; continuationStartedAt?: number };
	versionNumber?: number;
	projectId: string;
	projectName?: string;
	runId: string;
	intent: Intent;
	sourceMessageId?: string;
	continuedBy?: string;
	continuedAt?: number;
	continuationParentId?: string;
	continuationStartedAt?: number;
	resumeRequest?: { continuation?: ContinuationTurn; adoptDraft?: AdoptTaskDraft; answerId?: string };
	productionId?: string;
	rawText?: string;
	attachedFileNames?: string[];
	queryTurn?: { input: QueryRewriteInput; result?: QueryRewriteResult; intent?: IntentPlan };
	requestPath?: ReturnType<typeof requestPath>;
	intentRecognition?: IntentRecognition;
	images?: ChatImage[];
	id: string;
	role: Role;
	state: "running" | "done" | "stopped" | "error";
}
type Pending = {
	project?: PendingProjectChoice;
	runId: string;
	brief?: PendingAdBrief;
	slot?: WaitingSlot;
	choices?: SlotChoice[];
};
interface Binding {
	projectId: string;
	draftId?: string;
	sceneId?: string;
	pending?: Pending;
	suspended?: Pending[];
}
interface Production extends ProductionBinding {
	videoId?: string;
	draftId?: string;
	sourceMessageId: string;
	request: string;
	copy?: string;
	messages: string[];
	pending?: Pending;
	lastTurn: string;
}
export interface Chat {
	questionLedger?: QuestionLedger;
	recoveryFeedback?: RecoveryFeedback;
	productions?: Record<string, Production>;
	currentProductionId?: string;
	discussionProjectId?: string;
	discussions?: Record<string, { sourceMessageId: string; productionId?: string; taskId?: string }>;
	projectIds: string[];
	selectedProjectId: string;
	bindings: Record<string, Binding>;
	id: string;
	projectId: string;
	updated: number;
	title: string;
	messages: ChatMessage[];
}
type VisualCondition = NonNullable<ReturnType<typeof visualDispatchCondition>>;
type DispatchedTurn = { chat: Chat; row: ChatMessage; targetProjectId?: string; signal: AbortSignal; manuscriptRef?: string;
	upstreamDelivery?: import("../../../../../../rust/ad-script/project-turn").DeliveryRef;
	visualCondition?: VisualCondition; outcomeConditions?: { condition: string; found: boolean }[]; preserveOriginal?: boolean };

function intentPlan(result: IntentRecognition): IntentPlan | undefined {
	const { tasks, execution_order, relations, response_constraints } = result;
	if (!tasks || !execution_order || !relations || !response_constraints) return;
	return { status: result.status, clarification_question: result.clarification_question,
		tasks, execution_order, relations, response_constraints } as IntentPlan;
}

function asksForPreview(message: string, constraints?: string[]) {
	return Boolean(constraints?.some((constraint) => /预览|先看|暂不|不应用|不要写入|只看|仅看/u.test(constraint))) ||
		/暂不应用|不要写入|只看(?:方案|预览)|仅预览/u.test(productionRequest(message).instruction);
}

function replyChoiceText(message: ChatMessage) {
	const projects = message.pendingProject?.candidates ?? message.queryTask?.task.projectChoices;
	const choices = message.waitingSlot?.choices ?? message.choices ?? projects?.map(({name}) => ({label:name}));
	if (choices?.length)
		return "\n" + choices.map(({label}, index) => `${index + 1}. ${label}`).join("\n") +
			"\n请在输入框回复选项编号或名称，也可以说明下一步需求。";
	if (message.semanticGap && !/直接在(?:输入框|聊天里)/u.test(message.text)) {
		const skip = message.semanticGap.canSkip || message.semanticGap.impact
			? "如果接受跳段，请说明「" + skipGapLabel(message.semanticGap.impact) + "」。" : "";
		return "\n可以直接在输入框补充画面要求、素材线索，或提供这一段的完整替换文案。" + skip;
	}
	if (message.semanticApproval && !message.text.includes("确认生成")) return "\n可以直接回复「确认生成」。";
	if (message.semanticDurationChoice && !message.text.includes("取消时长限制")) return "\n如果接受放宽时长，可以直接回复「取消时长限制并继续」。";
	return "";
}

function workerReportFor(chat: Chat, row: ChatMessage): WorkerReport | undefined {
	if (row.role !== "assistant" || row.state === "running" || row.continuedBy || !row.sourceMessageId || !row.text.trim()) return;
	const task = row.queryTask?.task;
	const dispatched = row.queryTask?.issued || row.projectBatch || row.continuationParentId;
	if ((!dispatched && !row.semanticTaskId) || row.queryTask?.openProject ||
		!["script_generate", "script_adjust", "copy_generate", "copy_adjust"].includes(task?.intent ?? row.intent)) return;
	const ledgerQuestion = chat.questionLedger?.questions.findLast(question => question.messageId === row.id &&
		!["answered", "invalid"].includes(question.status));
	const question = ledgerQuestion ? { id: ledgerQuestion.id, prompt: ledgerQuestion.prompt } :
		row.projectTurn?.clarification && { id: row.projectTurn.clarification.id, prompt: row.projectTurn.clarification.question };
	const state = row.state === "stopped" ? "interrupted" : row.state === "error" || row.queryTask?.receipt?.state === "failed" ? "failed" :
		question || row.semanticWaiting || row.queryTask?.receipt?.state === "waiting" ? "waiting" :
			row.semanticCard || row.manuscriptRef || row.queryTask?.receipt?.state === "succeeded" ? "completed" : "waiting";
	return { projectId: row.projectId, taskId: row.semanticTaskId ?? row.semanticCard?.taskId ?? row.projectTurn?.taskId ?? row.taskId,
		productionId: row.productionId, sourceId: row.id, operationId: row.sourceMessageId, state,
		detail: row.text, delivery: row.semanticCard, manuscriptRef: row.manuscriptRef, question };
}

function replyReceipt(result: Reply, intent: Intent, createdId?: string, conditions?: DispatchedTurn["outcomeConditions"], projectId?: string): IntentDispatchReceipt {
	if (createdId) return { state: "succeeded", result: { projectId: createdId } };
	if (result.waitingSlot || result.pendingBrief || result.pendingProject || result.semanticQueued || result.semanticWaiting)
		return { state: "waiting" };
	if (result.semanticCard && projectId) return { state: "succeeded", result: { delivery: { projectId, ...result.semanticCard } } };
	if (result.businessState) return { state: result.businessState,
		...(result.businessState === "succeeded" && result.manuscriptRef && { result: { manuscriptRef: result.manuscriptRef } }) };
	if (conditions?.length) {
		const matched = result.visualConditionMatched ?? (result.semanticCard ? true : undefined);
		if (matched === undefined) return { state: "blocked" };
		return { state: matched ? "succeeded" : "skipped",
			outcomes: Object.fromEntries(conditions.map(({ condition, found }) => [condition, matched === found])) };
	}
	return { state: intent === "fallback" ? "succeeded" : "waiting" };
}
export interface ChatTurn {
	sourceTurn?: { id: string; text: string };
	productionId?: string;
	reportStatus?: (status: string) => void;
	batchReadOnly?: boolean;
	responseConstraints?: string[];
	previewOnly?: boolean;
	visualCondition?: VisualCondition;
	requestedVersion?: number;
	projectProductions?: ProductionBinding[];
	intentRecognition: IntentRecognition;
	targetProjectId: string;
	targetProjectName: string;
	runId: string;
	draftId: string;
	message: string;
	turns: { role: Role; text: string }[];
	shotReference?: ShotReference;
	signal: AbortSignal;
	chatId: string;
	linkedTaskId?: string;
	images?: { dataUrl: string }[];
	pendingBrief?: PendingAdBrief;
	selectedSlot?: { field: WaitingSlot["field"]; id: string; semanticChoice?: WaitingSlot["semanticChoice"] };
	semanticCards?: SemanticCard[];
	semanticProposal?: string;
	messageId: string;
	choice?: { pending: PendingProjectChoice; projectId: string };
}
export interface ChatSidebarProps {
	projectId: string;
	busy: boolean;
	status: string;
	onSend: (turn: ChatTurn) => Promise<Reply>;
	onResume: (input: RetryPermission & {
		sourceId: string;
		sourceProjectId: string;
		reportStatus: (detail: string) => void;
		answer?: string;
		restart?: boolean;
		approvalEventId?: string;
		relaxDuration?: boolean;
		gapDecision?: GapDecision;
		continuation?: ContinuationTurn;
		undoSkip?: UndoSkip;
		adoptDraft?: AdoptTaskDraft;
		chatId: string;
		signal: AbortSignal;
	}) => Promise<Reply | undefined>;
	onOpenSemantic: (card: SemanticCard) => void;
	collapsed: boolean;
	onFold: (value: boolean) => void;
}

// A read/modify/write in one IndexedDB transaction preserves replies when
// another tab adds a turn to the same project conversation.
async function changeChat({
	chat,
	edit,
}: {
	chat: Chat;
	edit: (c: Chat) => Chat;
}): Promise<Chat> {
	const db = await chatDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("chats", "readwrite"),
			store = tx.objectStore("chats");
		const request = store.get(chat.id);
		let updated: Chat;
		request.onsuccess = () => {
			const previous: Chat = request.result
				? request.result.bindings
					? request.result
					: upgradeChat(request.result)
				: chat;
			if (previous.projectId !== chat.projectId) {
				tx.abort();
				return;
			}
			try {
				updated = syncChatQuestions({ ...edit(previous), updated: Date.now() });
			} catch (error) {
				reject(error);
				tx.abort();
				return;
			}
			store.put(updated);
		};
		tx.oncomplete = () => resolve(updated);
		tx.onabort = () =>
			reject(tx.error ?? new Error("对话保存失败，请检查浏览器可用空间。"));
	});
}
function emptyChat(projectId: string): Chat {
	return {
		id: crypto.randomUUID(),
		projectIds: [projectId],
		selectedProjectId: projectId,
		bindings: { [projectId]: { projectId } },
		projectId,
		updated: Date.now(),
		title: "新对话",
		messages: [],
	};
}
async function reconcileWaitingCards(chat: Chat, activeSources: Set<string>) {
	const corrections = new Map<string, { prior: ChatMessage; next: Partial<ChatMessage> }>();
	for (const message of chat.messages) {
		if (message.role !== "assistant" || message.state !== "running" || message.continuedBy ||
			!(message.semanticWaiting || message.semanticQueued || message.queryTask?.issued) || message.semanticCard ||
			!chat.projectIds.includes(message.projectId) || !message.sourceMessageId || activeSources.has(message.sourceMessageId)) continue;
		if (message.continuationParentId && !message.semanticQueued) continue;
		const run = await readSemanticRun({ projectId: message.projectId, operationId: message.sourceMessageId }).catch(() => undefined);
		const waiting = run?.workbenchWait;
		if (!run?.track || run.projectId !== message.projectId || run.chatId !== chat.id ||
			(message.semanticTaskId && message.semanticTaskId !== run.taskId) ||
			(message.productionId && run.productionId && run.productionId !== message.productionId)) continue;
		if (run.track.verifiedVersion && message.queryTask) {
			const saved = await readSemanticVersion({ projectId: run.projectId, taskId: run.taskId, number: run.track.verifiedVersion });
			if (saved?.operationId !== workPublicationId(run) || saved.arrangement.taskId !== run.taskId || saved.arrangement.projectId !== run.projectId) continue;
			const semanticCard = { sceneId: saved.sceneId, number: saved.number, operationId: saved.operationId, taskId: run.taskId };
			corrections.set(message.id, { prior: message, next: { text: "已读回保存的成片 V" + saved.number + "。", state: "done",
				semanticCard, semanticQueued: false, semanticWaiting: false, semanticGap: undefined, waitingSlot: undefined,
				queryTask: { ...message.queryTask, receipt: { state: "succeeded", result: { delivery: { ...semanticCard, projectId: run.projectId } } } } } });
			continue;
		}
		if (!waiting || run.track.verifiedVersion) continue;
		const next = { text: waiting.detail, state: "done" as const, semanticGap: run.track.gap, semanticWaiting: true, semanticTaskId:run.taskId, productionId:run.productionId ?? message.productionId,
			semanticApproval: waiting.reason === "authorization", semanticDurationChoice: waiting.reason === "duration" };
		if (message.semanticTaskId !== next.semanticTaskId || message.productionId !== next.productionId || message.text !== next.text || JSON.stringify(message.semanticGap) !== JSON.stringify(next.semanticGap) ||
			Boolean(message.semanticApproval) !== next.semanticApproval || Boolean(message.semanticDurationChoice) !== next.semanticDurationChoice)
			corrections.set(message.id, { prior: message, next });
	}
	if (!corrections.size) return chat;
	return changeChat({ chat, edit: (latest) => ({ ...latest, messages: latest.messages.map((message) => {
		const correction = corrections.get(message.id);
		if (!correction || message.state !== "running" || message.continuedBy || message.semanticCard ||
			message.text !== correction.prior.text || JSON.stringify(message.semanticGap) !== JSON.stringify(correction.prior.semanticGap)) return message;
		return { ...message, ...correction.next };
	}) }) });
}

function getPreference(key: string) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function setPreference({ key, value }: { key: string; value: string }) {
	try {
		localStorage.setItem(key, value);
	} catch {
		/* Conversations live in IndexedDB. */
	}
}

export function ChatSidebar(props: ChatSidebarProps) {
	return <ProjectChat key={props.projectId} {...props} />;
}

function isProjectProduction(task: IntentDispatchTask) {
	return Boolean(task.handoffKey && task.intent === "script_generate" && !task.continuation);
}

function QueueRecovery({
	sourceId,
	projectId,
	chatId,
	disabled,
	onRecover,
	automatic,
	batchRegistered,
}: {
	sourceId: string;
	projectId: string;
	chatId: string;
	disabled: boolean;
	onRecover: (explicit: boolean) => void;
	automatic: boolean;
	batchRegistered?: boolean;
}) {
	const attempted = useRef(false);
	const callback = useRef(onRecover);
	useEffect(() => {
		callback.current = onRecover;
	}, [onRecover]);
	useEffect(() => {
		let active = true;
		void Promise.all([loadProjectQueue(sourceId), readDraftCheckpoint(sourceId), pausedAt(sourceId), editorTurnOperation({ projectId, messageId: sourceId }), readSemanticRun({ projectId, operationId: sourceId })])
			.then(([queue, checkpoint, paused, native, semantic]) => {
				if (!active || (!batchRegistered && !native && queue?.conversationId !== chatId && checkpoint?.conversationId !== chatId && semantic?.chatId !== chatId)) return;
				if (automatic && (!batchRegistered || semantic?.chatId === chatId) && !paused && !disabled && !attempted.current) {
					attempted.current = true;
					callback.current(false);
				}
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [sourceId, chatId, projectId, disabled, automatic, batchRegistered]);
	return null;
}

function ProjectChat({
	projectId,
	busy,
	onSend,
	onResume,
	onOpenSemantic,
	collapsed,
	onFold,
}: ChatSidebarProps) {
	const editor = useEditor();
	const router = useRouter();
	const aiSettings = useAiSettings((state) => state.settings);
	const [switchingService, setSwitchingService] = useState(false);
	const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
	const refreshProjects = useCallback(
		() =>
			storageService.loadAllProjectsMetadata().then((metadata) => {
				const list = metadata.map(({ id, name }) => ({ id, name }));
				setProjects(list);
				return list;
			}),
		[],
	);
	useEffect(() => {
		void refreshProjects().catch(() => {});
	}, [refreshProjects, projectId]);
	const focusChat = useOverlayOpenChange({});
	const sidebarRef = useRef<HTMLElement>(null);
	const { height } = useContainerSize({ containerRef: sidebarRef });
	// Keep space for a line of text and the send controls when the timeline grows.
	const minComposer =
		height > 42 ? Math.min(65, Math.max(14, (94 / (height - 42)) * 100)) : 20;
	const [chats, setChats] = useState<Chat[]>([]);
	const [activeId, setActiveId] = useState("");
	const [loaded, setLoaded] = useState(false);
	const [blank, setBlank] = useState<Chat | null>(null);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [references, setReferences] = useState(false);
	const [search, setSearch] = useState("");
	const [error, setError] = useState("");
	const [activeRuns, setActiveRuns] = useState<Record<string, { chatId: string; detail: string }>>({});
	const pausedChats = useRef(new Set<string>());
	const live = Object.keys(activeRuns).at(-1) ?? "";
	useEffect(() => {
		if (!live) return;
		useProjectTabs.setState({ chatRunning: true });
		return () => {
			useProjectTabs.setState({ chatRunning: false });
		};
	}, [live]);
	const [media, setMedia] = useState<ClipLink | null>(null);
	const automaticRecoveries = useRef(new Set<string>());
	const checkedDecisions = useRef(new Set<string>());
	const checkedDispatches = useRef(new Set<string>());
	const controllers = useRef(new Map<string, {
		controller: AbortController; sourceId: string; chatId: string; productionId?: string;
	}>());
	function reportStatus(id: string, detail: string) {
		const run = controllers.current.get(id);
		if (alive.current && run && !run.controller.signal.aborted)
			setActiveRuns((runs) => ({ ...runs, [id]: { detail, chatId: run.chatId } }));
	}
	function finishRun(id: string) {
		controllers.current.delete(id);
		if (alive.current) setActiveRuns((runs) => {
			const next = { ...runs };
			delete next[id];
			return next;
		});
	}
	function pauseChat({ chatId, broadcast = true }: { chatId: string; broadcast?: boolean }) {
		// Cancel immediately, even if the browser is slow to persist its pause flags.
		pausedChats.current.add(chatId);
		setActiveRuns(runs => Object.fromEntries(Object.entries(runs).filter(([, run]) => run.chatId !== chatId)));
		const sources = new Set<string>();
		for (const run of controllers.current.values()) {
			if (run.chatId !== chatId || run.controller.signal.aborted) continue;
			sources.add(run.sourceId);
			run.controller.abort();
		}
		if (broadcast) channel.current?.postMessage({ pauseChatId: chatId });
		void Promise.all([stopChatWorkers(chatId), ...Array.from(sources, pauseTurn)])
			.catch(error => { if (alive.current) setError("暂停记录未能完整保存。" + String(error)); });
	}
	const channel = useRef<BroadcastChannel | null>(null);
	const alive = useRef(true);
	const call = useRef(0);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const { text, setText, projectReferences, onTextChange, insertProjectReference } = useProjectMentionDraft(textarea);
	const scroller = useRef<HTMLDivElement>(null);
	const pref = "opencut-ad-chat:" + projectId;
	const refresh = useCallback(async () => {
		const n = ++call.current;
		const activeSources = new Set([...controllers.current.values()].map(run => run.sourceId));
		const next = await Promise.all((await projectChats(projectId)).map(chat => reconcileWaitingCards(chat, activeSources)));
		if (alive.current && n === call.current) setChats(next);
		return next;
	}, [projectId]);
	useEffect(() => {
		alive.current = true;
		let canceled = false;
		const notify =
			typeof BroadcastChannel !== "undefined"
				? new BroadcastChannel("opencut-ad-conversation-updates")
				: null;
		channel.current = notify;
		if (notify)
			notify.onmessage = ({ data }) => {
				if (typeof data?.pauseChatId === "string") return pauseChat({ chatId: data.pauseChatId, broadcast: false });
				if (!Array.isArray(data) || !data.includes(projectId)) return;
				void refresh().catch((e) => setError(String(e)));
			};
		void refresh()
			.then((next) => {
				if (canceled) return;
				const requested = new URLSearchParams(location.search).get("conversation");
				const last = getPreference(pref + ":active"),
					chat =
						next.find(c => c.id === requested) ?? next.find(c => c.id === last) ?? next[0] ?? emptyChat(projectId);
				if (requested) {
					setPreference({ key: pref + ":active", value: chat.id });
					const url = new URL(location.href);
					url.searchParams.delete("conversation");
					history.replaceState(history.state, "", url);
				}
				setBlank(chat);
				setActiveId(chat.id);
				setLoaded(true);
			})
			.catch((e) => {
				if (!canceled)
					setError(e instanceof Error ? e.message : "无法打开项目对话记录。");
			});
		return () => {
			canceled = true;
			alive.current = false;
			for (const { controller } of controllers.current.values()) controller.abort();
			channel.current = null;
			notify?.close();
		};
	}, [pref, projectId, refresh]);
	const current = chats.find((c) => c.id === activeId) ?? blank;
	useEffect(() => {
		useProjectTabs.setState({ conversationId: current?.id });
		return () => { useProjectTabs.setState({ conversationId: undefined }); };
	}, [current?.id]);
	useEffect(() => {
		if (!loaded || !current?.questionLedger) return;
		for (const d of current.questionLedger.decisions) {
			if (!["accepted","issued","unknown"].includes(d.status) || checkedDecisions.current.has(d.operationId)) continue;
			checkedDecisions.current.add(d.operationId);
			void dispatchQuestionDecision(current, d.operationId).catch(e => { if (alive.current) setError(String(e)); });
		}
	}, [loaded, current]);

	useEffect(() => {
		if (!loaded || !current || pausedChats.current.has(current.id) || (current.projectId && !projects.length)) return;
		const parents = new Set(current.messages.flatMap(({ queryTask:q }) => q && (!q.receipt || (q.receipt.state === "waiting" && !q.issued && !q.openProject && !q.task.projectChoices) ||
			(q.receipt.state === "running" && (q.task.intent === "project_create" || q.task.deferredRead))) ? [q.parentId] : []));
		for (const parentId of parents) {
			const fingerprint = JSON.stringify([parentId, current.messages.flatMap(m => m.queryTask?.parentId === parentId
				? [[m.queryTask.task.query_task_id, m.queryTask.receipt?.state, m.queryTask.receipt?.result]] : [])]);
			if (checkedDispatches.current.has(fingerprint) || [...controllers.current.values()].some(r => r.sourceId === parentId)) continue;
			checkedDispatches.current.add(fingerprint);
			const controller = new AbortController();
			controllers.current.set(parentId, {controller, sourceId:parentId, chatId:current.id});
			// Another tab can still be registering dependent steps in the originating conversation.
			void navigator.locks.request("ad-project-agent-turn:" + parentId, {mode:"shared", signal:controller.signal},
				async () => {
					if (await pausedAt(parentId)) return;
					reportStatus(parentId, "正在核对项目任务…");
					await dispatchQueryTasks(current, parentId, controller.signal, true);
				}).catch(e => { if (alive.current && !controller.signal.aborted) setError(String(e)); }).finally(() => finishRun(parentId));
		}
	}, [loaded, current, projects]);

	useEffect(() => {
		if (!loaded || !aiSettings) return;
		for (const chat of chats) for (const row of chat.messages) {
			const report = workerReportFor(chat, row);
			if (!report || pausedChats.current.has(chat.id) || row.state === "stopped" ||
				row.projectAgentReview?.key === workerReportKey(report) || controllers.current.has("review/" + row.id)) continue;
			void reviewWorkerReport(chat, row, report).catch(e => {
				if (alive.current && e?.name !== "AbortError") setError(String(e));
			});
		}
	}, [loaded, aiSettings, chats, projects]);

	const latestTurnId = current?.messages.findLast((item) => item.role === "user")?.id;
	const selectedId = projectForProductionView(current, projectId);
	async function openTaskProject({ chatId, targetId, automatic = false, card }: {
		chatId: string; targetId: string; automatic?: boolean; card?: SemanticCard;
	}) {
		try {
			await navigateProjectView({
				preserveRunner: !automatic && controllers.current.size > 0,
				push: router.push,
				destination: async (separateView) => {
					if (!separateView) await editor.project.prepareExit();
					useProjectTabs.getState().open(targetId);
					setPreference({ key: "opencut-ad-chat:" + targetId + ":active", value: chatId });
					const params = new URLSearchParams({ conversation: chatId });
					if (card) {
						params.set("videoTask", card.taskId);
						params.set("videoVersion", String(card.number));
					}
					return "/editor/" + encodeURIComponent(targetId) + "?" + params;
				},
			});
		} catch (cause) {
			if (alive.current) setError(cause instanceof Error ? cause.message : "无法打开任务所属项目。");
		}
	}
	useEffect(() => {
		if (!current) return;
		const chat = current;
		const binding = chat.bindings[selectedId];
		if (!binding?.draftId || binding.sceneId) return;
		void loadTasks(selectedId)
			.then(async (list) => {
				const task = list.find((entry) => entry.id === binding.draftId);
				if (!task?.sceneId) return;
				await changeChat({
					chat,
					edit: (saved) => {
						const previous = saved.bindings[selectedId];
						if (previous?.draftId !== task.id) return saved;
						return {
							...saved,
							bindings: {
								...saved.bindings,
								[selectedId]: { ...previous, sceneId: task.sceneId },
							},
						};
					},
				});
			})
			.catch(() => {});
	}, [current, selectedId]);
	const working = !!live || busy;
	const runningHere = Object.values(activeRuns).some(run => run.chatId === current?.id);
	const awaitingReply = Boolean(current && (currentChatQuestion(current) || pendingEditWorkerQuestions(current).length ||
		current.messages.some(row => row.role === "assistant" && !row.continuedBy && row.state === "done" &&
			(row.semanticWaiting || row.waitingSlot || row.pendingProject || row.pendingBrief))));
	const composerMode = chatComposerMode({ runningHere, awaitingReply });
	const activeContinuationTurns = new Set(current?.messages.flatMap(m =>
		m.continuationParentId && m.state === "running" && m.id in activeRuns ? [m.continuationParentId] : []));
	useEffect(() => {
		const box = scroller.current;
		if (box) box.scrollTop = box.scrollHeight;
	}, [current?.messages.length, live, collapsed, activeId]);
	const save = async ({
		chat,
		edit,
	}: {
		chat: Chat;
		edit: (c: Chat) => Chat;
	}) => {
		const updated = await changeChat({ chat, edit });
		channel.current?.postMessage(updated.projectIds);
		if (alive.current) await refresh();
		return updated;
	};
	function activate(chat: Chat) {
		setActiveId(chat.id);
		setBlank(chat);
		setPreference({ key: pref + ":active", value: chat.id });
		setHistoryOpen(false);
		setReferences(false);
		setMedia(null);
		setError("");
		setText("");
	}
	function fold(value: boolean) {
		focusChat(false);
		onFold(value);
	}
	async function chooseAiService(provider: AiProvider) {
		if (provider === aiSettings?.provider) return;
		if (provider === "deepseek" && !aiSettings?.deepseekSource) return openAiSettings(true);
		setSwitchingService(true);
		setError("");
		try {
			await saveAiSettings({ provider });
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "切换 AI 服务失败。");
		} finally {
			setSwitchingService(false);
		}
	}
	const canSend =
		composerMode === "send" &&
		!switchingService &&
		loaded &&
		Boolean(aiSettings) &&
		Boolean(text.trim());
	const mcp = useMcpBridge({ editor, projectId, chatId: current?.id, ready: loaded && !!current, busy: working,
		hasDraft: Boolean(text),
		execute: async call => {
			if (!current) throw new Error("当前对话还未就绪。");
			const chatId = current.id;
			if (call.name === "worker_control" && call.args.action === "pause_all") {
				pauseChat({ chatId });
				return { projectId, chatId, state: "pause_requested" };
			}
			if (call.name === "agent_request") {
				const requestId = String(call.args.requestId ?? call.id);
				const messageId = "mcp-" + requestId;
				const request = String(call.args.request);
				return navigator.locks.request("opencut-mcp-turn:" + chatId, { signal: call.signal }, async () => {
					const stored = (await projectChats(projectId)).find(c => c.id === chatId);
					const previous = stored?.messages.find(m => m.role === "user" && m.id === messageId);
					if (previous && previous.text !== request) throw new Error("该 requestId 已用于另一条消息。");
					if (previous) return { projectId, chatId, requestId, state: "accepted", reused: true };
					if (!alive.current || useProjectTabs.getState().conversationId !== chatId || selectedId !== projectId)
						throw new Error("当前对话或制作任务已切换，请核对项目和会话。");
					const inFlight = [...controllers.current.values()].some(run => run.chatId === chatId && !run.controller.signal.aborted);
					if (!aiSettings || switchingService || composerMode !== "send" || (inFlight && !awaitingReply))
						throw new Error("当前对话暂不能发送，请核对 AI 服务或等待原任务到达待答状态。");
					const scene = editor.scenes.getActiveSceneOrNull();
					if (call.args.expectedRevision && (!scene || timelineRevision(scene.tracks) !== call.args.expectedRevision))
						throw new Error("时间线已变化，请重新读取。");
					call.signal.throwIfAborted();
					const accepted = Promise.withResolvers<void>();
					void send({ remote: { text: request, messageId, accepted: accepted.resolve } })
						.then(() => accepted.reject(new Error("未确认消息已保存，请先查询原请求。")), accepted.reject);
					await accepted.promise;
					return { projectId, chatId, requestId, state: "accepted" };
				});
			}
			const { workbenchTool } = await import("./mcp-workbench");
			return workbenchTool({ editor, chat: current, call });
		},
	});
	function sendBatchTurn({
		chat, item, signal, progressId = item.id,
	}: { chat: Chat; item: ChatMessage; signal: AbortSignal; progressId?: string }) {
		const pending = item.projectBatch;
		const sourceId = item.sourceMessageId;
		if (!pending || !sourceId) throw new Error("找不到已登记的项目子任务。");
		const message = pending.message;
		return onSend({
			targetProjectId: item.projectId, targetProjectName: item.projectName ?? item.projectId,
			intentRecognition: recognizedIntent(pending.intent, message),
			messageId: sourceId, runId: item.runId, chatId: chat.id, message,
			draftId: item.productionId ?? chat.bindings[item.projectId]?.draftId ?? chat.id,
			productionId: item.productionId, batchReadOnly: pending.intent === "fallback",
			turns: [], signal,
			reportStatus: (detail) => reportStatus(progressId, detail),
			semanticCards: chat.messages.flatMap((entry) =>
				entry.projectId === item.projectId && entry.semanticCard ? [entry.semanticCard] : []),
		});
	}
	async function saveBatchTurn({ chat, item, result, detail, stopped }: {
		chat: Chat; item: ChatMessage; result?: Reply; detail?: string; stopped?: boolean;
	}) {
		await save({
			chat,
			edit: (saved) => {
				const { productionId } = item;
				const production = productionId ? saved.productions?.[productionId] : undefined;
				return {
					...saved,
					...(production && result && {
						productions: { ...saved.productions, [production.id]: {
							...production,
							taskId: result.semanticTaskId ?? production.taskId,
							pending: result.waitingSlot || result.pendingBrief ? {
								runId: item.runId, slot: result.waitingSlot, brief: result.pendingBrief, choices: result.choices,
							} : undefined,
						} },
					}),
					messages: saved.messages.map((entry) => entry.id === item.id ? {
						...entry, semanticGap: undefined, semanticWaiting: false, semanticApproval: false, semanticDurationChoice: false,
						...result,
						text: result?.text ?? detail ?? entry.text,
						state: stopped ? "stopped" : detail ? "error" : result?.semanticQueued ? "running" : "done",
					} : entry),
				};
			},
		});
	}

	async function reviewWorkerReport(chat: Chat, row: ChatMessage, report: WorkerReport) {
		const runId = "review/" + row.id;
		const abort = new AbortController();
		controllers.current.set(runId, { controller: abort, sourceId: row.sourceMessageId!, chatId: chat.id });
		reportStatus(runId, "正在核对剪辑回执…");
		const key = workerReportKey(report);
		try {
			await navigator.locks.request("ad-worker-review:" + row.id, { signal: abort.signal }, async () => {
				if (await pausedAt(row.sourceMessageId!)) return;
				const live = (await projectChats(chat.projectId)).find(item => item.id === chat.id);
				const current = live?.messages.find(item => item.id === row.id);
				const latest = live && current && workerReportFor(live, current);
				if (!live || !latest || workerReportKey(latest) !== key || current?.projectAgentReview?.key === key) return;
				const source = live.messages.find(item => item.role === "user" &&
					item.id === (row.queryTask?.parentId ?? row.projectBatch?.parent ?? row.continuationParentId ?? row.sourceMessageId));
				const executions = await workerExecutions({ chatId: chat.id });
				const execution = executions.find(item => (item.projectId ?? "") === report.projectId && item.operationId === report.operationId &&
					item.kind !== "coordination");
				const version = report.delivery && { projectId: report.projectId, ...report.delivery };
				const conflict = report.state === "waiting" && execution?.kind === "production" && report.projectId
					? (await readSemanticRun({ projectId: report.projectId, operationId: report.operationId }))?.memoryConflict : undefined;
				if (conflict && !conflict.answer) report = { ...report, question: { id: conflict.questionId, prompt: conflict.prompt } };
				const checkpoint = report.state === "waiting" && current?.semanticGap && source && execution?.kind === "production" &&
					!(await readSemanticRun({ projectId: report.projectId, operationId: report.operationId }))?.rolling
					? (await conversationCheckpoints(live, projects)).find(c => c.projectId === report.projectId && c.taskId === report.taskId &&
						c.operationId === report.operationId && c.stage === "footage" && c.targetId) : undefined;
				let review = "";
				let turn: ProjectTurnMemory | undefined;
				try {
					const result = await runProjectChat({
						editor, chat: live, message: source?.text ?? row.queryTask?.task.user_request ?? "请核对本项剪辑回执。",
						runId: crypto.randomUUID(), sourceUserMessageId: source?.id, projectId: report.projectId, taskId: report.taskId, productionId: report.productionId,
						projects: projects.filter(item => item.id === report.projectId),
						checkpoints: checkpoint ? [checkpoint] : [], access: "preview", signal: abort.signal, references: [], cards: version ? [version] : [],
						workerReport: { ...report, executionId: execution?.id },
						returnWorkerFact: checkpoint && current ? async fact => {
							const run = await readSemanticRun(checkpoint);
							const factId = JSON.stringify(["verified-worker-fact", report.operationId, checkpoint.segmentId, checkpoint.targetId,
								fact.assetId, fact.publishRevision]);
							if (!run || run.conversationTurns?.some(turn => turn.messageId === factId) || run.track?.gap?.targetId !== checkpoint.targetId ||
								run.track?.gap?.criteriaRevision !== checkpoint.criteriaRevision)
								return { status: "expired", value: "原画面缺口已变化，或原任务已收到该素材证据。" };
							const reply = await recover({ chat: live, message: current, explicit: true, turnId: source?.id,
								continuation: { messageId: factId, source: "verified-worker-fact", rawText: fact.sourceName,
									intent: "script_generate", checkpoint, action: "add_search_clue", terms: [fact.sourceName] } });
							return { status: reply?.semanticCard ? "completed" : "waiting", value: { projectId: report.projectId,
								taskId: report.taskId, delivery: reply?.semanticCard, detail: reply?.text ?? "原任务尚未返回续作回执。" } };
						} : undefined,
						status: () => {}, persist: async memory => { turn = memory; },
						handoff: async () => ({ status: "waiting", value: "回执审核不派发新任务。" }),
					});
					if (result.complete) review = result.text;
				} catch {
					abort.signal.throwIfAborted();
				}
				const reviewed = await save({ chat: live, edit: saved => ({
					...saved, messages: saved.messages.map(item => {
						if (item.id !== row.id) return item;
						const outcome = workerReportFor(saved, item);
						if (!outcome || workerReportKey(outcome) !== key) return item;
						return { ...item, projectAgentReview: { key, runId, text: workerReportText(report, review), turn } };
					}),
				}) });
				const accepted = reviewed.messages.find(item => item.id === row.id)?.projectAgentReview;
				if (accepted?.key === key)
					await recordRunProgress({ scope: { chatId: chat.id, projectId: report.projectId || undefined, taskId: execution?.taskId ?? report.taskId,
						productionId: execution?.productionId ?? report.productionId, runId: report.operationId, executionId: execution?.id,
						sourceMessageId: source?.id, goal: source?.text.slice(0, 400) }, entry: {
						id: runId, agent: "main", phase: "outcome", label: "反馈剪辑 Agent 回执",
						state: report.state === "interrupted" ? "unknown" : report.state, detail: accepted.text.slice(0, 1200),
						businessState: report.state === "completed" ? "succeeded" : report.state === "waiting" && report.question ? "waiting-user" : report.state,
						resultRef: report.delivery?.operationId ?? report.manuscriptRef, questionRef: report.question?.id, resultMessageId: row.id,
					} }).catch(() => undefined);
			});
		} finally {
			finishRun(runId);
		}
	}

	async function resumeProductionHandoff({ target, turnId, queuedText }: {
		target: { projectId: string; chatId: string; operationId: string; taskId: string; productionId?: string };
		turnId: string; queuedText: string;
	}): Promise<import("@/lib/ad-runtime/pi-workbench-contract").PiWorkbenchReply> {
		const original = (await projectChats(target.projectId)).find(c => c.id === target.chatId);
		const row = original?.messages.findLast(m => m.role === "assistant" && m.projectId === target.projectId &&
			m.sourceMessageId === target.operationId && !m.continuedBy);
		const actual = original && row ? await recover({ chat: original, message: row, explicit: true, turnId }) : undefined;
		return { status: actual?.semanticCard ? "completed" : "waiting", value: {
			projectId: target.projectId, taskId: target.taskId, productionId: target.productionId,
			state: actual?.semanticCard ? "saved" : actual ? "waiting" : "queued", delivery: actual?.semanticCard,
			detail: actual?.text ?? queuedText,
		} };
	}

	async function requestRecoveryFeedback(chat: Chat, key: string, candidates: RecoveryCandidate[]) {
		const id = "recovery-summary/" + chat.id;
		if (!aiSettings || pausedChats.current.has(chat.id) || controllers.current.has(id)) return;
		const controller = new AbortController();
		controllers.current.set(id, { controller, sourceId: id, chatId: chat.id });
		reportStatus(id, "正在核对待恢复任务…");
		try {
			await navigator.locks.request(id, { signal: controller.signal }, async () => {
				const saved = (await projectChats(chat.projectId)).find(item => item.id === chat.id);
				if (!saved || saved.recoveryFeedback?.key === key) return;
				const explicit = [...new Set(candidates.flatMap(candidate => candidate.projectId ? [candidate.projectId] : []))];
				let text = "";
				try {
					const result = await runProjectChat({
						editor, chat: saved, projectId: "", projects, runId: crypto.randomUUID(),
						binding: { projectId: "", explicit, ambiguous: [] }, taskId: undefined,
						message: "请向用户说明本聊天待恢复的任务，并询问想继续哪项。",
						checkpoints: [], access: "preview", signal: controller.signal, references: [], cards: [],
						recoveryCandidates: candidates.slice(0, 16), status: () => {}, persist: async () => {},
						handoff: async () => ({ status: "waiting", value: "等待用户选择原任务。" }),
					});
					if (result.complete) text = result.text;
				} catch {
					controller.signal.throwIfAborted();
				}
				await save({ chat: saved, edit: current => ({ ...current, recoveryFeedback: { key, text } }) });
			});
		} finally {
			finishRun(id);
		}
	}

	async function dispatchQueryTasks(chat: Chat, parentId: string, signal: AbortSignal, reconnect = false, onlyStep?: string) {
		await navigator.locks.request("ad-query-dispatch:" + parentId, {signal}, async lock => {
			if (!lock || signal.aborted) return;
			let saved = (await projectChats(chat.projectId)).find(({ id }) => id === chat.id) ?? chat;
			const parent = saved.messages.find(({ id }) => id === parentId);
			const recognized = parent?.intentRecognition;
			const plan = recognized && intentPlan(recognized);
			if (plan?.status !== "recognized") return;
			const visual = parent && visualDispatchCondition(parent.text);
			let createdProject: string | undefined;
			const update = async (row: ChatMessage, receipt: IntentDispatchReceipt, text: string, openProject?: string,
				messageState: ChatMessage["state"] = "done") => {
				saved = await save({ chat: saved, edit: (state) => ({
					...state, messages: state.messages.map((entry) => entry.id === row.id && entry.queryTask
						? { ...entry, text, state: messageState, ...(openProject && { projectId: openProject }),
							queryTask: { ...entry.queryTask, receipt, openProject: Boolean(openProject) } } : entry),
				}) });
			};
			const childrenInOrder = plan.execution_order.flatMap(id => {
				const child = saved.messages.find(m => m.queryTask?.parentId === parentId && m.queryTask.task.query_task_id === id);
				return child?.queryTask ? [child.queryTask.task] : [];
			});
			await dispatchIndependentTasks(childrenInOrder, plan.relations, async taskId => {
				if (onlyStep && onlyStep !== taskId) return;
				let snapshot = (await projectChats(chat.projectId)).find(c => c.id === chat.id) ?? chat;
				if (signal.aborted) return;
				const row = snapshot.messages.find(({ queryTask }) =>
					queryTask?.parentId === parentId && queryTask.task.query_task_id === taskId);
				if (!row?.queryTask) return;
				const { task, receipt } = row.queryTask;
				if (task.editCondition?.outcome === "not_met") return;
				const resumeDispatch = reconnect && receipt?.state === "running";
				const replaySourceId = resumeDispatch && isProjectProduction(task) ? row.sourceMessageId : undefined;
				if (replaySourceId) {
					// Once the workbench owns a checkpoint, its normal resume path handles the operation.
					const checkpoints = await Promise.all([
						readSemanticRun({projectId: row.projectId, operationId: replaySourceId}),
						readDraftCheckpoint(replaySourceId), loadProjectQueue(replaySourceId),
						editorTurnOperation({projectId: row.projectId, messageId: replaySourceId}), pausedAt(replaySourceId),
					]);
					if (checkpoints.some(Boolean)) return;
				}
				const reconcileRunning = resumeDispatch && (task.intent === "project_create" || task.deferredRead || replaySourceId);
				if (receipt && !reconcileRunning && (receipt.state !== "waiting" || row.queryTask.issued || row.queryTask.openProject)) return;
				const receipts = Object.fromEntries(snapshot.messages.filter(({ queryTask }) => queryTask?.parentId === parentId)
					.map(({ queryTask }) => [queryTask!.task.query_task_id, queryTask!.receipt]));
				const guards = plan.relations.filter((relation): relation is Extract<IntentRelation, { type: "conditional" }> =>
					relation.type === "conditional" && relation.to === taskId && !relation.from);
				const canVerifyVisual = visual && task.intent === "script_adjust" && /换/u.test(task.user_request) && guards.length === 1;
				const gate = intentDispatchGate({ taskId, relations: canVerifyVisual
					? plan.relations.filter((relation) => !guards.some((guard) => guard === relation)) : plan.relations, receipts });
				if (gate.state !== "ready") {
					await update(row, { state: gate.state }, gate.reason + (gate.condition ? " " + gate.condition : ""));
					return;
				}
				let checkpoint: ReturnType<typeof bindTaskContinuation>;
				try {
					if (task.continuation) checkpoint = bindTaskContinuation(task, await conversationCheckpoints(snapshot, projects),
						task.project && !task.implicitProject ? [task.project.id] : []);
				} catch (cause) {
					await update(row, { state: "failed" }, cause instanceof Error ? cause.message : "未能核对这项制作任务。");
					return;
				}
				const target = task.conversationOnly ? "" : checkpoint?.projectId ?? gate.projectId ?? task.project?.id ?? snapshot.selectedProjectId;
				if (task.unavailableProjectId || (gate.projectId && task.project && gate.projectId !== task.project.id)) {
					await update(row, { state: "blocked" }, "任务绑定的项目已不可用或与前置回执不一致。");
					return;
				}
				if (task.projectChoices) {
					await update(row, { state: "waiting" }, "请为该任务指定项目。");
					return;
				}
				if (task.deferredRead) {
					if (!gate.delivery) { await update(row, { state: "waiting" }, "等待实际交付的版本。"); return; }
					const deliveries = [task.deferredRead.original, gate.delivery].filter((d): d is NonNullable<typeof d> => !!d);
					const persist = async (projectTurn: ProjectTurnMemory) => { await save({chat:snapshot,edit:c => ({ ...c,
						messages:c.messages.map(m => m.id === row.id && m.queryTask ? { ...m, projectTurn,
							queryTask: { ...m.queryTask, issued:true, receipt:{state:"running"} } } : m) })}); };
					try {
						const references = await Promise.all(deliveries.map(async d => projectVersionRef(await verifiedDelivery(d))));
						const result = await runProjectChat({ editor, chat:snapshot, message:task.user_request, runId:row.sourceMessageId!,
							projectId:gate.delivery.projectId, taskId:gate.delivery.taskId, projects: projects.filter(p => deliveries.some(d => d.projectId === p.id)),
							checkpoints:[], access:"preview", signal, cards:deliveries, references, deliveries,
							status:detail => reportStatus(parentId,detail), persist, handoff:async () => ({status:"waiting",value:"这项等待步骤仅获准查读。"}) });
						await update(row, {state:result.complete ? "succeeded" : "waiting"}, result.text);
					} catch (error) { await update(row, {state:error instanceof UnavailableDeliveryProject ? "blocked" : "failed"},
						error instanceof Error ? error.message : "交付后查询失败。"); }
					return;
				}
				if (task.handoffAction === "edit_video") {
					const condition = task.editCondition?.outcome === "met" && task.editCondition.target.projectId === target &&
						task.editCondition.target.taskId === task.editTaskId ? task.editCondition : undefined;
					const rowController = new AbortController();
					controllers.current.set(row.id, { controller: rowController, sourceId: row.sourceMessageId!, chatId: snapshot.id });
					reportStatus(row.id, "正在核对调整范围…");
					const editSignal = AbortSignal.any([signal, rowController.signal]);
					const taskId = task.editTaskId;
					const previous = snapshot.messages.findLast(item => item.id !== row.id && item.projectId === target &&
						item.projectTurn?.taskId === taskId && (task.editQuestionId
							? item.projectTurn?.clarification?.id === task.editQuestionId : Boolean(item.semanticProposal)));
					const persist = async (projectTurn: ProjectTurnMemory) => { await save({ chat: snapshot, edit: c => ({
						...c, messages: c.messages.map(m => m.id === row.id && m.queryTask ? { ...m, projectTurn, state: "running",
							queryTask: { ...m.queryTask, issued: true, receipt: { state: "running" } } } : m),
					}) }); };
					try {
						if ((task.editAccess ?? "apply") === "apply" && !condition &&
							!hasEditCondition(task.rewritten_request) && requestsSubtitleRegeneration(task.rewritten_request)) {
							const originalText = parent?.text ?? task.user_request;
							const result = await EditorCore.withProject(editor, target, scopedEditor => regenerateFromSubtitles({
								editor: scopedEditor, projectId: target, taskId, operationId: row.sourceMessageId!, chatId: snapshot.id,
								text: task.rewritten_request, originalText, userMessageId: row.queryTask!.parentId, signal: editSignal,
								status: detail => reportStatus(row.id, detail),
							}));
							const delivery = "semanticCard" in result && result.semanticCard ? { projectId: target, ...result.semanticCard } : undefined;
							if (delivery) await verifiedDelivery(delivery);
							saved = await save({ chat: snapshot, edit: c => ({ ...c,
								messages: c.messages.map(m => m.id === row.id && m.queryTask ? { ...m, ...result, state: "done",
									semanticTaskId: taskId, productionId: task.productionId, queryTask: { ...m.queryTask, receipt: delivery ?
										{ state: "succeeded", result: { delivery } } : { state: "waiting" } } } : m),
							}) });
							return;
						}
						const result = await EditorCore.withProject(editor, target, async scopedEditor => {
							return runProjectChat({
								editor: scopedEditor, chat: snapshot, message: task.rewritten_request, runId: row.sourceMessageId!,
								projectId: target, taskId, productionId: task.productionId, projects: projects.filter(project => project.id === target),
								checkpoints: [], access: task.editAccess ?? "apply", signal: editSignal, references: condition ? [condition.target] : [],
								cards: snapshot.messages.flatMap(item => item.projectId === target && item.semanticCard ? [item.semanticCard] : []),
								proposalId: previous?.semanticProposal, clarification: previous?.projectTurn?.clarification,
								actor: "editor", evidence: condition?.evidence ?? task.editEvidence, editCondition: condition, memoryRefs: task.memoryRefs, persist,
								editHandoff: task.editHandoff,
								editRecoveryBaseline: task.editRecoveryBaseline,
								sourceUserMessageId: row.queryTask!.parentId,
								status: detail => reportStatus(row.id, detail),
								handoff: async () => ({ status: "unresolved", value: "此剪辑任务仅可执行已交接的调整。" }),
							});
						});
						const delivery = result.semanticCard && { projectId: target, ...result.semanticCard };
						if (delivery) await verifiedDelivery(delivery);
						const rollingWait = result.projectTurn.rollingWait;
						const outcome = editWorkerOutcome({ saved: !!delivery, question: !!(rollingWait || result.projectTurn.clarification),
							proposal: !!result.semanticProposal, preview: task.editAccess === "preview", complete: result.complete,
							endReason: result.endReason, endDetail: result.projectTurn.trace?.error, failure: result.editFailure });
						const text = outcome.detail && delivery ? `已保存 V${delivery.number}，其余修改未完成。\n${outcome.detail}` :
							rollingWait?.reason ?? outcome.detail ?? result.text;
						saved = await save({ chat: snapshot, edit: c => ({ ...c,
							messages: c.messages.map(m => m.id === row.id && m.queryTask ? { ...m, text, state: outcome.turnState,
								projectTurn: result.projectTurn, semanticCard: result.semanticCard, semanticProposal: result.semanticProposal,
								semanticWaiting: !!rollingWait,
								queryTask: { ...m.queryTask, receipt: { state: outcome.state, ...(delivery && { result: { delivery } }) } } } : m),
						}) });
						await recordRunProgress({ scope: { chatId: snapshot.id, projectId: target, taskId: result.projectTurn.taskId ?? taskId,
							productionId: task.productionId, runId: row.sourceMessageId! }, entry: {
							id: "outcome", agent: "worker", phase: "outcome", label: "剪辑结果",
							state: outcome.state === "succeeded" ? "completed" : outcome.state === "waiting" ? "waiting" : "failed",
							businessState: outcome.turnState === "stopped" ? "interrupted" : outcome.state === "waiting" && (rollingWait || result.projectTurn.clarification)
								? "waiting-user" : outcome.state,
							detail: outcome.detail, resultRef: delivery?.operationId, questionRef: result.projectTurn.clarification?.id,
							resultMessageId: row.id,
						} }).catch(() => undefined);
					} catch (error) {
						await update(row, { state: editSignal.aborted ? "blocked" : "failed" }, editSignal.aborted
							? "剪辑中断，保存结果待核对。" : "剪辑失败。" + (shortWorkerCause(error) ?? "未取得保存回执。"),
							undefined, editSignal.aborted ? "stopped" : "error");
					} finally { finishRun(row.id); }
					return;
				}
				if (task.intent === "script_adjust" && target !== editor.project.getActiveOrNull()?.metadata.id) {
					await update(row, { state: "waiting" }, "请在目标项目打开时间线后继续调整。", target);
					return;
				}
				const exists = task.intent === "project_create" || task.conversationOnly || (!target && task.intent === "script_generate" && !task.continuation) || await storageService.loadProject({ id: target });
				if (!exists) {
					await update(row, { state: "blocked" }, "无法核实该任务的目标项目。");
					return;
				}
				if (task.handoffAction === "set_manuscript" && !checkpoint) {
					const record = task.productionId ? snapshot.productions?.[task.productionId] : undefined;
					const ref = task.adoptManuscript;
					if (!record || productionTarget(record) !== target || !ref) {
						await update(row, {state:"waiting"}, "原制作或采用稿已变化，请重新核对。");
						return;
					}
					if (!record.pending?.brief?.awaitingCopy && record.pending?.brief?.ambiguousBody === undefined) {
						await save({ chat:snapshot, edit: c => {
							const live = c.productions?.[record.id];
							const step = c.messages.find(m => m.id === row.id);
							if (!step?.queryTask || step.queryTask.receipt?.state === "succeeded") return c;
							const valid = live && productionTarget(live) === target &&
								live.manuscriptSlot?.messageId === record.manuscriptSlot?.messageId &&
								live.manuscriptSlot?.revision === record.manuscriptSlot?.revision;
							const receipt: IntentDispatchReceipt = valid ? {state:"succeeded",result:{manuscriptRef:ref.messageId}} : {state:"waiting"};
							return { ...c, ...(valid && {productions:{ ...c.productions, [record.id]:{ ...live,
								lastTurn:parentId, manuscriptSlot:{ ...ref, projectId:task.manuscriptProjectId } } }}),
								messages:c.messages.map(m => m.id === row.id && m.queryTask ? {...m, state:"done",
									text:valid ? "原制作已更新采用稿。" : "制作记录已变化，请重新核对要更新的任务。",
									queryTask:{...m.queryTask,receipt}} : m) };
						} });
						return;
					}
				}
				if (checkpoint && task.continuation) {
					const owner = snapshot.messages.find(m => m.id === checkpoint.messageId)!;
					if (task.continuation.action === "resume" && ["authorization", "duration"].includes(checkpoint.stage)) {
						await update(row, { state: "waiting" }, checkpoint.reason);
						return;
					}
					let adoptDraft: AdoptTaskDraft | undefined;
					if (task.continuation.action === "adopt_draft") {
						const ref = gate.manuscriptRef ?? task.continuation.manuscriptRef;
						const draft = task.adoptManuscript ? await resolveManuscriptReference({ chatId:snapshot.id,
							projectIds:[checkpoint.projectId, ...(task.manuscriptProjectId ? [task.manuscriptProjectId] : [])], reference:task.adoptManuscript }) :
							ref && await conversationManuscript(snapshot.id, `operation/${ref}`);
						if (!draft || (gate.manuscriptRef && task.continuation.manuscriptRef && gate.manuscriptRef !== task.continuation.manuscriptRef)) {
							await update(row, {state:"waiting"}, "请指定本对话中已保存的稿件版本。");
							return;
						}
						adoptDraft = {projectId:checkpoint.projectId, taskId:checkpoint.taskId,userMessageId:parentId,source:manuscriptSource(draft)};
					}
					const result = await recover({chat: snapshot, message: owner, explicit: true, displayId: row.id, turnId: parentId, adoptDraft,
						continuation: {checkpoint, action: task.continuation.action, terms: task.continuation.terms,
							messageId: parentId, rawText: parent!.text, intent: task.intent} });
					if (!result) await update(row, {state:"waiting"}, "原任务尚待核对。");
					if (task.productionId && task.adoptManuscript && task.continuation.action === "adopt_draft" && result) {
						const actual = await readSemanticRun({projectId:checkpoint.projectId, operationId:checkpoint.operationId});
						if (actual?.manuscriptSource?.messageId === task.adoptManuscript.messageId && actual?.manuscriptSource?.revision === task.adoptManuscript.revision)
							await save({chat:snapshot,edit:c => {
								const live = c.productions?.[task.productionId!];
								return live && productionTarget(live) === checkpoint.projectId && (!live.taskId || live.taskId === checkpoint.taskId)
									? {...c,productions:{...c.productions,[live.id]:{...live,taskId:checkpoint.taskId,
										manuscriptSlot:{ ...task.adoptManuscript!, projectId:task.manuscriptProjectId } }}} : c;
							}});
					}
					return;
				}
				const alternatives = plan.relations.filter((relation): relation is Extract<IntentRelation, { type: "fallback_branch" }> =>
					relation.type === "fallback_branch" && relation.from === taskId);
				const preserveOriginal = Boolean(visual?.keepsOriginal && task.intent === "fallback" &&
					/保留/u.test(task.user_request) && plan.relations.some((relation) =>
						relation.type === "fallback_branch" && relation.to === taskId &&
						receipts[relation.from]?.outcomes?.[relation.condition] === true));
				await send({ dispatched: { chat: snapshot, row, targetProjectId: target, signal, preserveOriginal, manuscriptRef: gate.manuscriptRef ?? task.manuscriptRef,
					upstreamDelivery: gate.delivery ?? task.delivery,
					visualCondition: canVerifyVisual ? visual : undefined,
					outcomeConditions: canVerifyVisual ? [
						...guards.map(({ condition }) => ({ condition, found: true })),
						...alternatives.filter(({ to }) => plan.tasks.some((task) => task.query_task_id === to && /保留/u.test(task.user_request)))
							.map(({ condition }) => ({ condition, found: false })),
					] : undefined,
				} });
				snapshot = (await projectChats(chat.projectId)).find(({ id }) => id === chat.id) ?? snapshot;
				if (task.intent === "project_create")
					createdProject = snapshot.messages.find(({ id }) => id === row.id)?.queryTask?.receipt?.result?.projectId ?? createdProject;
			});
			saved = (await projectChats(chat.projectId)).find(c => c.id === chat.id) ?? chat;
			const children = saved.messages.filter(({ queryTask }) => queryTask?.parentId === parentId);
			// The Pi answer and individual step results have their own durable messages.
			if (children.some(c => c.queryTask?.task.handoffKey)) return;
			const names: Record<IntentDispatchReceipt["state"], string> = {
				succeeded: "已完成", failed: "失败", waiting: "待处理", running: "执行中", blocked: "被阻塞", skipped: "未触发",
			};
			const summary = children.map((item, index) => {
				const project = item.projectName ?? projects.find(p => p.id === item.projectId)?.name ?? item.projectId;
				const status = names[item.queryTask?.receipt?.state ?? "waiting"];
				const request = item.queryTask?.task.rewritten_request || item.queryTask?.task.user_request || item.text;
				return [`${index + 1}. ${status}`, project, request].filter(Boolean).join(" · ");
			}).join("\n");
			await save({ chat: saved, edit: (state) => ({
				...state, messages: state.messages.map((item) => item.role === "assistant" && item.state === "running" &&
					item.sourceMessageId === parentId && !item.queryTask
					? { ...item, state: "done", text: summary } : item),
			}) });
			if (createdProject && createdProject !== projectId && !signal.aborted && controllers.current.size <= 1)
				await openTaskProject({ chatId: saved.id, targetId: createdProject, automatic: true });
		});
	}

	async function handoffProjectStep({ chat, parentId, message, projectId: scope, available, allowed, args, receipts, signal }: {
		chat: Chat; parentId: string; message: string; projectId: string; available: { id: string; name: string }[];
		allowed: string[]; args: Record<string, unknown>; receipts: Parameters<ProjectHandoff>[1]; signal: AbortSignal;
	}): ReturnType<ProjectHandoff> {
		const conversationOnly = (args.conversationOnly === true || !scope) && args.projectId === undefined &&
			(args.action === "generate_copy" || args.action === "adjust_copy");
		const target = conversationOnly ? "" : typeof args.projectId === "string" ? args.projectId : scope;
		const editing = args.action === "edit_video";
		const request = handoffSource(args.request, message);
		const notes: string[] = [];
		const productionAction = args.action === "resume" || args.action === "update_conditions" || args.action === "set_manuscript";
		const targetProductions = Object.values(chat.productions ?? {}).filter(record => productionTarget(record) === target);
		const checkpoints = target ? (await conversationCheckpoints(chat, available)).filter(c => c.projectId === target) : [];
		const checkpointCandidates = checkpoints.map(c => ({ taskId:c.taskId, productionId:c.productionId, checkpointId:c.operationId, stage:c.stage, segmentText:c.segmentText }));
		const bindingFailure = ({field, detail, code = "production_binding_mismatch"}: {
			field: string; detail: string; code?: string;
		}) => ({
			status: "retryable" as const, value: { code, field, detail, projectId:target || null,
				projects: available.filter(p => p.id === scope || allowed.includes(p.id)),
				productions: targetProductions.map(({id,taskId,request}) => ({ productionId:id, taskId, request:request.slice(0,400) })),
				checkpoints: checkpointCandidates },
		});
		const createdHere = chat.messages.some(m => m.queryTask?.parentId === parentId && m.queryTask.receipt?.result?.projectId === target);
		if (target && !createdHere && (!available.some(p => p.id === target) || target !== scope && !allowed.includes(target)))
			return { status: "retryable", value: {code:"project_scope_mismatch", receivedProjectId:target, selectedProjectId:scope || null,
				allowedProjectIds:allowed, detail:"projectId 须取自 context_get 的项目 ID。若针对当前已选项目，可省略 projectId 重试；productionId 和 taskId 各自指向制作记录和任务。若实际请求的是范围外的项目，请用户选择该项目。" } };
		if (productionAction && !target)
			return bindingFailure({field:"projectId", detail:"先查明此步骤所属的项目与原制作。", code:"production_binding_missing"});
		const setManuscript = args.action === "set_manuscript";
		const suppliedManuscript = args.manuscriptRef;
		const manuscript = suppliedManuscript && typeof suppliedManuscript === "object" &&
			"messageId" in suppliedManuscript && typeof suppliedManuscript.messageId === "string" &&
			"revision" in suppliedManuscript && typeof suppliedManuscript.revision === "number" && Number.isSafeInteger(suppliedManuscript.revision)
			? { messageId: suppliedManuscript.messageId, revision: suppliedManuscript.revision } : undefined;
		const sourceProjects = [...new Set([scope, target, ...allowed])].filter(Boolean);
		if (suppliedManuscript && (!manuscript || args.action !== "create_video" && !setManuscript))
			return bindingFailure({field:"manuscriptRef", detail:"采用稿需引用会话稿件消息及其修订。"});
		const selectedManuscript = manuscript && await resolveManuscriptReference({ chatId:chat.id, projectIds:sourceProjects, reference:manuscript });
		if (manuscript && !selectedManuscript)
			return bindingFailure({field:"manuscriptRef", detail:"稿件引用已失效或范围不符。", code:"manuscript_unavailable"});
		const selectedCurrentCopy = selectedManuscript?.sourceMessageId === parentId ? selectedManuscript.copy.text : undefined;
		const inlineCopy = selectedCurrentCopy ?? (typeof args.manuscriptText === "string" ? args.manuscriptText : undefined);
		const manuscriptProject = args.action === "create_video" ? manuscriptNamedProject(message, inlineCopy, available) : undefined;
		if (manuscriptProject && manuscriptProject !== target)
			return bindingFailure({field:"manuscriptRef", detail:"这份原稿在本轮关联另一个项目，请为当前项目选择对应稿件。"});
		const step = selectedCurrentCopy === message ? "" : handoffInstruction(message, request,
			{ ...args, manuscriptText: args.manuscriptText ?? selectedCurrentCopy });
		if (editing && !target) return bindingFailure({field:"projectId", detail:"调整需明确目标项目。"});
		if (args.action === "apply_pending") {
			const candidates = chat.questionLedger?.questions.filter(q => q.projectId === target && openQuestion(q) &&
				(!args.taskId || args.taskId === q.taskId) && (!args.productionId || args.productionId === q.productionId)) ?? [];
			const q = args.questionId
				? chat.questionLedger?.questions.find(q => q.id === args.questionId && q.projectId === target)
				: candidates.length === 1 ? candidates[0] : undefined;
			const priorDecision = q && chat.questionLedger?.decisions.find(d => d.messageId === parentId && d.questionId === q.id);
			if (priorDecision?.type === "update-segment" &&
				(priorDecision.status === "accepted" || priorDecision.status === "issued" || priorDecision.status === "unknown" || priorDecision.status === "applied"))
				return { status: "completed", value: { state: priorDecision.status === "applied" ? "criteria_updated" : "accepted",
					decision: priorDecision, detail: "原任务已收到这项交接。时间轴进度以剪辑执行回执为准。" } };
			if (priorDecision && priorDecision.status !== "not-applied")
				return {status:priorDecision.status === "applied" ? "completed" : "waiting",value:{decision:priorDecision}};
			if (!q || !openQuestion(q)) {
				const failure = bindingFailure({field:"questionId", detail:"当前待答未能定位。可选择现有待答，或直接执行用户已明确委托的操作。",
					code:"pending_question_changed"});
				return { ...failure, value: { ...failure.value, alternatives: chat.questionLedger?.questions.filter(candidate =>
					candidate.projectId === target && openQuestion(candidate)).map(({ id, taskId, kind }) => ({ questionId:id, taskId, kind })) } };
			}
			const row = chat.messages.find(m => m.id === q.messageId);
			if (!row) return { status: "expired", value: "未找到原任务待答消息。" };
			if (q.kind === "slot") {
				const answer = args.answer && typeof args.answer === "object" && "type" in args.answer &&
					args.answer.type === "slot" ? args.answer : undefined;
				const slot = row.waitingSlot;
				const choice = answer && "choiceId" in answer && slot?.choices?.find(({ id }) => id === answer.choiceId);
				const detail = answer && "text" in answer && !slot?.choices?.length && typeof answer.text === "string"
					? answer.text.trim() : undefined;
				if (!slot || (!choice && !detail)) return { status:"retryable", value:{code:"pending_answer_required",
					detail:"提交对应选项的 choiceId 或需要采用的字段内容。"} };
				await send({ replyTo: row, delegatedAnswer: { text:detail ?? request, messageId:parentId, slot:choice || true } });
				const saved = (await projectChats(chat.projectId)).find(c => c.id === chat.id);
				const resolved = saved?.messages.findLast(m => m.role === "assistant" && m.id !== row.id && m.runId === row.runId);
				return { status: resolved && resolved.state === "done" ? "completed" : "waiting", value: { taskId: q.taskId, detail: resolved?.text ?? q.prompt } };
			}
			const action = bindAgentQuestionAction(q, args.answer);
			if (!action) return { status:"retryable", value:{code:"pending_answer_required", questionId:q.id, kind:q.kind,
				impact:q.gap?.impact, detail:"提交与待答类型相容的结构化决定。已有补充足以判断时直接提交；仅有未决定的影响时追问。"} };
			let decision: QuestionDecision | undefined;
			const pending = await save({ chat, edit: c => {
				const existing = c.questionLedger?.decisions.find(d => d.messageId === parentId && d.questionId === q.id);
				if (existing) { decision = existing; return c; }
				const live = c.questionLedger?.questions.find(item => item.id === q.id && item.taskId === q.taskId && openQuestion(item));
				if (!live) return c;
				const accepted = acceptQuestionReply(c, parentId, action, true);
				decision = accepted.decision;
				return accepted.chat;
			} });
			if (!decision) return { status:"retryable", value:{code:"pending_question_changed", detail:"待答已变化，请用 context_get 刷新后接续本轮补充。"} };
			const operationId = decision.operationId;
			if (action.type === "update-segment") {
				if (decision.status === "not-applied")
					return bindingFailure({field:"questionId", detail:"画面要求没有应用，请继续使用本轮答复处理当前片段。", code:"pending_question_changed"});
				// The saved question ledger owns recovery. Do not keep this Pi tool open while editing runs.
				void dispatchQuestionDecision(pending, operationId).catch(error => {
					if (alive.current) setError(error instanceof Error ? error.message : String(error));
				});
				return { status: "completed", value: { state: "accepted", decision,
					detail: "画面要求变更已登记，原任务将按新条件继续。结果以剪辑执行回执为准。" } };
			}
			await dispatchQuestionDecision(pending, operationId);
			const latest = (await projectChats(chat.projectId)).find(c => c.id === chat.id);
			const actual = latest?.questionLedger?.decisions.find(d => d.operationId === operationId);
			return { status: actual?.status === "applied" ? "completed" : "waiting", value: { decision: actual } };
		}
		const requestedTask = typeof args.taskId === "string" ? args.taskId : undefined;
		const requestedProduction = typeof args.productionId === "string" ? args.productionId : undefined;
		const owners = targetProductions.filter(p => (!requestedProduction || p.id === requestedProduction) &&
			(!requestedTask || boundProjectTask(target,p,checkpoints) === requestedTask));
		const owner = owners.length === 1 ? owners[0] : undefined;
		if (productionAction && (requestedProduction && !owner ||
			requestedTask && !owner && !checkpoints.some(c => c.taskId === requestedTask)))
			return bindingFailure({field:requestedProduction ? "productionId" : "taskId", detail:"项目、制作和任务引用须属于同一条记录。"});
		if (setManuscript && !owner)
			return bindingFailure({field:"productionId", detail:"补稿或换稿需要唯一定位原制作。", code:"production_binding_missing"});
		const ownerTask = owner && boundProjectTask(target, owner, checkpoints);
		if (productionAction) {
			const addressed = { ...args, taskId: requestedTask ?? ownerTask };
			const checkpoint = selectHandoffCheckpoint(checkpoints, addressed) ??
				(!addressed.taskId && !args.checkpointId
					? selectHandoffCheckpoint(checkpoints, { taskId: chat.discussions?.[target]?.taskId }) : undefined);
			if (checkpoint) args = { ...args, taskId:checkpoint.taskId, checkpointId:checkpoint.operationId };
		}
		let task: IntentDispatchTask;
		try { task = handoffTask(args, message, checkpoints); }
		catch (error) {
			return bindingFailure({field:editing ? "editHandoff" : "request", detail:error instanceof Error ? error.message : "任务参数缺失。",
				code:"handoff_input_invalid"});
		}
		if ((args.action === "create_video" || args.action === "generate_copy" || args.action === "adjust_copy") && (args.productId || args.skuId)) {
			task.productionSlots = {
				productId: typeof args.productId === "string" ? args.productId : undefined,
				skuId: typeof args.skuId === "string" ? args.skuId : undefined,
			};
		}
		if (args.action === "create_video" && args.sources !== undefined) {
			const sourceText = [task.user_request, args.projectQuote].filter(part => typeof part === "string").join("\n");
			const catalog = await api.command<{ assets: Asset[] }>({ projectId: target, name: "asset_list", signal }).catch(error => {
				if (signal.aborted) throw error;
				notes.push("素材目录暂未读到，原委托已保留。");
				return undefined;
			});
			if (catalog) {
				const { issues, ...sourceScope } = projectSourceScope(catalog.assets, task.productionSlots?.skuId, sourceText, args.sources);
				if (issues) notes.push(...issues.map(issue => issue.reason));
				if (sourceScope.allowedAssetIds || sourceScope.excludedAssetIds)
					task.productionSlots = { ...task.productionSlots, assetScope: sourceScope };
			}
		}
		if (conversationOnly) task.conversationOnly = true;
		if (editing) {
			task.rewritten_request = step || message;
			const targets = task.editHandoff?.targets ?? [];
			const targetTaskId = targets[0]?.ref.taskId;
			if (targets.some(({ ref }) => ref.projectId !== target || ref.taskId !== targetTaskId))
				return bindingFailure({field:"editHandoff", detail:"编辑目标与项目或任务引用不一致。", code:"edit_target_scope_mismatch"});
			const question = typeof args.questionId === "string" ? chat.messages.find(row => row.projectId === target &&
				row.queryTask?.task.handoffAction === "edit_video" && row.queryTask.receipt?.state === "waiting" &&
				row.projectTurn?.clarification?.id === args.questionId) : undefined;
			const activeQuestion = question && !chat.messages.some(({ queryTask }) => queryTask &&
				queryTask.task.editQuestionId === args.questionId && queryTask.parentId !== parentId &&
				(!queryTask.receipt || ["running", "succeeded", "waiting"].includes(queryTask.receipt.state))) ? question : undefined;
			if (args.questionId && !activeQuestion) notes.push("原剪辑待答已更新。已沿用本轮委托。");
			const questionTaskId = activeQuestion?.projectTurn?.taskId;
			if (questionTaskId && (requestedTask && questionTaskId !== requestedTask || targetTaskId && questionTaskId !== targetTaskId))
				return bindingFailure({field:"questionId", detail:"答复与原剪辑任务不匹配。"});
			const originalTask = activeQuestion?.queryTask?.task;
			if (args.conditionDecision !== undefined || originalTask?.editCondition) {
				const condition = args.conditionDecision === undefined
					? originalTask?.editCondition
					: bindEditCondition({ decision: args.conditionDecision, evidenceIds: args.conditionEvidence, receipts, projectId: target,
						taskId: questionTaskId || targetTaskId || requestedTask || ownerTask, step, message,
						assetRevision: value => {
							const selection = verifiedAssetSelection(value)?.selection;
							return selection?.publishRevision ? { publishRevision: selection.publishRevision, productFactsKey: selection.productFactsKey } : undefined;
						} });
				if (condition && condition.outcome !== "unknown") {
					task.editCondition = condition;
				} else {
					notes.push(condition?.reason ?? "剪辑 Agent 将结合本轮委托继续判断条件。");
				}
			}
			task.editQuestionId = activeQuestion?.projectTurn?.clarification?.id;
			task.editTaskId = task.editCondition && "target" in task.editCondition ? task.editCondition.target.taskId :
				questionTaskId || targetTaskId || requestedTask || ownerTask || chat.discussions?.[target]?.taskId;
			task.productionId = owner?.id;
			task.editAccess = args.editAccess === "propose" || args.editAccess === "preview" ? args.editAccess : "apply";
		}
		if (Array.isArray(args.memoryRefs)) task.memoryRefs = args.memoryRefs;
		if (setManuscript && !step && selectedCurrentCopy) task.manuscriptText = selectedCurrentCopy;
		const inlineManuscript = task.manuscriptText && await saveConversationManuscript({ chatId:chat.id, sourceMessageId:parentId,
			rawText:message, text:task.manuscriptText });
		const adoption = selectedManuscript || inlineManuscript;
		if (adoption) {
			task.adoptManuscript = {messageId:adoption.messageId, revision:adoption.revision};
			task.manuscriptProjectId = adoption.projectId || undefined;
		}
		if (setManuscript) {
			if (!task.adoptManuscript)
				return bindingFailure({field:"manuscriptRef", detail:"未找到可采用的原稿。", code:"manuscript_unavailable"});
			task.productionId = owner!.id;
			const checkpoint = checkpoints.find(c => c.taskId === args.taskId && c.operationId === args.checkpointId);
			if (checkpoint) {
				task.continuation = {action:"adopt_draft", taskId:checkpoint.taskId, operationId:checkpoint.operationId,
					manuscriptRef:task.adoptManuscript?.messageId };
				task.continuationCheckpoint = checkpoint;
			}
		}
		const explicitProject = target && available.find(p => p.id === target);
		const dependency = typeof args.dependsOnStepId === "string" && args.dependsOnStepId !== task.query_task_id
			? args.dependsOnStepId : undefined;
		const prior = dependency && chat.messages.find(m => m.queryTask?.parentId === parentId && m.queryTask.task.query_task_id === dependency);
		if (dependency && !prior && args.dependency !== "ordered" && !adoption)
			return bindingFailure({field:"dependsOnStepId", detail:"未找到提供交付产物的步骤。", code:"source_delivery_unavailable"});
		const sourceProjectId = scope || target;
		const opened = editor.project.getActiveOrNull()?.metadata.id === sourceProjectId ? editor.scenes.getActiveSceneOrNull()?.id : undefined;
		const baselineCards = chat.messages.filter(m => m.projectId === sourceProjectId && m.semanticCard).map(m => m.semanticCard!);
		const baseline = baselineCards.findLast(c => c.sceneId === opened);
		const bound = baseline && { ...baseline, projectId: sourceProjectId };
		const sourceReceipt = receipts.find(r => r.name === "manuscript_get" && r.status === "completed" && r.callId === args.sourceDeliveryCallId);
		const value = sourceReceipt?.value;
		const ref = value && typeof value === "object" && "ref" in value ? value.ref : undefined;
		const manuscriptRef = ref && typeof ref === "object" && "messageId" in ref && typeof ref.messageId === "string" ? ref.messageId : undefined;
		const draft = manuscriptRef && await readManuscript({ projectId: sourceProjectId, chatId: chat.id }, `operation/${manuscriptRef}`);
		const acceptedDraft = draft && draft.projectId === sourceProjectId && draft.chatId === chat.id && ref && typeof ref === "object" &&
			"revision" in ref && ref.revision === draft.revision ? draft.messageId : undefined;
		const source = !adoption && args.sourceDeliveryCallId
			? await sourceDelivery(receipts, args.sourceDeliveryCallId, sourceProjectId) : undefined;
		if (args.action === "after_delivery" && (!dependency || args.dependency === "ordered"))
			return { status: "waiting", value: "延后查询需绑定实际交付依赖步骤。" };
		if (args.sourceDeliveryCallId && !source && !acceptedDraft && !adoption)
			return bindingFailure({field:"sourceDeliveryCallId", detail:"引用没有对应的保存版或稿件。", code:"source_delivery_unavailable"});
		const resultType = prior && prior.queryTask?.task.intent === "project_create" ? "projectId" :
			prior && (prior.queryTask?.task.intent === "copy_generate" || prior.queryTask?.task.intent === "copy_adjust") ? "manuscriptRef" : "deliveryRef";
		const condition = task.editCondition;
		const held: IntentDispatchReceipt | undefined = condition?.outcome === "not_met" ? { state: "skipped" } : undefined;
		const reference = source ?? (args.action === "after_delivery" && args.includeReference === true ? (prior && prior.queryTask?.task.delivery) || bound : undefined);
		const handoffDetails = [task.continuation, task.productionId, target, dependency, args.dependency, reference, acceptedDraft,
			task.adoptManuscript, task.editTaskId, task.editAccess, task.editQuestionId, task.memoryRefs, task.productionSlots,
			...(task.editHandoff ? [task.editHandoff] : []),
			...(condition ? [condition.outcome, condition.quote, "target" in condition && [condition.target, condition.elementId,
				condition.workingRevision, condition.versions, condition.assetRevisions]] : [])];
		const key = JSON.stringify([args.action, task.user_request, task.rewritten_request, ...handoffDetails]);
		const oldKey = JSON.stringify([args.action, task.user_request, ...handoffDetails]);
		const priorHandoff = chat.messages.find(r => r.queryTask?.parentId === parentId &&
			(r.queryTask.task.handoffKey === key || r.queryTask.task.handoffKey === oldKey));
		if (priorHandoff?.queryTask && priorHandoff.queryTask.task.query_task_id !== task.query_task_id) return {
			status: "completed",
			value: { stepId: priorHandoff.queryTask.task.query_task_id, state: priorHandoff.queryTask.receipt?.state ?? "accepted",
				sourceDelivery: priorHandoff.queryTask.task.delivery, result: priorHandoff.queryTask.receipt?.result, detail: priorHandoff.text },
		};
		const sourceId = crypto.randomUUID();
		let active: ChatMessage | undefined;
		const registered = await save({ chat, edit: state => {
			const parent = state.messages.find(m => m.id === parentId && m.role === "user");
			if (!parent) throw new Error("找不到任务所属的用户消息。");
			if (task.continuation?.action === "resume") {
				active = state.messages.find(m=>m.queryTask && m.queryTask.parentId !== parentId &&
					m.queryTask.task.continuation?.action === "resume" && m.queryTask.task.continuation.operationId === task.continuation!.operationId &&
					(!m.queryTask.receipt || m.queryTask.receipt.state === "running"));
				if (active) return state;
			}
			const sibling = state.messages.find(m => m.queryTask?.parentId === parentId && m.queryTask.task.query_task_id === task.query_task_id);
			if (sibling?.queryTask) {
				const { receipt, task: savedTask } = sibling.queryTask;
				if (savedTask.handoffKey === key || savedTask.handoffKey === oldKey ||
					(receipt?.state !== "failed" && receipt?.state !== "blocked")) return state;
				task.query_task_id = sourceId;
			}
			if (task.editQuestionId && !pendingEditWorkerQuestions(state).some(q => q.questionId === task.editQuestionId && q.projectId === target)) {
				task.editQuestionId = undefined;
			}
			const checkTask: IntentDispatchTask | undefined = condition && { intent: "fallback", query_task_id: `condition/${task.query_task_id}`,
				user_request: condition.quote, rewritten_request: "查询条件所需的项目事实" };
			const relation: IntentRelation | undefined = dependency ? args.dependency === "ordered" || adoption ?
				{ type: "ordered", from: dependency, to: task.query_task_id } :
				{ type: "depends_on", from: dependency, to: task.query_task_id, condition: "前项已交付", use_result: resultType } : undefined;
			const old = parent.intentRecognition;
			const tasks = [...(old?.tasks ?? []), ...(checkTask ? [checkTask] : []), task];
			const plan: IntentRecognition = { status: "recognized", clarification_question: null,
				intents: [tasks[0], ...tasks.slice(1)], tasks, execution_order: tasks.map(t => t.query_task_id),
				relations: [...(old?.relations ?? []), ...(relation ? [relation] : [])], response_constraints: [] };
			const checkRow: ChatMessage | undefined = checkTask && condition && { id: crypto.randomUUID(), runId: parentId, projectId: target,
				intent: checkTask.intent, role: "assistant", state: "done", text: condition.reason,
				queryTask: { parentId, task: checkTask, receipt: { state: "succeeded" } } };
			const child: ChatMessage = { id: crypto.randomUUID(), sourceMessageId: sourceId, runId: sourceId, projectId: target, projectName: explicitProject ? explicitProject.name : undefined,
				intent: task.intent, role: "assistant", text: held ? "条件未满足，已跳过调整。" : "待执行", state: "done", queryTask: { parentId,
					receipt: held,
					task: { ...task, handoffKey: key, delivery: source, manuscriptRef: acceptedDraft,
						...(args.action === "after_delivery" && { deferredRead: { original: reference } }),
						...(explicitProject && { project: explicitProject, implicitProject: !allowed.includes(target) }) } } };
			return { ...state, messages: [...state.messages.map(m => m.id === parentId ? { ...m, intentRecognition: plan } : m), ...(checkRow ? [checkRow] : []), child] };
		} });
		if (active?.queryTask) return {status:"completed",value:{state:"running",stepId:active.queryTask.task.query_task_id,
			taskId:task.continuation?.taskId, reused:true, detail:"已有恢复请求持有此任务的执行权。"}};
		// The production may outlive this Pi turn. Persist the child before returning its acceptance.
		const longRunning = editing || args.action === "after_delivery" || (task.intent === "script_generate" &&
			(!setManuscript || !!task.continuation || !!owner?.pending?.brief?.awaitingCopy || owner?.pending?.brief?.ambiguousBody !== undefined));
		// Opening a new project disposes this editor and its Pi stream. Deliver the parent reply before dispatching.
		const pendingProduction = registered.messages.some(m => m.queryTask?.parentId === parentId &&
			m.queryTask.task.query_task_id !== task.query_task_id && m.queryTask.task.handoffKey &&
			m.queryTask.task.intent === "script_generate" && !m.queryTask.receipt);
		if (!longRunning && !dependency && !pendingProduction) await dispatchQueryTasks(registered, parentId, signal);
		const latest = (await projectChats(chat.projectId)).find(c => c.id === chat.id);
		const row = latest?.messages.find(m => m.queryTask?.parentId === parentId && m.queryTask.task.query_task_id === task.query_task_id);
		const receipt = row?.queryTask?.receipt;
		return { status: receipt?.state === "failed" || receipt?.state === "blocked" ? "unresolved" : "completed",
			value: { stepId: task.query_task_id, state: receipt?.state ?? "accepted", operationId: row?.sourceMessageId,
				projectId: row?.projectId, productionId: task.productionId ?? (args.action === "create_video" ? row?.sourceMessageId : owner?.id),
				taskId: row?.semanticTaskId ?? task.continuation?.taskId ?? task.editTaskId ?? ownerTask, manuscriptRef:task.adoptManuscript,
				...(condition && { conditionCheckStepId: `condition/${task.query_task_id}`, conditionOutcome: condition.outcome, conditionReason: condition.reason }),
				...(notes.length > 0 && { notes }),
				checkpointId: task.continuation?.operationId, sourceDelivery: source, result: receipt?.result,
				detail: longRunning && !receipt ? "工作台已登记异步步骤。它负责后续执行并回写结果；当前可以交付受理状态及处理其他委托。" : row?.text } };
	}

	async function send({
		replyTo, delegatedAnswer, dispatched, remote,
	}: {
		remote?: { text: string; messageId: string; accepted: () => void };
		replyTo?: ChatMessage;
		delegatedAnswer?: { text:string; messageId:string; slot: SlotChoice | true };
		dispatched?: DispatchedTurn;
	} = {}): Promise<void> {
		const activeChat = dispatched?.chat ?? current;
		const inputId = remote?.messageId ?? delegatedAnswer?.messageId ?? crypto.randomUUID();
		const shownQuestion = activeChat && currentChatQuestion(activeChat);
		const rawInput = remote?.text ?? delegatedAnswer?.text ?? text;
		const draftReferencesForInput = remote ? [] : projectReferences;
		const pendingItems = Object.values(activeChat?.bindings ?? {}).flatMap((binding) =>
			[binding.pending, ...(binding.suspended ?? [])].flatMap((wait) => wait?.slot ? [{ projectId: binding.projectId, wait }] : []));
		const shownRow = activeChat?.messages.find(item => item.id === shownQuestion?.messageId);
		const matching = !dispatched ? pendingItems.filter(({ wait }) => replyTo ? wait.runId === replyTo.runId :
			(wait.runId === shownRow?.runId && wait.slot && typeof resumesSlot(wait.slot, rawInput) === "object") ||
			wait.slot?.choices?.some((option) => option.id === rawInput.trim() || option.label === rawInput.trim())) : [];
		const selectedMatches = !replyTo && matching.some(item => item.wait.runId === shownRow?.runId)
			? matching.filter(item => item.wait.runId === shownRow?.runId) : matching;
		const matched = [...new Map(selectedMatches.map(item => [item.wait.runId, item])).values()];
		const distinct = matched.length === 1 ? matched : [];
		if (replyTo && (distinct.length !== 1 || replyTo.projectId !== distinct[0].projectId)) {
			setError("该问题已被处理，请核对最新任务。"); return;
		}
		const selectedId = dispatched?.targetProjectId ?? distinct[0]?.projectId ?? projectForProductionView(activeChat, projectId);
		const latestReply = activeChat?.messages.at(-1);
		const dispatch = dispatched?.row.queryTask;
		const parentMessage = dispatch && activeChat?.messages.find(m => m.id === dispatch.parentId && m.role === "user");
		const activeProduction = activeChat?.currentProductionId
			? activeChat.productions?.[activeChat.currentProductionId] : undefined;
		const currentProduction = activeProduction && (!activeProduction.projectId || activeProduction.projectId === selectedId)
			? activeProduction : chooseProduction({
				records: Object.values(activeChat?.productions ?? {}), projectId: selectedId,
			});
		const projectWait = distinct[0]?.wait ?? activeChat?.bindings[selectedId]?.pending;
		const boundWait = dispatched ? undefined : replyTo ? distinct[0]?.wait : projectWait && (projectWait.slot?.field === "intent" || projectWait.slot?.field === "resource" ||
			activeChat?.messages.some((item) => item.runId === projectWait.runId && ["copy_adjust","copy_generate"].includes(item.intent)) ||
			activeChat?.messages.some((item) => item.queryTask && item.runId === projectWait.runId))
			? projectWait
			: currentProduction ? currentProduction.pending : projectWait;
		const waiting =
			boundWait?.project ??
			(!boundWait &&
			latestReply?.projectId === selectedId &&
			!latestReply.waitingSlot
				? latestReply.pendingProject
				: undefined);
		const ordinalReply = (dispatched ? "" : rawInput)
			.trim()
			.match(/^(?:选择|选)?第?\s*(\d+)\s*(?:个|项)?$/);
		const projectReply = rawInput.trim().replace(/^(?:我选|选择|选)\s*(?:项目\s*)?/u, "").replace(/[。！!]$/u, "");
		const matchingProjects = waiting?.candidates.filter(project => project.name === projectReply || project.id === projectReply);
		const selected = ordinalReply ? waiting?.candidates[Number(ordinalReply[1]) - 1] :
			matchingProjects?.length === 1 ? matchingProjects[0] : undefined;
		const choice = waiting && !dispatched && (selected || projectReply === "取消这个项目任务")
			? { pending: waiting, projectId: selected?.id ?? "cancel" }
			: undefined;
		const images = parentMessage?.images ?? [];
		const input = dispatch?.task.user_request ?? rawInput;
		if ((!dispatched && (delegatedAnswer || remote ? !loaded : !canSend)) || !input || !activeChat) return;
		if (!dispatched) pausedChats.current.delete(activeChat.id);
		const confirmingEdit = !dispatched && !choice && confirmsSemanticEdit(input);
		const path = requestPath({
			dispatched: Boolean(dispatched), boundAnswer: Boolean(choice || replyTo || distinct.length || delegatedAnswer),
			confirmedProposal: confirmingEdit && Boolean(latestReply?.semanticProposal),
			projectTurn: Boolean(latestReply?.projectTurn),
		});
		const messageId = dispatched?.row.sourceMessageId ?? inputId;
		const sourceMessageId = choice?.pending.source.messageId ?? messageId;
		const chat = activeChat,
			pendingId = dispatched?.row.id ?? crypto.randomUUID(),
			runner = new AbortController();
		const signal = dispatched ? AbortSignal.any([runner.signal, dispatched.signal]) : runner.signal;
		let targetId = selectedId;
		let targetName = projects.find((p) => p.id === targetId)?.name ?? targetId;
		let runId: string = messageId;
		let intent: Intent = "fallback";
		let facts: IntentFacts = {};
		let productionId: string | undefined;
		controllers.current.set(pendingId, { controller: runner, sourceId: messageId, chatId: chat.id });
		reportStatus(pendingId, "");
		setError("");
		setReferences(false);
		let sent = false;
		try {
			// Save the source before any catalog, intent, or provider call can fail.
			await save({ chat, edit: (saved) => dispatched ? {
				...saved, messages: saved.messages.map((item) => item.id === pendingId ? {
					...item, requestPath: path, text: "", state: "running", ...(item.queryTask && {
						queryTask: { ...item.queryTask, openProject: false, issued: true, receipt: { state: "running" as const } },
					}),
				} : item),
			} : ({
				...(delegatedAnswer ? saved : captureQuestionMessage(saved, {id: messageId, text: input, shownQuestionId: shownQuestion?.id,
					cardQuestionId: replyTo && chatQuestionForMessage(activeChat, replyTo.id)?.id})),
				title: saved.messages.length ? saved.title : input.slice(0, 48),
				messages: [...saved.messages, ...(!delegatedAnswer ? [{
					id: messageId, projectId: selectedId, runId, intent, role: "user", text: input, rawText: rawInput,
					state: "done",
				} satisfies ChatMessage] : []), { id: pendingId, projectId: selectedId, runId, intent, sourceMessageId,
					continuationParentId:delegatedAnswer?.messageId, requestPath: path, role: "assistant", text: "", state: "running" }],
			}) });
			sent = true;
			remote?.accepted();
			if (!dispatched && !delegatedAnswer) {
				const copy = semanticCutRequest(input).copy ?? suppliedCopyReply(input);
				if (copy?.trim() && copy.length <= 20000)
					await saveConversationManuscript({ chatId:chat.id, sourceMessageId:messageId, rawText:input, text:copy }).catch(() => undefined);
			}
			const available = await refreshProjects();
			const runAgentTurn = async (requestUnderstanding?: RequestUnderstanding) => {
				signal.throwIfAborted();
				if (!requestUnderstanding) {
					if (!remote) setText("");
					bindAiOperation({ signal, operationId: messageId });
					bindModelLog(signal, { projectId: selectedId, runId: messageId });
				}
				reportStatus(pendingId, "正在读取工程上下文…");
				const mentions = projectReferencesInText(input, draftReferencesForInput);
				const trusted = verifiedProjectReferences(input, mentions, available);
				const selected = available.some(p => p.id === selectedId) ? selectedId : "";
				const binding = trusted.length !== mentions.length
					? { projectId: "", explicit: [...new Set(trusted.map(ref => ref.projectId))], ambiguous: [], unknown: true as const }
					: projectConversationScope(input, selected, available, trusted, chat.discussionProjectId);
				const { explicit } = binding;
				targetId = binding.projectId;
				const discussion = chat.discussions?.[targetId];
				const production = chooseProduction({ records: Object.values(chat.productions ?? {}), projectId: targetId,
					selected: discussion?.productionId ?? chat.currentProductionId });
				const checkpoints = await conversationCheckpoints(chat, available).catch(() => []);
				const rollingTasks = offeredChatTasks(await readRollingHandoffs({ chat, projects: available }), binding);
				const boundTaskId = boundProjectTask(targetId, production, checkpoints) ?? discussion?.taskId;
				const previous = chat.messages.flatMap(m => {
					const turn = m.role === "assistant" && m.projectTurn;
					if (!turn || turn.projectId !== targetId || turn.taskId !== boundTaskId) return [];
					if (!targetId && (binding.ambiguous.length || turn.ambiguousProjectIds?.length ||
						turn.readableProjectIds?.length !== explicit.length || !explicit.every(id => turn.readableProjectIds?.includes(id)))) return [];
					return [turn];
				});
				const prior = previous.at(-1);
				const resumedScope = explicit.includes(targetId) && latestReply?.projectTurn?.ambiguousProjectIds?.includes(targetId)
					? latestReply.projectTurn : undefined;
				const access = projectAccess(input, resumedScope?.access ?? prior?.access);
				const references = [...new Map(previous.flatMap(m => m.references).map(ref => [JSON.stringify(ref), ref])).values()].slice(-32);
				const handoff: ProjectHandoff = async (args, receipts) => {
					const latest = (await projectChats(chat.projectId)).find(c => c.id === chat.id) ?? chat;
					return handoffProjectStep({ chat: latest, parentId: messageId, message: input, projectId: targetId, available,
						allowed: explicit, args, receipts, signal });
				};
				const completed = await navigator.locks.request("ad-project-agent-turn:" + messageId, { signal }, async () => {
					const result = await runProjectChat({ editor, chat, message: input, runId: messageId, projectId: targetId,
						taskId: boundTaskId, productionId: production?.id, projects: available, binding, checkpoints, rollingTasks, access, signal,
						cards: chat.messages.flatMap(m => m.projectId === targetId && m.semanticCard ? [m.semanticCard] : []),
						references, clarification: prior?.clarification, requestUnderstanding,
						resumeSlotChange: target => resumeProductionHandoff({ target, turnId: messageId,
							queuedText: "同步要求已登记，等待原任务到达可继续的检查点。" }),
						resumeMemoryConflict: target => resumeProductionHandoff({ target, turnId: messageId,
							queuedText: "项目记忆决定已登记，等待原任务恢复并核对。" }),
						workerControl: async args => {
							if (args.action === "pause_all") {
								if (typeof args.quote !== "string" || !args.quote.trim() || !input.includes(args.quote))
									return { status: "unresolved", value: "暂停所有任务需要本轮的用户原话。" };
								pauseChat({ chatId: chat.id });
								return { status: "completed", value: { state: "pause_requested", chatId: chat.id } };
							}
							if (args.action === "resume" && args.checkpointId) {
								const offered = rollingTasks.find(item => item.checkpointId === args.checkpointId && item.projectId === args.projectId);
								const latest = (await projectChats(chat.projectId)).find(item => item.id === chat.id);
								const owner = latest?.messages.find(m => m.id === offered?.messageId && !m.continuedBy);
								if (!latest || !offered || !owner)
									return { status: "expired", value: "原任务不在本轮可恢复的待办中。" };
								const actual = (await readRollingHandoffs({ chat: latest, projects: available })).find(item =>
									item.projectId === offered.projectId && item.checkpointId === offered.checkpointId);
								const resume = bindRollingHandoff(offered, actual, args, input);
								signal.throwIfAborted();
								const { projectId, taskId, checkpointId } = offered;
								if ([...controllers.current.values()].some(run => run.chatId === chat.id && run.sourceId === checkpointId))
									return { status: "waiting", value: { projectId, taskId, detail: "原任务已在执行。" } };
								// Reuse the original checkpoint. A long-running recovery must not hold
								// the main-agent tool response open or serialize the other projects.
								void recover({ chat: latest, message: owner, explicit: true, turnId: messageId, checkpointId, ...resume })
									.catch(error => { if (alive.current) setError(String(error)); });
								return { status: "completed", value: { projectId, taskId, checkpointId, state: "requested",
									detail: "已请求恢复「" + offered.projectName + "」，写入及交付以原任务后续回执为准。" } };
							}
							const ownerProject = typeof args.projectId === "string" ? args.projectId : undefined;
							const rows = await workerExecutions(ownerProject ? { projectId: ownerProject } : { chatId: chat.id });
							const requested = rows.find(run => run.id === args.executionId && (!run.projectId ||
								run.projectId === targetId || explicit.includes(run.projectId) ||
								run.projectId === args.recoveryProject && run.recoverable && run.chatIds.includes(chat.id)));
							if (!requested) return { status: "unresolved", value: "先定位可访问的剪辑执行。" };
							const current = currentWorkerExecutions(rows.filter(run =>
								run.projectId === requested.projectId && run.operationId === requested.operationId))[0];
							const row = args.action === "resume" || args.action === "supplement" || args.action === "stop"
								? current ?? requested : requested;
							if (args.action === "resume" || args.action === "supplement") {
								if (!row.live && row.kind === "edit" && row.projectId) {
									const original = (await projectChats(row.projectId)).find(c => c.id === row.chatIds[0]);
									const question = original?.id === chat.id && pendingEditWorkerQuestions(original).find(q =>
										q.projectId === row.projectId && q.operationId === row.operationId);
									if (question) return { status: "waiting", value: {
										...question, executionId: current?.id ?? row.id, operationId: row.operationId, handoffState: "waiting-user",
										code: "edit_question_pending", nextAction: "edit_video",
										detail: "剪辑会话已经结束并留下待答。沿用用户本轮原话和 questionId 交接原任务，无需重复确认。",
									} };
								}
							}
							const quote = typeof args.quote === "string" && args.quote.trim() && input.includes(args.quote) ? args.quote : input;
							if (args.action === "stop") {
								const requested = await stopWorkerExecution(row.id);
								return { status: requested ? "completed" : "waiting", value: { executionId: row.id,
									state: requested ? "stop_requested" : row.state } };
							}
							if (args.action === "close") {
								const closed = await closeWorkerExecution(row.id, row.projectId, chat.id);
								return { status: closed ? "completed" : "waiting", value: { executionId: row.id, closed } };
							}
							if (args.action === "supplement") {
								const reply = await supplementWorker(row.id, { id: messageId + "/" + row.id, chatId: chat.id,
									messageId, text: quote, scope: typeof args.scope === "string" && args.scope.trim() ? args.scope : "当前任务", state: "recorded" },
									typeof args.toolCallId === "string" ? args.toolCallId : undefined);
								const state = reply?.state;
								return { status: state === "delivered" || state === "applied" ? "completed" : "waiting", value: {
									executionId: row.id, message: reply, handoffState: state ?? "waiting",
									detail: state === "recorded" ? "补充信息已记录，尚未送达剪辑 Agent，也未启动新的剪辑执行。" :
										state === "delivered" ? "剪辑 Agent 已收到补充，等待处理回执。" :
										state === "applied" ? "补充信息已应用到原任务。" : "未能登记这条补充信息。",
								} };
							}
							if (args.action !== "resume" || !(row.recoverable || row.closed) || row.live)
								return { status: "waiting", value: { executionId: row.id, state: row.state,
									handoffState: "waiting", detail: "此执行当前不可重新启动。" } };
							if (row.kind === "edit") {
								const waiting = (detail: string) => ({ status: "waiting" as const, value: { executionId: row.id, handoffState: "waiting", detail } });
								const projectId = row.projectId;
								if (!projectId || !navigator.locks) return waiting("无法核对原剪辑项目或执行状态。");
								return navigator.locks.request("ad-edit-recovery:" + row.operationId, { ifAvailable: true }, async lock => {
									if (!lock) return waiting("原剪辑执行正在核对。");
									const related = (await workerExecutions({ projectId })).filter(run => run.operationId === row.operationId);
									const originalRun = related.find(run => run.id === row.id);
									const later = originalRun && related.find(run => run.id !== originalRun.id &&
										(run.live || (run.startedAt ?? run.updatedAt) > (originalRun.startedAt ?? originalRun.updatedAt)));
									if (!originalRun || originalRun.live || !(originalRun.recoverable || originalRun.closed) || later)
										return waiting(later ? "该任务已有后续执行，请核对后续执行的状态。" : "原剪辑执行当前不可恢复。");
									const original = (await projectChats(projectId)).find(c => c.id === originalRun.chatIds[0]);
									const originalRow = original?.messages.findLast(m => m.role === "assistant" && m.projectId === projectId &&
										m.sourceMessageId === originalRun.operationId && !m.continuedBy);
									const selected = originalRow?.queryTask;
									if (!original || !originalRow || selected?.task.handoffAction !== "edit_video")
										return waiting("未取得原剪辑任务的绑定和授权。");
									const dispatchLock = "ad-query-dispatch:" + selected.parentId;
									if ((await navigator.locks.query()).held?.some(item => item.name === dispatchLock))
										return waiting("原聊天还在接收本次执行的回执。");
									const check = await EditorCore.withProject(editor, projectId, scopedEditor => reconcileEditWorker({
										worker: originalRun, chatId: original.id, taskId: selected.task.editTaskId, turn: originalRow.projectTurn,
										editor: scopedEditor, signal,
									})).catch(() => undefined);
									if (!check) return waiting("暂未读回原剪辑执行的保存状态。");
									if (check.state !== "restart") {
										const detail = {
											"unknown-write": "原调整的写入仍待核对。",
											"saved": "已读回原调整保存的版本。",
											"saved-prefix": "已读回原调整保存的版本。其余步骤仍待核实。",
											"target-changed": "无法确认原稿件和工作轨仍是调整时的版本，请先重新核对修改目标。",
											"startup-unknown": "原剪辑会话尚未确认结束，请稍后核对。",
											"unavailable": "无法核对原项目和任务的唯一归属。",
										}[check.state];
										const delivery = check.deliveries.at(-1);
										const done = check.state === "saved";
										if (delivery) {
											await save({ chat: original, edit: saved => ({ ...saved, messages: saved.messages.map(item =>
												item.id === originalRow.id && item.queryTask && item.queryTask.receipt?.state !== "succeeded"
													? { ...item, state: "done", semanticCard: delivery,
														text: detail + " 已核对 " + check.deliveries.map(d => "V" + d.number).join("、") + "。",
														queryTask: { ...item.queryTask, receipt: done
															? { state: "succeeded", result: { delivery } } : { state: "waiting" } } } : item),
											}) });
										}
										await linkWorkerRecovery(row.id, chat.id, done);
										return { status: done ? "completed" : "waiting", value: { executionId: row.id,
											handoffState: done ? "saved" : "waiting", detail, delivery, savedVersions: check.deliveries } };
									}
									if (!check.baseline) return waiting("无法确认恢复所需的目标版本。");
									const resumed = await save({ chat: original, edit: saved => ({ ...saved,
										messages: saved.messages.map(item => item.id === originalRow.id && item.queryTask &&
											item.queryTask.receipt?.state !== "succeeded"
											? { ...item, state: "done", queryTask: { ...item.queryTask, receipt: undefined, issued: false,
												task: { ...item.queryTask.task, editAccess: originalRow.projectTurn?.access ?? item.queryTask.task.editAccess,
													editRecoveryBaseline: check.baseline } } } : item),
									}) });
									await dispatchQueryTasks(resumed, selected.parentId, signal, false, selected.task.query_task_id);
									const resumedRuns = await workerExecutions({ projectId });
									const replacement = resumedRuns.find(run => run.operationId === row.operationId && !related.some(prior => prior.id === run.id));
									if (replacement) await linkWorkerRecovery(replacement.id, chat.id, false);
									await linkWorkerRecovery(row.id, chat.id, Boolean(replacement));
									const actual = (await projectChats(original.projectId)).find(item => item.id === original.id)?.messages.find(item => item.id === originalRow.id);
									const receipt = actual?.queryTask?.receipt;
									const handoffState = receipt?.state === "succeeded" ? receipt.result?.delivery ? "saved" : "completed" :
										actual?.state === "stopped" ? "interrupted" :
										receipt?.state === "failed" || receipt?.state === "blocked" || actual?.state === "error" ? "failed" :
										actual?.projectTurn?.clarification ? "waiting-user" : "waiting";
									return { status: receipt?.state === "succeeded" ? "completed" : "waiting", value: {
										executionId: replacement?.id ?? row.id, handoffState, result: actual?.text, receipt, delivery: receipt?.result?.delivery } };
								});
							}
							const possibleChats = row.projectId ? await projectChats(row.projectId) : [chat];
							const original = possibleChats.find(c => c.id === row.chatIds[0]);
							const originalRow = original?.messages.findLast(m => m.role === "assistant" && m.projectId === (row.projectId ?? "") &&
								m.sourceMessageId === row.operationId && !m.continuedBy);
							if (!original || !originalRow)
								return { status: "waiting", value: { executionId: row.id, detail: "未取得原聊天的任务记录。" } };
							if (row.kind === "production") {
								const crossChatProject = original.id !== chat.id ? row.projectId : undefined;
								const knownExecutions = crossChatProject && new Set((ownerProject === crossChatProject
									? rows : await workerExecutions({ projectId: crossChatProject })).map(run => run.id));
								const actual = await recover({ chat: original, message: originalRow, explicit: true, turnId: messageId });
								if (actual) {
									if (crossChatProject && knownExecutions) {
										const replacements = (await workerExecutions({ projectId: crossChatProject })).filter(run =>
											run.kind === "production" && run.taskId === row.taskId && run.operationId === row.operationId &&
											run.chatIds[0] === original.id && !knownExecutions.has(run.id));
										if (replacements.length === 1) await linkWorkerRecovery(replacements[0].id, chat.id, false);
									}
									await linkWorkerRecovery(row.id, chat.id);
								}
								return { status: actual ? "completed" : "waiting", value: { executionId: row.id, result: actual?.text,
									delivery: actual?.semanticCard, detail: actual ? undefined : "未取得原操作的恢复回执。" } };
							}
							const card = originalRow.semanticCard ?? originalRow.projectTurn?.semanticCard;
							if (card && row.projectId) {
								const delivery = { projectId: row.projectId, ...card };
								await verifiedDelivery(delivery);
								await linkWorkerRecovery(row.id, chat.id);
								return { status: "completed", value: { executionId: row.id, delivery, detail: "读回了原调整已保存的版本。" } };
							}
							if (!originalRow.queryTask)
								return { status: "waiting", value: { executionId: row.id, detail: "原写入结果仍待核对，不能直接重新执行。" } };
							const selected = originalRow.queryTask;
							const resumed = await save({ chat: original, edit: saved => ({ ...saved,
								messages: saved.messages.map(item => item.id === originalRow.id && item.queryTask
									? { ...item, state: "done", queryTask: { ...item.queryTask, receipt: undefined, issued: false } } : item),
							}) });
							await dispatchQueryTasks(resumed, selected.parentId, signal, false, selected.task.query_task_id);
							const actual = (await projectChats(original.projectId)).find(item => item.id === original.id)?.messages.find(item => item.id === originalRow.id);
							if (actual?.queryTask?.receipt) await linkWorkerRecovery(row.id, chat.id);
							return { status: actual?.queryTask?.receipt ? "completed" : "waiting", value: { executionId: row.id,
								result: actual?.text, receipt: actual?.queryTask?.receipt } };
						},
						proposalId: previous.findLast(m => m.semanticProposal || m.semanticCard)?.semanticProposal,
						status: detail => reportStatus(pendingId, detail), handoff, persist: async projectTurn => {
							await save({ chat, edit: c => ({ ...c, messages: c.messages.map(m => m.id === pendingId ?
								{ ...m, projectId: targetId, productionId: production?.id, projectTurn } : m) }) });
						} });
					return save({ chat, edit: c => {
						const steps = result.projectTurn.handoffBindings ?? [];
						const handoff = new Set(steps.map(r => r.projectId)).size === 1 ? steps.at(-1) : undefined;
						const discussed = handoff?.projectId || targetId;
						const owner = handoff?.productionId ?? production?.id;
						const taskId = handoff?.productionId ? handoff.taskId : handoff?.taskId ?? result.projectTurn.taskId;
						return { ...c, ...(discussed && (handoff || explicit.includes(discussed) || discussed === c.discussionProjectId) && {
							discussionProjectId:discussed, discussions:{ ...c.discussions, [discussed]:{sourceMessageId:messageId,productionId:owner,taskId} },
						}), messages: c.messages.map(m => m.id === pendingId ?
							{ ...m, ...result, projectId: discussed, state: "done", productionId:owner } :
							m.id === messageId ? { ...m, projectId: discussed, productionId:owner } : m) };
					} });
				});
				if (completed.messages.some(m => m.queryTask?.parentId === messageId && !m.queryTask.receipt))
					await dispatchQueryTasks(completed, messageId, signal).catch(err => {
						if (alive.current && !signal.aborted) setError(String(err));
					});
			};
			if (path === "project-confirmation") {
				await runAgentTurn();
				return;
			}
			const requestStage = async (stage: RequestStage, body: object) => {
				const label = stage === "query-rewrite" ? "改写请求" : "识别任务";
				reportStatus(pendingId, "正在" + label + "…");
				try {
					const response = await fetch("/api/ad-runtime/" + stage, {
						method: "POST", headers: await aiRequestHeaders(signal), body: JSON.stringify(body), signal,
					});
					const raw = await response.json();
					if (!response.ok) throw new Error(raw.error || "模型服务暂不可用。");
					return raw;
				} catch (cause) {
					signal.throwIfAborted();
					throw new Error(label + "失败，已保留原请求。请重试。" + (cause instanceof Error ? cause.message : ""));
				}
			};
			const base = confirmingEdit ? undefined : boundWait;
			if (path === "understand") {
				const previous = latestReply?.queryTurn;
				const previousIntent = previous?.intent ?? latestReply?.intentRecognition;
				const ambiguity = previous?.result?.clarification_question ?? previousIntent?.clarification_question;
				// A tentative question from N0 may already have been resolved by the main agent.
				const question = latestReply?.projectTurn ? latestReply.projectTurn.clarification?.question : ambiguity;
				const clarification = previous && ambiguity && question ? previous : undefined;
				const prior = chat.messages.findLast((item) => item.role === "assistant" && item.state === "done" &&
					item.projectId && (item.semanticTaskId || item.taskId || item.productionId));
				const priorProject = available.find((project) => project.id === prior?.projectId);
				const activeProject = available.find((project) => project.id === selectedId);
				const openProject = available.find((project) => project.id === projectId);
				const pending = base?.slot && chat.messages.findLast((item) => item.role === "assistant" &&
					item.state === "done" && item.runId === base.runId && item.waitingSlot?.field === base.slot?.field);
				const query = clarification ? resumeQuery(clarification.input.query, input) : input;
				const replyOffset = query.length - input.length;
				const draftReferences = [
					...(clarification?.input.business_context.project_references ?? []),
					...projectReferencesInText(input, draftReferencesForInput).map((ref) => ({
						...ref, start: ref.start + replyOffset, end: ref.end + replyOffset,
					})),
				];
				const checkpoints = await conversationCheckpoints(chat, available);
				const manuscriptRefs = [...new Set(chat.messages.flatMap(m => m.manuscriptRef ? [m.manuscriptRef] : []))];
				const manuscripts = await Promise.all(manuscriptRefs.map(async ref => {
					const row = chat.messages.find(m => m.manuscriptRef === ref)!;
					const draft = await readManuscript({projectId:row.projectId,chatId:chat.id}, `operation/${ref}`);
					return draft ? [manuscriptSource(draft)] : [];
				}));
				const rewriteInput: QueryRewriteInput = {
					query,
					conversation_history: clarification?.input.conversation_history ?? recentQueryTurns(chat.messages),
					business_context: {
						source_message_id: messageId, manuscripts: manuscripts.flat(), shown_question_id: shownQuestion?.id, pending_tasks: checkpoints,
						current_project: activeProject && {
							projectId: activeProject.id, projectName: activeProject.name,
							taskId: currentProduction?.taskId ?? chat.bindings[selectedId]?.draftId,
							productionId: currentProduction?.id,
						},
						open_project: openProject && { projectId: openProject.id, projectName: openProject.name },
						previous_task: prior && priorProject && {
							projectId: priorProject.id, projectName: priorProject.name, taskId: prior.semanticTaskId ?? prior.taskId,
							productionId: prior.productionId, version: prior.semanticCard?.number ?? prior.versionNumber,
							request: chat.messages.find((item) => item.id === prior.sourceMessageId)?.text.slice(0, 22000),
						},
						pending_question: clarification && question ? {
							question: question.slice(0, 2000),
							field: previousIntent?.status === "needs_clarification" ? "intent" : "query_rewrite",
						} : pending?.text.trim() && base?.slot ? {
							question: pending.text.slice(0, 2000), field: base.slot.field,
							request: base.slot.request, choices: base.slot.choices ?? base.choices,
						} : undefined,
					},
				};
				const trusted = verifiedProjectReferences(rewriteInput.query, draftReferences, available);
				if (draftReferences.length !== trusted.length)
					throw new Error("引用的项目已不可用，请重新选择项目。");
				rewriteInput.business_context.project_references = trusted;
				bindAiOperation({ signal, operationId: messageId });
				bindModelLog(signal, { projectId: selectedId, runId: messageId });
				await save({ chat, edit: (saved) => ({
					...saved, messages: saved.messages.map((item) => item.id === pendingId
						? { ...item, queryTurn: { input: rewriteInput } } : item),
				}) });
				if (!remote) setText("");
				const understanding = await understandRequest(rewriteInput, signal, requestStage, async result => {
					await save({ chat, edit: (saved) => ({
						...saved, messages: saved.messages.map((item) => item.id === pendingId
							? { ...item, queryTurn: { input: rewriteInput, result } }
							: item),
					}) });
				});
				if (understanding.intent) {
					// Store the read-only prediction separately from the dispatch ledger.
					await save({ chat, edit: (saved) => ({
						...saved, messages: saved.messages.map((item) => item.id === pendingId && item.queryTurn
							? { ...item, queryTurn: { ...item.queryTurn, intent: understanding.intent } } : item),
					}) });
				}
				await runAgentTurn(understanding);
				return;
			}
			const effectiveInput = dispatch?.task.rewritten_request ?? input;
			const originalQuery = input;
			const slotReply = base?.slot && (delegatedAnswer?.slot ?? resumesSlot(base.slot, input));
			const chosenSlot = typeof slotReply === "object" ? slotReply : undefined;
			const selectedIntent = chosenSlot && base?.slot?.intentChoices?.[Number(chosenSlot.id)];
			const chosenIntent = selectedIntent && isIntent(selectedIntent.intent) ? selectedIntent : undefined;
			const storedIntent = slotReply ? base?.slot?.intentRecognition : undefined;
			const resumedProjectIntent = storedIntent?.status === "recognized" &&
				storedIntent.intents.every(({ intent }) => isIntent(intent)) ? storedIntent : undefined;
			const originalRequest = productionRequest(chosenIntent?.user_request ?? input);
			const priorRequest = chosenIntent?.intent === "script_generate"
				? productionRequest(base?.slot?.request ?? "")
				: undefined;
			const requestText = chosenIntent && priorRequest?.copy !== undefined && originalRequest.copy === undefined
				? chosenIntent.user_request + "\n文案：" + priorRequest.copy
				: chosenIntent?.user_request ?? effectiveInput;
			const copyReply = base?.slot?.field === "copy" && suppliedCopyReply(input) !== undefined;
			const selectedReply = choice || chosenSlot;
			const rule = selectedReply || dispatched ? undefined
				: recognizeIntentByRules(effectiveInput, available, originalQuery);
			const directReply =
				selectedReply || (slotReply && typeof slotReply !== "boolean") ||
				(copyReply && !originalRequest.instruction.trim()) ||
				(base?.slot?.field === "copy" && declinedCopy(input));
			let intentRecognition: IntentRecognition | undefined = confirmingEdit ? recognizedIntent("script_adjust", input) :
				dispatch ? recognizedIntent(dispatch.task.intent, input, effectiveInput) :
				chosenIntent ? recognizedIntent(chosenIntent.intent, chosenIntent.user_request) :
				resumedProjectIntent ?? rule ?? (directReply ? recognizedIntent("fallback", input) : undefined);
			if (!intentRecognition) {
				const result = await requestStage("intent", {
					original_query: originalQuery, rewritten_query: effectiveInput, business_context: {},
				});
				intentRecognition = parseIntentRecognition(result, originalQuery);
			}
			const tasks = intentRecognition.intents;
			const [primary, subsequent] = tasks;
			intent = primary?.intent ?? "fallback";
			const plan = intentPlan(intentRecognition);
			const scopedTasks = plan?.status === "recognized" && !dispatched && !choice && !chosenIntent && !resumedProjectIntent && !directReply
				? planIntentDispatch({ plan, originalQuery, projectReferences: [],
					projects: available, currentProjectId: selectedId }) : undefined;
			if (plan && scopedTasks && (scopedTasks.length > 1 || plan.relations.length || scopedTasks[0]?.continuation)) {
				const items = scopedTasks.map((task): ChatMessage => {
					const sourceId = crypto.randomUUID();
					return {
						id: crypto.randomUUID(), sourceMessageId: sourceId, runId: sourceId, role: "assistant",
						projectId: task.project?.id ?? selectedId, projectName: task.project?.name,
						intent: task.intent, text: "待执行", state: "done",
						queryTask: { parentId: messageId, task },
					};
				});
				const registered = await save({ chat, edit: (saved) => ({
					...saved, messages: [...saved.messages.map((item) =>
						item.id === messageId || item.id === pendingId ? { ...item, intentRecognition } : item), ...items],
					projectIds: [...new Set([...saved.projectIds, ...items.map(({ projectId }) => projectId)])],
				}) });
				await dispatchQueryTasks(registered, messageId, signal);
				return;
			}
			const executable = dispatched || !chosenIntent
				? plan?.tasks.find(({ query_task_id }) => query_task_id === plan.execution_order[0]) : undefined;
			const rewrittenRequest = dispatched?.visualCondition?.editMessage ?? executable?.rewritten_request ?? requestText;
			const sourceRequest = dispatch?.task.handoffKey && intent === "script_generate" && parentMessage &&
				productionRequest(parentMessage.text).copy !== undefined ? parentMessage.text : dispatch?.task.user_request ?? chosenIntent?.user_request ??
				(tasks.length === 1 ? originalQuery : executable?.user_request ?? primary?.user_request ?? input);
			const executionText = intent === "script_generate"
				? preserveSuppliedManuscript(rewrittenRequest, sourceRequest)
				: ["project_rename", "project_delete", "asset_delete", "copy_generate", "copy_adjust"].includes(intent) ? sourceRequest : rewrittenRequest;
			let previewOnly = asksForPreview(input, (dispatch?.task ?? executable)?.execution_constraints);
			const reading = readIntent((resumedProjectIntent && base?.slot?.request) || executionText);
			if (reading.intent === intent) facts = reading.facts;
			const createsProject = intent === "project_create";
			const followsProject = createsProject && tasks.length === 2 && subsequent?.intent === "script_generate";
			if (createsProject) {
				facts.projectName ??= nameForNewProject(executionText);
				facts.rest = followsProject ? subsequent?.user_request : undefined;
			}
			const generates = productionIntent(effectiveInput, intentRecognition);
			const batch = tasks.length > 1 && !followsProject && !choice && !chosenIntent && !images.length
				? planPiProjectBatch({ message: originalQuery, intents: tasks, projects: available }) : undefined;
			if (batch?.kind === "batch") {
				const items: ChatMessage[] = batch.tasks.map((entry) => {
					const sourceId = crypto.randomUUID();
					return {
						id: crypto.randomUUID(), sourceMessageId: sourceId,
						runId: sourceId, role: "assistant", projectId: entry.projectId,
						projectName: entry.projectName, intent: entry.intent, text: "", state: "running",
						productionId: entry.intent === "script_generate" ? sourceId : undefined,
						projectBatch: { message: entry.message, order: entry.ordinal, parent: messageId, intent: entry.intent },
					};
				});
				await save({ chat, edit: (saved) => ({
					...saved,
					projectIds: [...new Set([...saved.projectIds, ...items.map(({ projectId }) => projectId)])],
					bindings: { ...Object.fromEntries(items.map(({ projectId }) => [projectId, { projectId }])), ...saved.bindings },
					productions: {
						...saved.productions,
						...Object.fromEntries(items.filter((item) => item.productionId).map((item) => [item.productionId!, {
							id: item.productionId!, originProjectId: selectedId, projectId: item.projectId, targetProjectId: item.projectId,
							sourceMessageId: item.sourceMessageId!, request: item.projectBatch!.message,
							copy: productionRequest(item.projectBatch!.message).copy, messages: [messageId], lastTurn: item.sourceMessageId!,
						}])),
					},
					messages: [
						...saved.messages.map((entry) => entry.id === pendingId ? {
							...entry, state: "done" as const, text: "已按原话登记各项目的任务。",
						} : entry),
						...items,
					],
				}) });
				if (!remote) setText("");
				await Promise.all(items.map(async item => {
					if (runner.signal.aborted) {
						await saveBatchTurn({ chat, item, stopped: true, detail: "此子任务尚未开始，可在目标项目继续。" });
						return;
					}
					const child = new AbortController();
					controllers.current.set(item.id, {
						chatId: chat.id, sourceId: item.sourceMessageId!, controller: child, productionId: item.productionId,
					});
					reportStatus(item.id, "");
					const signal = AbortSignal.any([runner.signal, child.signal]);
					try {
						const result = await navigator.locks.request("ad-chat-turn:" + item.sourceMessageId, () =>
							sendBatchTurn({ chat, item, signal }));
						await saveBatchTurn({ chat, item, result });
					} catch (error) {
						await saveBatchTurn({ chat, item, stopped: signal.aborted,
							detail: signal.aborted ? "已停止此项目任务，可继续原操作。" :
								error instanceof Error ? error.message : "项目任务执行失败。" });
					} finally {
						finishRun(item.id);
					}
				}));
				return;
			}
			if (!dispatched && !choice && !chosenIntent && !confirmingEdit &&
				(intentRecognition.status === "needs_clarification" || tasks.length > 1 && !followsProject)) {
				await runAgentTurn();
				return;
			}
			let immediate: Reply | undefined = dispatched?.preserveOriginal ? { text: "未找到符合要求的特写，已保留原镜头。" }
				: previewOnly && (intent === "project_create" || intent === "script_generate")
					? { text: "待确认的方案为「" + executionText + "」。" } : undefined;
			if (intentRecognition.status === "needs_clarification")
				immediate = {
					text: intentRecognition.clarification_question,
					waitingSlot: { field: "intent", request: input },
				};
			else if (tasks.length > 1 && !followsProject)
				immediate = {
					text: "已识别到多项请求。请选择本轮先处理哪一项。",
					waitingSlot: {
						field: "intent",
						request: input,
						intentChoices: tasks,
						choices: tasks.map((task, index) => ({ id: String(index), label: task.user_request })),
					},
				};
			else if (intent === "fallback" && isProjectNavigationOnly(requestText, available))
				immediate = { text: "请在工作台的项目选择器中切换项目。" };

			let slot = base?.slot;
			if (!slot && base?.brief) {
				const brief = base.brief;
				const field =
					brief.awaitingCopy || brief.awaitingGoal
						? "copy"
						: !brief.productId
							? "product"
							: !brief.skuId
								? "sku"
								: "focus";
				let choices = base.choices;
				if (!choices && (field === "product" || field === "sku")) {
					const library = await fetchCatalog({ projectId: selectedId });
					const items =
						field === "sku"
							? library.products.find((p) => p.id === brief.productId)?.skus
							: library.products.filter(
									(p) => !p.status || p.status === "active",
								);
					choices = items?.map(({ id, name }) => ({ id, label: name }));
				}
				slot = { field, request: brief.query, choices };
			}
			// An independent request takes priority over an older pending question.
			const candidate = delegatedAnswer?.slot ?? (
				!immediate && (!createsProject || resumedProjectIntent) && !chosenIntent &&
				slot &&
				(resumedProjectIntent ? chosenSlot ?? slotReply :
				 chosenSlot && slot.choices?.some((c) => c.id === chosenSlot.id)
					? chosenSlot
					: !generates && intent !== "script_adjust" && (copyReply || resumesSlot(slot, input))));
			const scopedTask = scopedTasks?.[0];
			const scope = !immediate && !choice && !candidate && !createsProject && !dispatched
				? scopedTask?.projectChoices ?? (scopedTask?.project ? [scopedTask.project] : namedProjects(executionText, available))
				: [];
			if (scopedTask?.unavailableProjectId)
				immediate = { text: "该任务引用的项目已不可用，请重新选择项目。" };
			else if (scopedTask?.projectChoices && !scopedTask.projectChoices.length)
				immediate = { text: "无法核实原话中的项目，请指定项目。", waitingSlot: { field: "project", request: sourceRequest, choices: available.map(({ id, name }) => ({ id, label: name })), intentRecognition } };
			if (choice && base?.project) {
				runId = base.runId;
				intent = "script_adjust";
				intentRecognition = recognizedIntent(intent, base.project.source.text);
			}
			let message = intent === "script_adjust" && !dispatched?.visualCondition ? sourceRequest : executionText;
			let requestedVersion = dispatch?.task.requestedVersion ?? scopedTask?.requestedVersion;
			let isNewProject = false;
			let createdId: string | undefined;
			let chosenDraft: string | undefined;
			if (candidate && slot && base) {
				runId = base.runId;
				const pendingTask = chat.messages.find((item) => item.queryTask && item.runId === runId)?.queryTask?.task;
				previewOnly ||= asksForPreview(slot.request, pendingTask?.execution_constraints);
				requestedVersion ??= pendingTask?.requestedVersion;
				if (!resumedProjectIntent) {
					const { field, request } = slot;
					const previous = chat.messages.findLast((item) => item.role === "assistant" &&
						item.projectId === selectedId && item.runId === runId && item.waitingSlot?.field === field);
					const inherited = previous?.intentRecognition;
					if (inherited?.status === "recognized" && inherited.intents.every(({ intent }) => isIntent(intent))) {
						intentRecognition = inherited;
						intent = inherited.intents[0].intent;
					} else {
						intent = base.brief?.semanticCut ? "script_generate" : classifyConversation(request);
						intentRecognition = recognizedIntent(intent, request);
					}
				}
				if (slot.field === "project" && typeof candidate !== "boolean") {
					targetId = candidate.id;
					message = slot.request;
				} else if (
					slot.field === "storyboard" &&
					typeof candidate !== "boolean"
				) {
					chosenDraft = candidate.id;
					message = slot.request;
					if (requestsCurrentCut(slot.request)) {
						immediate = { taskId: candidate.id, text: "旧分镜只用于历史回读。请提供采用稿开始文案直剪。" };
					}
				} else if (slot.field === "projectName") {
					isNewProject = true;
					intent = "project_create";
					message = slot.request;
				} else if (slot.field === "historyShot" && slot.historyChoice && typeof candidate !== "boolean") {
					const saved = slot.historyChoice;
					const draft = (await loadTasks(targetId)).find((t) => t.id === saved.taskId);
					if (draft?.revision !== saved.revision)
						immediate = { text: "目标草稿已更新，请重新指定要修改的镜头。" };
					else {
						chosenDraft = draft.id;
						const from = saved.side === "source" ? candidate.label : saved.source;
						const to = saved.side === "target" ? candidate.label : saved.target;
						message = "用V" + saved.version + "的" + from + "替换当前稿的" + to;
					}
				} else if (slot.field === "shot" && typeof candidate !== "boolean") {
					const linked = slot.shotChoiceBase?.taskId ?? chat.bindings[targetId]?.draftId;
					const task = (await loadTasks(targetId)).find((t) => t.id === linked);
					const index =
						task?.shots.findIndex((shot) => shot.id === candidate.id) ?? -1;
					if (slot.shotChoiceBase && task?.revision !== slot.shotChoiceBase.revision)
						immediate = { text: "待选目标的草稿已更新，请核对最新镜头后重试。" };
					else if (index < 0)
						immediate = { text: "原目标镜头已移除，请重新指定镜头。" };
					else message = "第 " + (index + 1) + " 镜，" + slot.request;
				} else if (slot.field === "semanticTarget" && typeof candidate !== "boolean") {
					message = slot.request;
				} else if (!base.brief && typeof candidate !== "boolean") {
					message = slot.request + "，指定" + candidate.label;
				} else if (slot.modelField && typeof candidate === "boolean") {
					message = slot.request + "\n补充" + slot.modelField + "：" + input;
				}
			} else if (scope.length === 1) targetId = scope[0].id;
			else if (scope.length > 1)
				immediate = {
					text: "请选择本次要处理的项目。",
					waitingSlot: {
						field: "project",
						request: input,
						choices: scope.map((p) => ({
							id: p.id,
							label: p.name + "（" + p.id + "）",
						})),
					},
				};
			else if (!immediate && !choice && intent === "project_create") {
				isNewProject = true;
			}
			targetName = available.find((p) => p.id === targetId)?.name ?? targetId;
			const isProductionRequest = !immediate && (generates || intent === "script_generate");
			const parsed = semanticCutRequest(executionText);
			const onlyCopy = parsed.copy !== undefined && !parsed.instruction.trim();
			let videoId: string | undefined;
			const productions = Object.values(chat.productions ?? {});
			const siblings = dispatched?.chat.messages.filter(m => m.queryTask?.parentId === dispatch?.parentId &&
				m.queryTask?.task.intent === "script_generate" && !m.queryTask.task.continuation) ?? [];
			const explicitIndependent = requestsSeparateVideo(parsed.instruction) || /另(?:做|剪|出)|独立视频/u.test(parsed.instruction);
			if (isProductionRequest && !isNewProject && !candidate && !dispatch?.task.productionId &&
				(siblings.length > 1 || explicitIndependent || !productions.some(p => productionTarget(p) === targetId))) {
				const scoped = dispatch?.task ?? scopedTask;
				const explicit = scoped?.implicitProject ? undefined : scoped?.project?.id ?? scope[0]?.id;
				const allocation = await allocateVideoProject({ editor, chatId: chat.id, sourceMessageId: dispatch?.parentId ?? messageId,
					itemId: scoped?.query_task_id ?? runId, currentProjectId: targetId,
					usePreparedTracks: siblings.length < 2 && /(?:沿用|保留|使用|复用)(?:项目中|当前|已有|现有|原有|全部|原|的)*?(?:配音|字幕|音轨|旁白)/u.test(parsed.instruction),
					explicitProjectId: explicit, allowCurrent: siblings.length < 2 || siblings[0].id === pendingId, signal });
				targetId = allocation.projectId;
				targetName = allocation.projectName;
				videoId = allocation.videoId;
				useProjectTabs.getState().open(targetId);
				if (!available.some(p => p.id === targetId)) await refreshProjects();
			}
			const linkedProduction = dispatch?.task.productionId ? chat.productions?.[dispatch.task.productionId] : chooseProduction({
				records: productions,
				selected: chat.discussions?.[targetId]?.productionId ?? chat.currentProductionId,
				projectId: targetId,
			});
			if (candidate && !resumedProjectIntent) {
				productionId = chooseProduction({
					records: productions,
					projectId: selectedId,
					pendingRunId: runId,
				})?.id;
			} else if (!immediate && (isProductionRequest || intent === "script_adjust")) {
				const fresh = dispatch?.task.handoffAction === "create_video" || Boolean(videoId) || isNewProject || requestsSeparateVideo(parsed.instruction);
				productionId = fresh ? runId : linkedProduction?.id ?? runId;
			}
			if (productionId && [...controllers.current.entries()].some(([id, live]) =>
				id !== pendingId && live.chatId === chat.id && live.productionId === productionId))
				throw new Error("这项制作任务仍在执行，请等待或停止该任务。");
			const liveRun = controllers.current.get(pendingId);
			if (liveRun) liveRun.productionId = productionId;
			const startsProduction = productionId && !chat.productions?.[productionId];
			await save({
				chat,
				edit: (c) => ({
					...c,
					...(videoId && targetId ? {
						projectIds: [...new Set([...c.projectIds, targetId])],
						bindings: { ...c.bindings, [targetId]: c.bindings[targetId] ?? { projectId: targetId } },
					} : {}),
					...(productionId ? {
						currentProductionId: productionId,
						productions: {
							...c.productions,
							[productionId]: {
								...(c.productions?.[productionId] ?? {
									id: productionId, videoId, originProjectId: selectedId || undefined,
									projectId: isNewProject ? undefined : targetId,
									targetProjectId: isNewProject ? undefined : targetId,
									sourceMessageId: messageId, request: input, copy: parsed.copy,
								}),
								lastTurn: messageId,
								...(dispatch?.task.adoptManuscript && { manuscriptSlot:{ ...dispatch.task.adoptManuscript,
									projectId:dispatch.task.manuscriptProjectId } }),
								messages: [...new Set([...(c.productions?.[productionId]?.messages ?? []), messageId])],
							},
						},
					} : {}),
					title: c.messages.length ? c.title : input.slice(0, 48),
					messages: c.messages.map((m) => (m.id === messageId || m.id === pendingId)
						? { ...m, productionId, projectId: targetId, projectName: targetName, runId, intent, intentRecognition }
						: m),
				}),
			});
			sent = true;
			if (!dispatched && !remote) {
				setText("");
			}
			setPreference({ key: pref + ":active", value: chat.id });
			signal.throwIfAborted();
			if (isNewProject && !immediate) {
				const created = await createChatProject({ editor, chatId: chat.id, currentProjectId: selectedId,
					sourceMessageId: dispatch?.parentId ?? messageId, itemId: dispatch?.task.query_task_id ?? runId,
					name: facts.projectName ?? (candidate ? nameForNewProject(input, true) : undefined), signal });
				targetId = created.projectId;
				createdId = targetId;
				const name = targetName = created.projectName;
				useProjectTabs.getState().open(targetId);
				await refreshProjects();
				// Bind the turn as soon as creation commits, even when drafting fails later.
				await save({
					chat,
					edit: (c) => ({
						...c,
						...(productionId && c.productions?.[productionId] ? {
							productions: { ...c.productions, [productionId]:
								{ ...c.productions[productionId], projectId: targetId, targetProjectId: targetId } },
						} : {}),
						selectedProjectId: c.selectedProjectId === selectedId ? targetId : c.selectedProjectId,
						projectIds: [...new Set([...c.projectIds, targetId])],
						bindings: {
							...c.bindings,
							...(candidate && c.bindings[selectedId]?.pending?.runId === runId
								? { [selectedId]: { ...c.bindings[selectedId], pending: undefined } }
								: {}),
							[targetId]: c.bindings[targetId] ?? { projectId: targetId },
						},
						messages: c.messages.map((m) => m.id === messageId || m.id === pendingId
							? { ...m, projectId: targetId, projectName: targetName }
							: m),
					}),
				});
				setPreference({ key: "opencut-ad-chat:" + targetId + ":active", value: chat.id });
				if (!facts.rest)
					immediate = { text: "已创建项目「" + name + "」。" };
			}
			const binding = chat.bindings[targetId];
			const resource = !immediate && !previewOnly ? await handleResourceIntent({
				intent, editor, projectId: targetId, runId, messageId, source: sourceRequest, signal,
				projectIds: (dispatch?.task ?? scopedTask)?.batchProjects?.map((p) => p.id),
				slot: candidate && slot?.resource ? slot : undefined, reply: candidate ? typeof candidate === "boolean" ? input : candidate.id : undefined,
			}) : undefined;
			let proposal: string | undefined;
			if (confirmingEdit) {
				const confirmations = new Set(chat.messages.filter(item => item.role === "user" && confirmsSemanticEdit(item.text)).map(item => item.id));
				proposal = chat.messages.findLast(item => item.projectId === targetId &&
					item.role === "assistant" && item.state === "done" && (item.intent === "script_adjust" || item.semanticProposal) &&
					(!item.productionId || item.productionId === productionId) &&
					(!item.sourceMessageId || !confirmations.has(item.sourceMessageId) || item.semanticCard))?.semanticProposal;
			}
			if (intent === "script_adjust" && !immediate) reportStatus(pendingId, "正在定位要调整的视频版本…");
			const continuationBrief = dispatch?.task.handoffAction === "set_manuscript" ? linkedProduction?.pending?.brief : undefined;
			const createGrant = dispatch?.task.handoffKey && dispatch.task.intent === "script_generate" && !dispatch.task.continuation && productionId &&
				parentMessage ? { chatId:chat.id,projectId:targetId,productionId,parentId:parentMessage.id,
					stepId:dispatch.task.query_task_id, request:dispatch.task.user_request, manuscriptText:dispatch.task.manuscriptText ??
						(dispatch.task.adoptManuscript?.messageId === "raw/" + parentMessage.id ? semanticCutRequest(parentMessage.text).copy : undefined),
					continuationInstruction:continuationBrief?.query } : undefined;
			const result: Reply =
				immediate ?? resource ??
				(await navigator.locks.request("ad-chat-turn:" + messageId, () => onSend({
					message,
					intentRecognition,
					sourceTurn: parentMessage && { id: parentMessage.id, text: parentMessage.text },
					responseConstraints: parentMessage?.intentRecognition?.response_constraints ??
						intentRecognition.response_constraints,
					previewOnly,
					visualCondition: dispatched?.visualCondition,
					requestedVersion,
					batchReadOnly: Boolean(dispatched && intent === "fallback" && /(?:当前|现在).{0,6}场景/u.test(message)),
					productionId,
					reportStatus: (detail) => reportStatus(pendingId, detail),
					projectProductions: productions.filter((record) => productionTarget(record) === targetId),
					shotReference: chat.messages.findLast((m) => m.role === "assistant" && m.state === "done" && m.projectId === targetId &&
						(!productionId || m.productionId === productionId || (!m.productionId && m.shotReference?.taskId === binding?.draftId)))?.shotReference,
					turns: chat.messages
						.filter((m) => m.state === "done" && m.projectId === targetId &&
							(!productionId || m.productionId === productionId))
						.map(({ role, text }) => ({ role, text })),
					targetProjectId: targetId,
					targetProjectName: targetName,
					runId,
					draftId:
						chosenDraft ??
						(startsProduction ? undefined : binding?.draftId) ?? productionId ??
						(targetId === chat.projectId ? chat.id : chat.id + ":" + targetId),
					signal,
					chatId: chat.id,
					messageId,
					choice,
					linkedTaskId: chosenDraft ?? (startsProduction ? undefined : binding?.draftId),
					images: images.map(({ dataUrl }) => ({ dataUrl })),
					pendingBrief: candidate && base?.brief ? base.brief :
						(createGrant || dispatched?.upstreamDelivery || dispatched?.manuscriptRef || dispatch?.task.adoptManuscript || dispatch?.task.memoryRefs?.length || dispatch?.task.productionSlots) ?
						{ ...continuationBrief, semanticCut:true, query:continuationBrief?.query ?? message,
							memoryRefs: dispatch?.task.memoryRefs, productionSlots: dispatch?.task.productionSlots, upstreamDelivery:dispatched?.upstreamDelivery, manuscriptRef:dispatched?.manuscriptRef,
							adoptManuscript:dispatch?.task.adoptManuscript,
							adoptManuscriptProjectIds:dispatch?.task.manuscriptProjectId ? [dispatch.task.manuscriptProjectId] : undefined,
							projectGenerationGrant:createGrant } : undefined,
					selectedSlot: candidate && typeof candidate !== "boolean" && slot ? { field: slot.field, id: candidate.id, semanticChoice: slot.semanticChoice } : undefined,
					semanticCards: chat.messages.flatMap((item) => item.projectId === targetId && item.semanticCard &&
						(intent !== "script_adjust" || !linkedProduction || item.productionId === linkedProduction.id ||
							item.semanticCard.taskId === linkedProduction.taskId) ? [item.semanticCard] : []),
					semanticProposal: proposal,
				}).catch((cause: unknown) => {
					if (dispatched?.visualCondition && cause instanceof SemanticPictureEditError && cause.code === "NO_CANDIDATE")
						return { text: "未找到符合要求的特写，换片条件未触发。", visualConditionMatched: false } satisfies Reply;
					throw cause;
				})));
			const exitsDeletedProject = Boolean(projectId && resource?.deletedProjectIds?.includes(projectId));
			// Deleting the open project unmounts this sidebar before its verified receipt is saved.
			if (!exitsDeletedProject) signal.throwIfAborted();
			if (!exitsDeletedProject && resource?.businessState === "succeeded" && (intent === "project_rename" || intent === "project_delete")) await refreshProjects();
			const draft = result.taskId
				? (await loadTasks(targetId)).find((item) => item.id === result.taskId)
				: undefined;
			const resolvedProductionId = productionId ?? (result.taskId && Object.values(chat.productions ?? {})
				.find((p) => p.projectId === targetId && p.draftId === result.taskId)?.id);
			const finishSlot =
				result.waitingSlot ??
				(result.pendingProject
					? {
							field: "multiProject" as const,
							request: result.pendingProject.source.text,
						}
					: undefined) ??
				(result.pendingBrief
					? { field: "copy" as const, request: result.pendingBrief.query }
					: undefined);
			const pending =
				finishSlot || result.pendingBrief
					? {
							runId,
							slot: finishSlot,
							project: result.pendingProject,
							brief: result.pendingBrief,
							choices: result.choices,
						}
					: undefined;
			const updated = await save({
				chat,
				edit: (c) => {
					const prior = c.bindings[targetId] ?? { projectId: targetId };
					const record = productionId ? c.productions?.[productionId] : undefined;
					const latest = !record || record.lastTurn === messageId;
					const independent =
						!candidate &&
						!choice &&
						(intent !== "fallback" ||
							/找.*素材|查找|查询|帮我导出|导出吗/.test(input));
					const activeSuspended = prior.suspended?.filter((p) => !candidate || p.runId !== runId);
					const suspended =
						prior.pending && prior.pending.slot?.field !== "intent" &&
						(independent || pending?.slot?.field === "intent")
							? [...(activeSuspended ?? []), prior.pending]
							: activeSuspended;
					const bindings = {
						...c.bindings,
						[targetId]: {
							...prior,
							draftId: (latest ? draft?.id : undefined) ?? prior.draftId,
							sceneId: draft?.sceneId ?? prior.sceneId,
							suspended,
							pending: !latest || (candidate && prior.pending && prior.pending.runId !== runId && !pending) ? prior.pending :
								pending ??
								(candidate || choice || independent || boundWait?.slot?.field === "intent"
									? undefined
									: prior.pending),
						},
					};
					if (candidate && selectedId !== targetId)
						bindings[selectedId] = {
							...bindings[selectedId],
							pending: undefined,
						};
					return {
						...c,
						...(productionId && parentMessage && c.discussionProjectId === (dispatch?.task.project?.id ?? targetId) &&
							c.discussions?.[c.discussionProjectId]?.sourceMessageId === parentMessage.id && {
							discussionProjectId:targetId,
							discussions:{ ...c.discussions, [targetId]:{sourceMessageId:parentMessage.id, productionId, taskId:result.semanticTaskId ?? record?.taskId} },
						}),
						...(record && latest ? {
							productions: { ...c.productions, [record.id]: {
								...record, pending, draftId: draft?.id ?? record.draftId, taskId: result.semanticTaskId ?? record.taskId,
								copy: record.copy ?? result.pendingBrief?.copy ?? draft?.adoptedCopy?.text,
							} },
						} : {}),
						bindings,
						...(resource?.deletedProjectIds?.includes(c.selectedProjectId) && {
							selectedProjectId: c.projectIds.find((id) => !resource!.deletedProjectIds!.includes(id) && available.some((p) => p.id === id)) ?? "",
							currentProductionId: undefined,
						}),
						projectIds: [...new Set([...c.projectIds, targetId, ...(exitsDeletedProject ? [""] : [])])],
						messages: c.messages.map((m) =>
							m.id === pendingId
								? {
										...m,
										...result,
										...(m.queryTask && { queryTask: { ...m.queryTask, receipt: replyReceipt(result, intent, createdId, dispatched?.outcomeConditions, targetId) } }),
										...(resolvedProductionId && { productionId: resolvedProductionId }),
										waitingSlot: finishSlot,
										state: result.semanticQueued ? "running" : "done",
										...(result.semanticQueued && { sourceMessageId: messageId }),
										projectId: targetId,
										projectName: targetName,
										runId,
										intent,
									}
								: m.id === messageId
									? {
											...m,
											...(resolvedProductionId && { productionId: resolvedProductionId }),
											projectId: targetId,
											projectName: targetName,
											runId,
											intent,
										}
								: (candidate || choice) && m.role === "assistant" && m.runId === runId && !m.continuedBy && (m.waitingSlot || m.pendingProject)
									? { ...m, continuedBy:pendingId, ...(m.queryTask && {
										queryTask: { ...m.queryTask, receipt: replyReceipt(result, intent, createdId, undefined, targetId) },
									}) }
									: m,
						),
					};
				},
			});
			if (exitsDeletedProject) {
				router.replace("/projects/chat?" + new URLSearchParams({ conversation: chat.id }));
				return;
			}
			const resumedTask = candidate ? updated.messages.find((item) => item.queryTask && item.runId === runId) : undefined;
			if (resumedTask?.queryTask && !dispatched)
				await dispatchQueryTasks(updated, resumedTask.queryTask.parentId, signal);
			if (!dispatched && (createdId || result.semanticQueued) && targetId !== projectId && controllers.current.size <= 1)
				await openTaskProject({ chatId: chat.id, targetId, automatic: true });
		} catch (e) {
			const stopped = signal.aborted;
			const detail = stopped
				? "已请求暂停本对话的任务。未确认的写入将在恢复时核对。"
				: e instanceof Error
					? e.message
					: "对话执行失败。";
			if (sent) {
				// Closing the editor can interrupt delivery after a durable write.
				// Keep that reply recoverable under its original user message.
				if (
					!alive.current &&
					((await readSemanticRun({ projectId: targetId, operationId: sourceMessageId }).catch(() => undefined)) ||
						(await readDraftCheckpoint(sourceMessageId).catch(() => undefined)) ||
						(await loadProjectQueue(sourceMessageId).catch(() => undefined)))
				)
					return;
				try {
					await save({
						chat,
						edit: (c) => ({
							...c,
							messages: c.messages.map((m) =>
								m.id === pendingId
								? { ...m, text: detail, state: stopped ? "stopped" : "error",
									...(m.queryTask && { queryTask: { ...m.queryTask, receipt: { state: "failed" as const } } }) }
									: m,
							),
						}),
					});
				} catch {
					if (alive.current)
						setError("对话结果未能保存，请检查浏览器可用空间。");
				}
			} else if (alive.current) setError(detail);
		} finally {
			finishRun(pendingId);
		}
	}
	async function dispatchQuestionDecision(chat: Chat, operationId: string) {
		await navigator.locks.request("ad-question-decision:" + operationId, {ifAvailable:true}, async lock => {
			if (!lock) return;
			const accepted = (await projectChats(chat.projectId)).find(c => c.id === chat.id);
			const ledger = accepted?.questionLedger;
			const decision = ledger?.decisions.find(d => d.operationId === operationId);
			if (!accepted || !ledger || !decision || !["accepted","issued","unknown"].includes(decision.status)) return;
			const {messageId} = decision;
			const question = ledger.questions.find(q => q.id === decision.questionId);
			const owner = accepted.messages.find(m => m.id === question?.messageId);
			const rawText = ledger.messages.find(m => m.id === messageId)?.text;
			if (!question || !owner || rawText === undefined) return;
			const scope = {projectId:question.projectId, operationId:question.sourceId};
			const settle = async (state: "applied"|"unknown"|"not-applied", detail: string, restoration?: {priorSkip?:unknown}) => {
				await save({chat:accepted, edit:saved => {
					const settled = settleChatDecision(saved, operationId, state, detail);
					if (!restoration || !decision.previousOperationId) return settled;
					return settleChatDecision(settled, decision.previousOperationId, restoration.priorSkip ? "applied" : "not-applied",
						restoration.priorSkip ? JSON.stringify(restoration.priorSkip) : "改口时已核对原工作轨，原跳过未写入。");
				}});
			};
			if (decision.status === "accepted") {
				let claimed = false;
				await save({chat:accepted, edit:saved => {
					const claim = claimChatDecision(saved, operationId);
					claimed = claim.claimed;
					return claim.chat;
				}});
				if (!claimed) return;
			} else {
				const run = await readSemanticRun(scope);
				if (!run || run.taskId !== question.taskId || run.chatId !== accepted.id) return;
				const restored = run.track?.skipRestorations?.find(r => r.userMessageId === messageId);
				const retracted = decision.type === "skip" && run.track?.skipRestorations?.find(r => r.originalMessageId === messageId);
				if (retracted) {
					await settle(retracted.priorSkip ? "applied" : "not-applied", retracted.priorSkip ? JSON.stringify(retracted.priorSkip) : "原跳过已撤回，工作轨确认未写入。");
					return;
				}
				const previous = decision.type === "undo-skip" ? restored :
					decision.type === "approve" && run.generationApproval?.eventId === messageId ? run.generationApproval :
					decision.type === "relax-duration" && run.durationReleaseMessageId === messageId ? {userMessageId: messageId} :
					decision.type === "retry" ? run.conversationTurns?.find(turn => turn.messageId === messageId) : undefined;
				const observed = readGapDecisionResult(run, question, decision);
				if (previous || observed?.status === "applied") {
					const result = accepted.messages.find(m => m.id === "result/" + operationId);
					if (decision.type === "update-segment" && (!result || result.state === "running")) {
						await recover({chat:accepted, message:owner, explicit:true, turnId:messageId, decisionOperationId:operationId});
					}
					await settle("applied", previous ? JSON.stringify(previous) : observed!.receipt, restored);
					if (owner.semanticWaiting && !owner.continuedBy && run.track?.verifiedVersion)
						await recover({chat:accepted, message:owner, explicit:true, turnId:messageId, decisionOperationId:operationId});
					return;
				}
				const original = question.gap;
				const gap = run.track?.gap;
				if (original && decision.type !== "undo-skip" && run.track?.decision?.userMessageId !== messageId &&
					!matchesGapReference(gap, original)) {
					await settle("not-applied", "原问题的制作位置或筛选条件已变化，未查到本次决定的回执。");
					return;
				}
			}
			if (decision.type === "skip" && ledger.decisions.some(d => d.type === "undo-skip" && d.previousOperationId === operationId &&
				["accepted","issued","unknown","applied"].includes(d.status))) return;
			const checkpoint = (await conversationCheckpoints(accepted, projects)).find(c => c.operationId === question.sourceId);
			const continuation: ContinuationTurn | undefined = checkpoint && {checkpoint, messageId, rawText, intent:"script_generate", action:"answer"};
			const gap = question.gap;
			const gapDecision: GapDecision | undefined = gap && (decision.type === "skip" || decision.type === "revise" || decision.type === "update-segment") ?
				{segmentId:gap.segmentId,targetId:gap.targetId,criteriaRevision:gap.criteriaRevision,queryId:gap.queryId,
					type:decision.type, userMessageId:messageId,text:decision.text,visual:decision.visual,
					acceptedImpact:decision.acceptImpact ? gap.impact : undefined} : undefined;
			const prior = accepted.questionLedger!.decisions.find(d => d.operationId === decision.previousOperationId);
			const undoSkip = decision.type === "undo-skip" && gap && prior ? {
				projectId:question.projectId, taskId:question.taskId, segmentId:gap.segmentId, criteriaRevision:gap.criteriaRevision,
				originalMessageId:prior.messageId, userMessageId:messageId
			} : undefined;
			const result = await recover({chat:accepted, message:owner, explicit:true, turnId:messageId, decisionOperationId:operationId, gapDecision, continuation, undoSkip,
				approvalEventId:decision.type === "approve" ? messageId : undefined, relaxDuration:decision.type === "relax-duration"});
			const run = await readSemanticRun(scope);
			if (undoSkip) {
				const restored = run?.track?.skipRestorations?.find(r => r.userMessageId === messageId);
				await settle(restored ? "applied" : "unknown", restored ? JSON.stringify(restored) : result?.text ?? "正在核对原跳过操作。", restored);
				return;
			}
			const observed = gapDecision && readGapDecisionResult(run, question, decision);
			if (gapDecision && observed) await settle(!result && observed.status === "not-applied" && matchesGapReference(run?.track?.gap, gapDecision)
				? "unknown" : observed.status, observed.receipt);
			else await settle(result ? "applied" : "unknown", result?.text ?? "正在核对原任务的操作结果。");
		});
	}

	async function recover({
		chat, message, explicit, approvalEventId, relaxDuration, gapDecision, continuation, undoSkip, adoptDraft,
		displayId, turnId, decisionOperationId, answer, restart, checkpointId, retryWrite, retryIntent,
	}: RetryPermission & {
		chat: Chat;
		message: ChatMessage;
		explicit: boolean;
		approvalEventId?: string;
		relaxDuration?: boolean;
		gapDecision?: GapDecision;
		continuation?: ContinuationTurn;
		undoSkip?: UndoSkip;
		adoptDraft?: AdoptTaskDraft;
		displayId?: string;
		turnId?: string;
		decisionOperationId?: string;
		checkpointId?: string;
		answer?: string;
		restart?: boolean;
	}): Promise<Reply | undefined> {
		const sourceId = checkpointId ?? message.sourceMessageId;
		if (!sourceId) return;
		const resumedRequest = explicit ? undefined : message.resumeRequest;
		const resumeContinuation = continuation ?? resumedRequest?.continuation;
		const resumeDraft = adoptDraft ?? resumedRequest?.adoptDraft;
		const resultId = displayId ?? (decisionOperationId ? "result/" + decisionOperationId : undefined) ??
			(message.state === "running" ? message.id : crypto.randomUUID());
		if (controllers.current.has(resultId) || (!decisionOperationId && message.productionId &&
			[...controllers.current.values()].some(run => run.chatId === chat.id && run.productionId === message.productionId))) return;
		if (!explicit) {
			if (automaticRecoveries.current.has(message.id)) return;
			automaticRecoveries.current.add(message.id);
		}
		const runner = new AbortController();
		controllers.current.set(resultId, {
			controller: runner, sourceId, chatId: chat.id, productionId: message.productionId,
		});
		setError("");
		try {
			const reply = await navigator.locks.request("ad-chat-turn:" + sourceId, decisionOperationId ? { signal:runner.signal } : { ifAvailable:true }, async (lock) => {
				if (!lock) return null;
				const startedAt = Date.now();
				let completed: ChatMessage | undefined;
				let moved = false;
				await save({ chat, edit: saved => {
					const owner = saved.messages.find(row => row.id === message.id);
					const existing = saved.messages.find(row => row.id === resultId);
					if ((decisionOperationId || resultId === message.id) && existing?.state === "done") {
						completed = existing;
						return saved;
					}
					if (!owner || owner.continuedBy && owner.continuedBy !== resultId && !undoSkip) return saved;
					if (gapDecision) {
						const gap = owner.semanticGap;
						if (!gap || !matchesGapReference(gap, gapDecision) ||
							(gapDecision.type === "skip" && (!gap.canSkip && !gap.impact || !sameGapImpact(gap.impact, gapDecision.acceptedImpact))))
							throw new Error("待补位置或筛选条件已变化，请核对最新任务。");
					}
					moved = true;
					const next: ChatMessage = {
						...existing, id:resultId, sourceMessageId:sourceId, runId:existing?.runId ?? resultId,
						projectId:owner.projectId, projectName:owner.projectName, productionId:owner.productionId,
						semanticTaskId:owner.semanticTaskId,
						continuationParentId:turnId ?? existing?.continuationParentId ?? (resultId !== owner.id ? sourceId : undefined),
						continuationStartedAt:existing?.continuationStartedAt ?? (resultId !== owner.id ? startedAt : undefined),
						resumeRequest: resumeContinuation || resumeDraft || decisionOperationId
							? {continuation:resumeContinuation, adoptDraft:resumeDraft, answerId:decisionOperationId}
							: undefined,
						...(existing?.queryTask && { queryTask:{...existing.queryTask, issued:true, receipt:{state:"running"}} }),
						role:"assistant", intent:owner.intent, text:"", state:"running",
					};
					const messages = saved.messages.map(row => row.id === resultId ? next :
						row.id === message.id ? { ...row, continuedBy:resultId, continuedAt:startedAt } : row);
					return { ...saved, messages:existing ? messages : [...messages,next] };
				} });
				if (completed) return completed;
				if (!moved) throw new Error("原任务已继续，请按最新进度说明下一步。");
				reportStatus(resultId, "正在恢复项目任务…");
				if (explicit) await continueTurn(sourceId);
				if (message.projectBatch && !(await readSemanticRun({ projectId: message.projectId, operationId: sourceId })))
					return sendBatchTurn({ chat, item: message, signal: runner.signal, progressId:resultId });
				return onResume({
					sourceId, sourceProjectId: message.projectId, chatId: chat.id, signal: runner.signal,
					answer, restart, retryWrite, retryIntent,
					reportStatus: detail => reportStatus(resultId, detail),
					approvalEventId, relaxDuration, gapDecision, continuation:resumeContinuation, undoSkip, adoptDraft:resumeDraft,
				});
			});
			if (reply === null) {
				if (explicit && alive.current) setError("这条任务已在另一处恢复。");
				return;
			}
			if (!reply) throw new Error("未找到本对话的任务记录。");
			const recovered = await save({
				chat,
				edit: (saved) => {
					const binding = saved.bindings[message.projectId];
					const slot: WaitingSlot | undefined = reply.waitingSlot ?? (reply.pendingProject
						? { field:"multiProject", request:reply.pendingProject.source.text }
						: undefined);
					const pending = slot || reply.pendingBrief
						? { runId: saved.messages.find(row => row.id === resultId)?.runId ?? resultId,
							slot, project: reply.pendingProject, brief:reply.pendingBrief, choices:reply.choices }
						: undefined;
					const archived = binding?.pending && binding.pending.runId !== message.runId;
					const production = message.productionId && saved.productions?.[message.productionId];
					const latest = !production || production.lastTurn === sourceId;
					const receipt = replyReceipt(reply, message.intent, undefined, undefined, message.projectId);
					return {
						...saved,
						...(production && latest ? { productions: { ...saved.productions, [production.id]: {
							...production, draftId: reply.taskId ?? production.draftId,
							taskId: reply.semanticTaskId ?? production.taskId, pending,
						} } } : {}),
						bindings: binding && latest ? { ...saved.bindings, [message.projectId]: {
							...binding, draftId: reply.taskId ?? binding.draftId,
							pending: archived ? binding.pending : pending,
							suspended: archived && pending ? [...(binding.suspended ?? []).filter((p) => p.runId !== pending.runId), pending] : binding.suspended,
						} } : saved.bindings,
						messages: saved.messages.map(item => {
							if (item.id === resultId && item.state === "running") return {
								...item, semanticGap: undefined, semanticWaiting: false, semanticApproval: false, semanticDurationChoice: false,
								...reply, waitingSlot:slot, resumeRequest:undefined, state:reply.semanticQueued ? "running" : "done",
								...(item.queryTask && {queryTask:{ ...item.queryTask, receipt }}),
							};
							// The original dispatch may still own dependent steps.
							return item.queryTask && !item.queryTask.task.continuation && item.sourceMessageId === message.sourceMessageId &&
								item.projectId === message.projectId ? { ...item, queryTask:{ ...item.queryTask, receipt }} : item;
						}),
					};
				},
			});
			if (message.queryTask && !displayId) await dispatchQueryTasks(recovered, message.queryTask.parentId, runner.signal);
			return reply;
		} catch (cause) {
			const stopped = runner.signal.aborted;
			const detail = stopped ? "本次续作已暂停，未确认的写入将在恢复时核对。" : cause instanceof Error ? cause.message : "无法恢复项目任务。";
			if (alive.current) {
				if (explicit && !stopped) setError(detail);
				await save({
					chat,
					edit: saved => ({
						...saved,
						messages: saved.messages.map(item => item.id === resultId &&
							(item.state === "running" || displayId && !item.continuationStartedAt)
							? { ...item, text:detail, state:stopped ? "stopped" : "error",
								...(item.queryTask && { queryTask:{...item.queryTask, receipt:{state:"failed"}} }),
							} : item),
					}),
				}).catch(() => setError(detail));
			}
			if (displayId) return { text:detail, businessState:"failed" };
		} finally {
			finishRun(resultId);
		}
	}
	return (
		<aside
			ref={sidebarRef}
			onFocusCapture={() => focusChat(true)}
			onBlurCapture={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null))
					focusChat(false);
			}}
			className="ad-conversation"
			data-collapsed={collapsed}
			aria-label="剪辑 Agent 对话"
		>
			{collapsed ? (
				<Button
					variant="ghost"
					size="icon"
					aria-label="展开 AI 对话"
					title="展开 AI 对话"
					onClick={() => fold(false)}
				>
					<PanelRightOpen />
				</Button>
			) : (
				<>
					<header className="ad-conversation-bar">
						<MessageSquare size={16} />
						<h2>AI 对话</h2>
						{current && Object.keys(current.productions ?? {}).length > 1 && (
							<select aria-label="当前制作任务" value={current.currentProductionId ?? ""}
								onChange={(event) => {
									const id = event.target.value;
									void save({ chat: current, edit: (saved) => {
										const task = saved.productions?.[id];
										if (!task) return saved;
										return { ...saved, currentProductionId: id, selectedProjectId: productionTarget(task) ?? saved.projectId };
									} }).catch((e) => setError(String(e)));
								}}
								className="min-w-0 max-w-36 truncate bg-transparent text-xs">
								<option value="">选择制作任务</option>
								{Object.values(current.productions ?? {}).map((task) => {
									const target = productionTarget(task);
									const project = projects.find(p => p.id === target)?.name
										?? current.messages.find(m => m.productionId === task.id && m.projectName)?.projectName ?? target;
									return <option key={task.id} value={task.id}>
										{project && project + " · "}{(task.request || task.copy || task.id).split("\n")[0].slice(0, 32)}{task.pending ? " · 待补充" : ""}
									</option>;
								})}
							</select>
						)}
						<McpPairingButton {...mcp} />
						<Button
							variant="ghost"
							size="icon"
							aria-label="对话历史"
							title="对话历史"
							aria-expanded={historyOpen}
							onClick={() => {
								setHistoryOpen((v) => !v);
								setReferences(false);
							}}
						>
							<History />
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="新建对话"
							title="新建对话"
							disabled={working || !loaded}
							onClick={() => activate(emptyChat(projectId))}
						>
							<Plus />
						</Button>
						<Button
							variant="ghost"
							size="icon"
							aria-label="收起 AI 对话"
							title="收起 AI 对话"
							onClick={() => fold(true)}
						>
							<PanelRightClose />
						</Button>
					</header>
					<ResizablePanelGroup
						direction="vertical"
						autoSaveId="ad-chat-composer"
						className="min-h-0 flex-1"
					>
						<ResizablePanel
							id="messages"
							order={1}
							defaultSize={83}
							minSize={15}
							className="flex min-h-0 flex-col"
						>
							{historyOpen && (
								<section
									className="ad-conversation-menu"
									aria-label="项目对话历史"
								>
									{!chats.length && <p>该项目还没有已发送的对话。</p>}
									{chats.map((chat) => (
										<button
											key={chat.id}
											disabled={working}
											onClick={() => activate(chat)}
											aria-current={chat.id === activeId ? "true" : undefined}
										>
											<MessageSquare size={14} />
											<span>{chat.title}</span>
											{chat.id === activeId && <Check size={13} />}
										</button>
									))}
								</section>
							)}
							<div
								ref={scroller}
								className="ad-conversation-feed"
								role="log"
								aria-label="对话消息"
							>
								{current?.id && <WorkerRunMessages chatId={current.id} projects={projects} recoveryFeedback={current.recoveryFeedback}
									requestRecoveryFeedback={(key, candidates) => void requestRecoveryFeedback(current, key, candidates).catch(error => {
										if (alive.current && !(error instanceof DOMException && error.name === "AbortError")) setError(String(error));
									})} />}
								{!current?.messages.length && (
									<p className="ad-chat-start">请开始对话</p>
								)}
								{current?.messages.filter((m) => !m.versionNumber || m.text || m.semanticCard).map((m) => {
									const task = m.queryTask;
									const continuation = task?.issued ? task.task.continuation : undefined;
									const rowWorking = m.state === "running" && m.id in activeRuns;
									const coveredByContinuation = m.state === "running" && !m.continuationParentId &&
										!!m.sourceMessageId && activeContinuationTurns.has(m.sourceMessageId);
									const needsTarget = m.semanticQueued === true && m.projectId !== projectId && !m.productionId;
									const waitingTask = task?.receipt?.state === "waiting";
									const pendingDispatch = Boolean(task && m.text === "待执行" && (!task.receipt || task.receipt.state === "running"));
									const progress = activeRuns[m.id]?.detail ?? "";
									const toolProgress = progress && /^正在(?:处理 \w+|继续分派)…$/u.test(progress);
									const logOnly = pendingDispatch || coveredByContinuation;
									const report = workerReportFor(current, m);
									const review = report && m.projectAgentReview?.key === workerReportKey(report) ? m.projectAgentReview : undefined;
									const failedEdit = task?.task.handoffAction === "edit_video" && (task.receipt?.state === "failed" || task.receipt?.state === "blocked");
									const displayText = failedEdit || m.state === "stopped" ? m.text :
										review?.text ?? (report && activeRuns["review/" + m.id] && !m.semanticWaiting
											? "主 Agent 正在核对本项执行回执…" : m.text);
									const projectName = m.projectName ?? projects.find(p => p.id === m.projectId)?.name;
									const queryContext = m.queryTurn?.input.business_context;
									const logOriginProjectId = queryContext?.current_project?.projectId ?? queryContext?.open_project?.projectId;
									return <article
										className="ad-chat-message"
										data-role={m.role}
										id={"chat-message-" + m.id}
										data-project-id={m.projectId}
										data-run-id={m.runId}
										data-intent={m.intent}
										data-query-task={task?.task.query_task_id}
										key={m.id}
										data-state={m.state}
									>
										{m.role === "user" && m.id.startsWith("mcp-") && (
											<small className="ad-chat-sender">外部 Agent · MCP</small>
										)}
										{m.role === "assistant" && !logOnly && (
											<small className="ad-chat-sender">
												<MessageSquare size={12} />
												主 Agent{projectName && " · " + projectName}
											</small>
										)}
										{!logOnly && (m.state === "running" ? (
											<p className={!rowWorking && m.projectTurn && !needsTarget ? "ad-chat-text" : "ad-chat-run"}>
												{rowWorking ? <>
													<LoaderCircle className="animate-spin" size={13} />
													{!toolProgress && progress || "正在处理…"}
												</> : needsTarget ? `请打开「${m.projectName ?? "目标项目"}」后发送下一步需求。` :
													persistedProjectFeedback(m.projectTurn, m.text) || "此轮尚未收到执行结果。"}
											</p>
										) : (
											(displayText || m.role === "assistant" && m.waitingSlot) && <p className="ad-chat-text">
												{m.state === "error" && <CircleAlert size={13} />}{" "}
												{displayText}
												{m.role === "assistant" && replyChoiceText(m)}
											</p>
										))}
										{((waitingTask && task?.openProject) || needsTarget) && m.projectId !== projectId && (
											<Button size="sm" variant="outline" onClick={() => void openTaskProject({ chatId: current.id, targetId: m.projectId })}>
												打开目标项目
											</Button>
										)}
										{m.sourceMessageId && m.state === "running" && !m.continuedBy && !m.resumeRequest?.answerId && !rowWorking && (
											<QueueRecovery
												projectId={m.projectId}
												automatic={false}
												batchRegistered={Boolean(m.projectBatch)}
												sourceId={m.sourceMessageId}
												chatId={current.id}
												disabled={coveredByContinuation}
												onRecover={(explicit) => void recover({ chat: current, message: m, explicit })}
											/>
										)}
										{m.role === "assistant" && !coveredByContinuation && (
											<RuntimeEvents
												projectId={m.projectId}
												turnId={m.id === current.messages.at(-1)?.id ? latestTurnId : undefined}
												modelRunId={m.continuationParentId ? m.runId : m.sourceMessageId ?? m.runId}
												alternateRunId={m.continuationParentId ? m.sourceMessageId : continuation?.operationId ?? m.runId}
												alternateRunSince={m.continuationStartedAt ?? (continuation && task?.continuationStartedAt)}
												modelRunBefore={m.continuedAt}
												parentRunId={m.queryTask?.parentId ?? m.projectBatch?.parent}
												parentTaskId={m.semanticTaskId ?? m.semanticCard?.taskId ?? m.taskId ??
													(m.productionId ? current.productions?.[m.productionId]?.taskId : undefined)}
												origin={logOriginProjectId ? { projectId: logOriginProjectId,
													runId: m.sourceMessageId ?? queryContext?.source_message_id ?? m.runId } : undefined}
												active={rowWorking}
												outcome={m.state}
												taskOutcome={task?.task.handoffAction === "edit_video" ? task.receipt?.state ?? "accepted" : undefined}
												savedVersion={m.semanticCard?.number}
												awaitingDecision={!!(m.projectTurn?.clarification || m.semanticProposal)}
											>
												{toolProgress && <p>{progress}</p>}
												{(pendingDispatch || review && review.text !== m.text) && <p>{m.text}</p>}
											</RuntimeEvents>
										)}
										{m.attachedFileNames?.length ? <p className="ad-chat-text">附件 · {m.attachedFileNames.join("、")}</p> : null}
										{m.images?.map((img, i) => (
											<figure key={i} className="ad-chat-picture">
												<img src={img.dataUrl} alt={img.name} />
												<figcaption>{img.name}</figcaption>
											</figure>
										))}
										{m.semanticCard && (
											<button type="button" className="ad-chat-card" onClick={() => {
												if (m.projectId === projectId && !controllers.current.size) onOpenSemantic(m.semanticCard!);
												else void openTaskProject({ chatId: current.id, targetId: m.projectId, card: m.semanticCard });
											}}><Film /><span>查看视频 V{m.semanticCard.number}</span><ChevronRight /></button>
										)}
										{m.clips?.map((clip, i) => (
											<button
												className="ad-chat-card"
												key={clip.url + i}
												onClick={() => setMedia(clip)}
											>
												<Film />
												<span>{clip.label}</span>
												<ChevronRight />
											</button>
										))}
									</article>;
								})}
							</div>
							{media && (
								<section className="ad-chat-preview">
									<header>
										<span>{media.label}</span>
										<Button
											variant="ghost"
											size="icon"
											aria-label="关闭候选预览"
											onClick={() => setMedia(null)}
										>
											<X />
										</Button>
									</header>
									{media.kind === "image" ? (
										<img src={media.url} alt={media.label} className="max-h-64 w-full object-contain" />
									) : <video
										key={media.url}
										controls
										preload="metadata"
										src={media.url}
									>
										<track
											kind="captions"
											srcLang="zh"
											label="素材说明"
											src={previewCaptionUrl({ text: media.label })}
										/>
									</video>}
								</section>
							)}
							{error && (
								<p role="alert" className="ad-chat-error">
									{error}
								</p>
							)}
						</ResizablePanel>
						<ResizableHandle aria-label="调整消息输入区高度" />
						<ResizablePanel
							id="composer"
							order={2}
							defaultSize={17}
							minSize={minComposer}
							maxSize={70}
							className="flex min-h-0 flex-col !overflow-visible"
						>
							<form
								className="ad-chat-input"
								onSubmit={(e) => {
									e.preventDefault();
									void send();
								}}
							>
								{references && (
									<section
										className="ad-conversation-menu ad-chat-refs"
										aria-label="引用项目"
									>
										<input
											value={search}
											onChange={(e) => setSearch(e.target.value)}
											aria-label="查找项目引用"
											placeholder="搜索项目"
										/>
										<ProjectMentionOptions projects={projects} search={search} onSelect={(project) => {
											insertProjectReference(project);
											setReferences(false);
											setSearch("");
										}} />
									</section>
								)}
								<textarea
									ref={textarea}
									rows={3}
									aria-label="给剪辑 Agent 发消息"
									disabled={!loaded}
									placeholder={composerMode === "pause" ? "任务执行中，暂停后可发消息…" : runningHere
										? "可答复待办，或发送「暂停所有任务」…" : "输入采用稿、剪辑需求，或调整当前视频…"}
									value={text}
									onChange={onTextChange}
									onKeyDown={(e) => {
										if (
											e.key === "Enter" &&
											!e.shiftKey &&
											!e.nativeEvent.isComposing &&
											e.keyCode !== 229
										) {
											e.preventDefault();
											void send();
										}
									}}
								/>
								<div className="ad-chat-controls">
									<Button
										variant="ghost"
										size="icon"
										title="引用项目"
										aria-label="引用项目"
										aria-expanded={references}
										onClick={() => setReferences((v) => !v)}
									>
										<AtSign />
									</Button>
									<select
									aria-label="AI 服务"
									value={aiSettings?.provider ?? ""}
									disabled={working || switchingService || !aiSettings}
									onChange={(event) => {
										const value = event.currentTarget.value;
										if (value === "codex" || value === "deepseek") void chooseAiService(value);
									}}
									>
									{!aiSettings && <option value="">正在读取 AI 服务…</option>}
									<option value="codex">Codex</option>
									<option value="deepseek">DeepSeek</option>
									</select>
									<ChatComposerAction mode={composerMode} canSend={canSend} onPause={() => current && pauseChat({ chatId: current.id })} />
								</div>
							</form>
						</ResizablePanel>
					</ResizablePanelGroup>
				</>
			)}
		</aside>
	);
}
