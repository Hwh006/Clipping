import { activeWorkChange } from "../../../../../../rust/ad-script/production-track";
import type { PublishedTimeline } from "./task-store";
import { storyboardDatabase } from "./task-store";
import {
	SEMANTIC_CUT_FORMAT,
	type SegmentSelection,
	type CopyRange,
	type SemanticArrangement,
	type SemanticCopy,
	type SemanticSegment,
	type SemanticVideoVersion,
} from "../../../../../../rust/ad-script/semantic-cut";
import type { DurationConstraint } from "../../../../../../rust/ad-script/duration-constraint";
import type { CopyRequest } from "../../../../../../rust/ad-script/copy";
import type { SemanticEditRequest } from "../../../../../../rust/ad-script/semantic-edit-request";
import type { SemanticNarrationSource } from "@/lib/ad-timeline/semantic-narration";
import { piAttemptKey, requireActivePiExecutionAttempt, requireCurrentPiExecutionAttempt, type PiExecutionAttempt } from "../../../../../../rust/ad-script/pi-recovery";
import { projectSavedTimeline } from "../../../../../../rust/ad-script/timeline-read";
import { creationApproval, type ProjectGenerationGrant } from "../../../../../../rust/ad-script/project-turn";

export type CopySource =
	| { mode: "adopt"; copy: Omit<SemanticCopy, "skuId" | "revision"> }
	| CopyRequest;

export type SemanticRevisionRequest = Exclude<
	SemanticEditRequest,
	{ kind: "sources" }
>;

export interface SemanticRevisionCheckpoint {
	request: SemanticRevisionRequest;
	baselineVersion: number;
	baselineSceneId: string;
	baselineRevision: string;
	target?: { segmentId: string; elementId?: string; targetId?: string };
	/** Complete browser-verified target membership for a segment-level picture change. */
	segmentPictureIds?: string[];
	sourceSegmentId?: string;
	/** Exact historical snapshot selected for a version-scoped project edit. */
	restoreSource?: import("../../../../../../rust/ad-script/project-facts").ProjectObjectRef;
	projectCondition?: { left: import("../../../../../../rust/ad-script/project-facts").ProjectObjectRef;
		right: import("../../../../../../rust/ad-script/project-facts").ProjectObjectRef; onlyChangedSegmentIds: string[]; receiptId: string; instruction?: string };
	handoffCondition?: import("../../../../../../rust/ad-script/project-edit-condition").CheckedEditCondition;
	editSupplement?: import("../../../../../../rust/ad-script/worker-execution").EditSupplementRef;
	projectStep?: { messageId: string; stepId: string; signature: string };
	nativeTarget?: import("@/lib/ad-timeline/native-project-edit").NativeEditTarget;
	nativePatch?: import("@/lib/ad-timeline/native-project-edit").NativeEditPatch;
	nativeSubtitleText?: string;
	sourceElementId?: string;
	range?: CopyRange;
	summary?: string;
	proposalId?: string;
	expandedEndSec?: number;
	changedSegments?: string[];
	/** User-specified extra criteria, applicable to this proposed search only. */
	requestedVisual?: string;
	/** A preview that cannot issue an apply action. */
	reviewOnly?: boolean;
	piProposal?: true;
}

export interface SemanticRun {
	workflow?: "rolling-v3.6.2";
	rolling?: import("../../../../../../rust/ad-script/rolling-workflow").RollingCheckpoint;
	mediaTaskId?: string;
	slotChangeId?: string;
	rejectedSlotChangeId?: string;
	priorSlotScenes?: { sceneId: string; productId: string; skuId: string; slotChangeId?: string; version?: number; mediaTaskId?: string; revision?: string }[];
	projectSlots?: import("../../../../../../rust/ad-script/project-slots").ProjectSlotRevision;
	taskAssetScope?: import("../../../../../../rust/ad-script/project-slots").ProjectSlots["assetScope"];
	memoryRefs?: import("../../../../../../rust/ad-script/project-memory").ProjectMemoryRef[];
	memoryConflict?: import("../../../../../../rust/ad-script/production-memory-conflict").ProductionMemoryConflict;
	memoryConflictHistory?: import("../../../../../../rust/ad-script/production-memory-conflict").ProductionMemoryConflict[];
	upstreamDelivery?: import("../../../../../../rust/ad-script/project-turn").DeliveryRef;
	manuscriptSource?: { taskId: string; projectId?: string; messageId: string; revision: number };
	conversationTurns?: import("../../../../../../rust/ad-script/task-continuation").ContinuationTurn[];
	manuscriptRef?: string;
	track?: import("../../../../../../rust/ad-script/production-track").ProductionTrack;
	productionId?: string;
	executor?: "semantic" | "pi";
	manuscript?: { copy: SemanticCopy; skills: { name: string; version: string }[] };
	workbenchWait?: {
		reason: "footage" | "duration" | "narration" | "index-or-frames" | "authorization" | "memory-conflict";
		detail: string;
		segments: string[];
	};
	n4SkillFingerprint?: string;
	generationApproval?: {
		eventId: string;
		sceneId: string;
		copyRevision: number;
		arrangementRevision: number;
	};
	projectId: string;
	taskId: string;
	chatId: string;
	operationId: string;
	instruction: string;
	originalMessage?: string;
	sourceUserMessageId?: string;
	storyboardRequest?: import("../../../../../../rust/ad-script/semantic-copy").StoryboardProductionRequest;
	sceneId: string;
	productId: string;
	skuId: string;
	request: CopySource;
	copyRevision: number;
	durationConstraint?: DurationConstraint;
	durationReleaseMessageId?: string;
	prepared?: {
		copy: SemanticCopy;
		segments: SemanticSegment[];
		skills: { name: string; version: string }[];
	};
	selections?: SegmentSelection[];
	n4SkillVersion?: string;
	selectionTraces?: Record<string, unknown>;
	narrationSource?: SemanticNarrationSource;
	narrationFingerprint?: string;
	generatedNarration?: {
		copyRevision: number;
		requestId: string;
		voice?: string;
		voiceName?: string;
		assetId?: string;
		durationSec?: number;
		failure?: { attempt: 1 | 2; reason: string; retrying: boolean; code?: string };
		continueWithoutAlignment?: boolean;
		cancelled?: boolean;
		captions?: import("../../../../../../rust/ad-script/semantic-timeline").SemanticCaptionPlan[];
		alignment?: import("../../../../../../rust/ad-script/audio/production").ProductionAudioAlignment;
		unplacedSegments?: string[];
		alignmentIssue?: string;
	};
	regeneration?: {
		sourceVersion: number;
		initialAudioTracks: import("@/timeline/types").SceneTracks["audio"];
		pictureScope: {
			range: CopyRange;
			keepAssetIds: string[];
			replace: boolean;
			segmentId?: string;
		}[];
		preservedPictures: Record<string, Pick<SegmentSelection, "pictures" | "publishRevision">>;
		retainedElements: import("@/timeline/types").VideoElement[];
	};
	arrangement?: SemanticArrangement;
	edit?: SemanticRevisionCheckpoint;
}

export type SavedSemanticVersion = SemanticVideoVersion<PublishedTimeline> & {
	sourceOperationId?: string;
	roughCut?: { skipped: { segmentId: string; reason: string; userMessageId: string }[] };
	edit?: SemanticRevisionCheckpoint & { instruction: string };
};

export interface SemanticCard {
	taskId: string;
	sceneId: string;
	number: number;
	operationId: string;
}

function runKey({
	projectId,
	operationId,
}: Pick<SemanticRun, "projectId" | "operationId">) {
	return ["semantic-run", projectId, operationId];
}

export { runKey as semanticRunKey };

function versionKey({
	projectId,
	taskId,
	number,
}: {
	projectId: string;
	taskId: string;
	number: number;
}) {
	return ["semantic-version", projectId, taskId, number];
}

async function read<T>(key: IDBValidKey): Promise<T | undefined> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const request = db
			.transaction("storyboardWrites")
			.objectStore("storyboardWrites")
			.get(key);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export function readSemanticRun(
	identity: Pick<SemanticRun, "projectId" | "operationId">,
) {
	return read<SemanticRun>(runKey(identity));
}

export async function readProjectEditRecords({ projectId, taskId, chatId, operationId }:
	Pick<SemanticRun, "projectId" | "taskId" | "chatId" | "operationId">) {
	const db = await storyboardDatabase();
	return new Promise<{ runs: SemanticRun[]; versions: SavedSemanticVersion[] }>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites");
		const store = tx.objectStore("storyboardWrites");
		const runs = store.getAll(IDBKeyRange.bound(["semantic-run", projectId], ["semantic-run", projectId, []]));
		const versions = store.getAll(IDBKeyRange.bound(["semantic-version", projectId, taskId], ["semantic-version", projectId, taskId, []]));
		tx.oncomplete = () => resolve({
			runs: (runs.result as SemanticRun[]).filter(run => run.projectId === projectId && run.taskId === taskId &&
				run.chatId === chatId && run.edit?.projectStep?.messageId === operationId),
			versions: (versions.result as SavedSemanticVersion[]).filter(version => version.arrangement.projectId === projectId &&
				version.arrangement.taskId === taskId && version.edit?.projectStep?.messageId === operationId),
		});
		tx.onabort = () => reject(tx.error);
	});
}

/** A corrected work track can publish several versions from the same production run. */
export async function readSemanticVersionRun(version: SavedSemanticVersion) {
	const { projectId, taskId } = version.arrangement;
	const direct = await readSemanticRun({ projectId, operationId: version.sourceOperationId ?? version.operationId });
	const belongs = (run: SemanticRun | undefined) => run?.projectId === projectId &&
		run.taskId === taskId && run.skuId === version.arrangement.copy.skuId;
	if (belongs(direct)) return direct;
	const earlier = direct?.taskId === taskId && direct.priorSlotScenes?.find(scene =>
		scene.sceneId === version.sceneId && scene.skuId === version.arrangement.copy.skuId && scene.version === version.number);
	if (direct && earlier) return { ...direct, sceneId: earlier.sceneId, productId: earlier.productId, skuId: earlier.skuId,
		mediaTaskId: earlier.mediaTaskId, slotChangeId: earlier.slotChangeId, arrangement: version.arrangement };
	if (version.sourceOperationId) return;
	// Older publications only carry the derived ID. Verify it against the original recorded change.
	const split = /^(.*)\/(manuscript|restore)\/(.+)$/.exec(version.operationId);
	if (!split) return;
	const source = await readSemanticRun({ projectId, operationId: split[1] });
	if (!source || !belongs(source)) return;
	const changes = split[2] === "manuscript" ? source.track?.manuscriptAdoptions : source.track?.skipRestorations;
	if (changes?.some(change => change.userMessageId === split[3])) return source;
}

export function readSemanticVersion(key: {
	projectId: string;
	taskId: string;
	number: number;
}) {
	return read<SavedSemanticVersion>(versionKey(key));
}

export async function readLatestSemanticVersion({
	projectId,
	taskId,
}: {
	projectId: string;
	taskId: string;
}) {
	const number = await read<number>([
		"semantic-version-count",
		projectId,
		taskId,
	]);
	return number
		? readSemanticVersion({ projectId, taskId, number })
		: undefined;
}

export function readSemanticPublication({
	projectId,
	operationId,
}: Pick<SemanticRun, "projectId" | "operationId">) {
	return read<SemanticCard>(["semantic-publication", projectId, operationId]);
}

export async function saveSemanticRun(
	run: SemanticRun, attempt?: PiExecutionAttempt, mode: "active" | "checkpoint-retry" = "active",
): Promise<void> {
	if (!attempt) return saveRecord({ key: runKey(run), value: run });
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const current = store.get(piAttemptKey(attempt));
		let reason: unknown;
		current.onsuccess = () => {
			try {
				if (mode === "checkpoint-retry") requireCurrentPiExecutionAttempt(current.result, attempt);
				else requireActivePiExecutionAttempt(current.result, attempt);
				store.put(run, runKey(run));
			} catch (error) {
				reason = error;
				tx.abort();
			}
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(reason ?? tx.error ?? new Error("执行检查点未能保存。"));
	});
}

export function storyboardRequestForRun(run: SemanticRun) {
	if (run.storyboardRequest?.taskId === run.taskId) return run.storyboardRequest;
	if (run.sourceUserMessageId && run.instruction.trim() && run.originalMessage?.includes(run.instruction))
		return {taskId: run.taskId, sourceMessageId: run.sourceUserMessageId, text: run.instruction};
}

export async function reserveSemanticRun(
	input: Omit<SemanticRun, "copyRevision">,
	afterRevision = 0,
	creationGrant?: ProjectGenerationGrant,
): Promise<SemanticRun> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const existing = store.get(runKey(input));
		let run: SemanticRun;
		existing.onsuccess = () => {
			if (existing.result) {
				run = existing.result;
				return;
			}
			const key = ["semantic-copy-revision", input.projectId, input.taskId];
			const counter = store.get(key);
			counter.onsuccess = () => {
				const copyRevision = Math.max(counter.result ?? 0, afterRevision) + 1;
				// Only a newly reserved operation opts in. Existing checkpoints retain their original executor.
				run = { ...input, copyRevision, workflow: "rolling-v3.6.2" };
				const approved = creationApproval(creationGrant, run);
				if (approved && creationGrant) {
					run.generationApproval = approved;
					run.storyboardRequest = {taskId: run.taskId, sourceMessageId: creationGrant.parentId, text: creationGrant.request};
				}
				store.add(run, runKey(run));
				store.put(copyRevision, key);
			};
		};
		tx.oncomplete = () => resolve(run);
		tx.onabort = () => reject(tx.error ?? new Error("未能建立文案直剪任务。"));
	});
}

type ManuscriptIdentity = Pick<SemanticRun, "projectId" | "chatId" | "productionId">;

function manuscriptKey({ projectId, chatId, productionId }: ManuscriptIdentity) {
	return productionId
		? ["semantic-production-manuscript", projectId, chatId, productionId]
		: ["semantic-manuscript", projectId, chatId];
}

export function readSemanticManuscript(identity: ManuscriptIdentity) {
	return read<Omit<SemanticCopy, "skuId" | "revision">>(manuscriptKey(identity));
}

export function saveSemanticManuscript({
	manuscript,
	...identity
}: ManuscriptIdentity & {
	manuscript: Omit<SemanticCopy, "skuId" | "revision">;
}) {
	return saveRecord({ key: manuscriptKey(identity), value: manuscript });
}

async function saveRecord({
	key,
	value,
}: {
	key: IDBValidKey;
	value: unknown;
}): Promise<void> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		tx.objectStore("storyboardWrites").put(value, key);
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new Error("文案直剪进度保存失败。"));
	});
}

/** Publish the already verified native snapshot and allocate the number in one IndexedDB transaction. */
export async function publishSemanticVersion({
	run,
	snapshot,
	revision,
	segmentElements,
	sourceVersionNumber,
	sourceOperationId,
	attempt,
}: {
	run: SemanticRun & { arrangement: SemanticArrangement };
	snapshot: PublishedTimeline;
	revision: string;
	segmentElements: SavedSemanticVersion["segmentElements"];
	sourceVersionNumber?: number;
	sourceOperationId?: string;
	attempt?: PiExecutionAttempt;
}): Promise<SemanticCard> {
	const { projectId, taskId, operationId, sceneId, arrangement } = run;
	if (
		arrangement.projectId !== projectId ||
		arrangement.taskId !== taskId ||
		snapshot.scene.id !== sceneId ||
		!revision ||
		segmentElements.length !== arrangement.segments.length ||
		segmentElements.some(
			(row, index) => row.segmentId !== arrangement.segments[index].id,
		)
	)
		throw new Error("编排、已保存场景和交付回执不一致。");
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const publicationKey = ["semantic-publication", projectId, operationId];
		let card: SemanticCard;
		let error: Error | undefined;
		const publish = () => {
			const prior = store.get(publicationKey);
			prior.onsuccess = () => {
				if (prior.result) {
					card = prior.result;
					if (card.taskId !== taskId || card.sceneId !== sceneId) {
						error = new Error("同一操作已关联其他视频版本。");
						tx.abort();
					}
					return;
				}
				const counter = ["semantic-version-count", projectId, taskId];
				const request = store.get(counter);
				request.onsuccess = () => {
					const latest = request.result ?? 0;
					const baselineVersion = run.edit?.baselineVersion ?? activeWorkChange(run.track)?.baselineVersion;
					if (baselineVersion !== undefined && latest !== baselineVersion) {
						error = new Error(
							"同一制作任务已有更新的成功版本，请重新核对调整范围。",
						);
						tx.abort();
						return;
					}
					const number = latest + 1;
					card = { taskId, sceneId, number, operationId };
					const version: SavedSemanticVersion = {
						format: SEMANTIC_CUT_FORMAT,
						number,
						operationId,
						sceneId,
						revision,
						createdAt: Date.now(),
						sourceOperationId: sourceOperationId ?? operationId,
						arrangement,
						snapshot,
						segmentElements,
						...(run.track && { roughCut: { skipped: run.track.skips.map(({ segmentId, reason, userMessageId }) =>
							({ segmentId, reason, userMessageId })) } }),
						...(run.edit && {
							edit: { ...run.edit, instruction: run.instruction },
						}),
						...(sourceVersionNumber === undefined ? {} : { sourceVersionNumber }),
					};
					store.add(version, versionKey({ projectId, taskId, number }));
					store.add(card, publicationKey);
					store.put(number, counter);
				};
			};
		};
		if (attempt) {
			const current = store.get(piAttemptKey(attempt));
			current.onsuccess = () => {
				try {
					requireActivePiExecutionAttempt(current.result, attempt);
					publish();
				} catch (cause) {
					error = cause instanceof Error ? cause : new Error(String(cause));
					tx.abort();
				}
			};
		} else publish();
		tx.oncomplete = () => resolve(card);
		tx.onabort = () =>
			reject(
				error ??
					tx.error ??
					new Error("视频版本保存失败，已保存的时间线可用于恢复。"),
			);
	});
}

export function describeSemanticVersion(version: SavedSemanticVersion, options?: Parameters<typeof projectSavedTimeline>[1]) {
	return projectSavedTimeline(version, options).segments;
}
