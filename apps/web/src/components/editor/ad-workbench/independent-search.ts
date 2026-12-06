import { api } from "../ad-library/client";
import { productFactsKey } from "../../../../../../rust/ad-script/semantic-product.mjs";
import { validateSegmentSelection, type SegmentSelection, type SemanticSegment, type SemanticCopy } from "../../../../../../rust/ad-script/semantic-cut";
import { piSelectSegment } from "./semantic-io";
import { storyboardDatabase } from "./task-store";

export interface SegmentReply {
	selection: SegmentSelection;
	trace: unknown;
	pi: unknown;
	mediaModel: unknown;
	skillFingerprint: string;
	skillVersion: string;
	invalidated?: boolean;
}
export interface SearchInput {
	taskId: string;
	skuId: string;
	copyRevision: number;
	segment: SemanticSegment;
	visualMemory?: import("../../../../../../rust/ad-script/production-memory-conflict").ProductionVisualMemory;
}
type Conditions = { projectId: string; input: SearchInput; expectedSkillFingerprint?: string; signal: AbortSignal };
interface Job {
	segmentId: string;
	segmentNumber: number;
	waitingFor: string;
	waitingRevision: number;
	conditions: string;
	status: "running" | "checked" | "paused";
	detail?: string;
	reply?: SegmentReply;
}
const prefix = (projectId: string, taskId: string) => ["independent-segment-search", projectId, taskId];
const key = ({ projectId, input }: Conditions) => [...prefix(projectId, input.taskId), input.segment.id, input.copyRevision, input.segment.criteriaRevision];
const lockName = (key: IDBValidKey[]) => JSON.stringify(key.slice(0, 4));

async function getJob(id: IDBValidKey[]) {
	const db = await storyboardDatabase();
	return new Promise<Job | undefined>((resolve, reject) => {
		const req = db.transaction("storyboardWrites").objectStore("storyboardWrites").get(id);
		req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
	});
}
async function putJob(id: IDBValidKey[], job: Job) {
	const db = await storyboardDatabase();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		tx.objectStore("storyboardWrites").put(job, id);
		tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
	});
}
export async function listIndependentSearches(projectId: string, taskId: string, waitingFor: string, waitingRevision: number) {
	const scope = prefix(projectId, taskId);
	const db = await storyboardDatabase();
	const rows = await new Promise<Job[]>((resolve, reject) => {
		const req = db.transaction("storyboardWrites").objectStore("storyboardWrites").getAll(IDBKeyRange.bound(scope, [...scope, []]));
		req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
	});
	const active = (await navigator.locks.query()).held ?? [];
	return rows.filter(row => row.waitingFor === waitingFor && row.waitingRevision === waitingRevision).map(row => ({
		number: row.segmentNumber,
		status: row.status === "running" && !active.some(lock => lock.name === lockName([...scope, row.segmentId])) ? "paused" : row.status,
		detail: row.detail,
	}));
}
/** This job owns only its selection receipt. It cannot mutate the run, the question, or the work track. */
export async function startIndependentSearch(request: Conditions, waiting: SemanticSegment, segmentNumber: number, copy: SemanticCopy) {
	const id = key(request);
	const started = Promise.withResolvers<void>();
	void navigator.locks.request(lockName(id), { ifAvailable: true }, async lock => {
		if (!lock) { started.resolve(); return; }
		const conditions = JSON.stringify(request.input);
		const previous = await getJob(id);
		if (previous?.status === "checked" && previous.conditions === conditions) {
			await putJob(id, { ...previous, waitingFor: waiting.id, waitingRevision: waiting.criteriaRevision });
			started.resolve();
			return;
		}
		const job: Job = { segmentId: request.input.segment.id, segmentNumber, waitingFor: waiting.id,
			waitingRevision: waiting.criteriaRevision, status: "running", conditions };
		await putJob(id, job);
		started.resolve();
		try {
			const reply = await piSelectSegment<SegmentReply>(request);
			const { projectId, input } = request;
			validateSegmentSelection(reply.selection, { projectId, taskId: input.taskId, copy }, input.segment);
			if (!reply.skillFingerprint || reply.skillFingerprint !== request.expectedSkillFingerprint || reply.invalidated)
				throw new Error("后段查片规则或素材发布已变化。");
			const complete = reply.selection.coverage.every(c => c.status !== "blocked" && c.status !== "pending");
			await putJob(id, { ...job, status: complete ? "checked" : "paused", reply,
				detail: complete ? undefined : "还有待核对的画面目标。" });
		} catch (error) {
			await putJob(id, { ...job, status: "paused", detail: error instanceof Error ? error.message : "查片中断。" });
		}
	}).catch(started.reject);
	await started.promise;
}

/** Reuse under unchanged inputs only after reading the current scoped publication and product facts. */
export async function searchWithIndependentReceipt(request: Conditions) {
	const id = key(request);
	if (!(await getJob(id))) return piSelectSegment<SegmentReply>(request);
	return navigator.locks.request(lockName(id), { signal: request.signal }, async () => {
		const job = await getJob(id);
		const { projectId, input, signal } = request;
		if (job?.status === "checked" && job.reply?.skillFingerprint === request.expectedSkillFingerprint &&
			job.reply && job.conditions === JSON.stringify(input)) {
			const index = await api.command<{ projectId: string; taskId: string; targetSkuId: string; queryStatus: string; outcome: string;
				publishRevision?: string; productFacts?: Record<string, unknown>; unprocessedAssetIds?: string[] }>({
				projectId, signal, name: "clip_search", input: { protocol: "v3.2", taskId: input.taskId, skuId: input.skuId, terms: [], tags: [] },
			});
			const { selection } = job.reply;
			if (index.projectId === projectId && index.taskId === input.taskId && index.targetSkuId === input.skuId &&
				index.queryStatus === "succeeded" && index.outcome !== "unavailable" && index.publishRevision &&
				index.publishRevision === selection.publishRevision && !index.unprocessedAssetIds?.length &&
				await productFactsKey(index.productFacts) === selection.productFactsKey) return job.reply;
		}
		return piSelectSegment<SegmentReply>(request);
	});
}
