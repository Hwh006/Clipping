import { productFactsKey } from "./semantic-product.mjs";
import { framePlaybackRole } from "./semantic-window.mjs";
import { chargeRollingBudget } from "./rolling-core";
import { newRollingSession, type CurrentInput, type ReflectInput, type RollingEvent, type RollingReply, type RollingRequest, type RollingSession } from "./rolling-agent";
import type { SegmentSelection, TargetCoverage, VerifiedPicture } from "./semantic-cut";
import type { SelectionFrame } from "./types";

export interface SourceIdentity { assetId: string; publishedRunId: string }
export interface Candidate extends SourceIdentity {
	sourceName: string;
	durationSec: number;
	summary: string;
	ranges: { rangeId: string; sourceIn: number; sourceOut: number; description: string; tags: string[] }[];
}
export interface Index {
	queryId: string;
	publishRevision: string;
	candidates: Candidate[];
	productFacts?: Record<string, unknown>;
	unprocessedAssetIds?: string[];
	coverage?: { searchedAssetIds: string[] };
}

export interface Shot extends SourceIdentity {
	targetIds: string[];
	sourceIn: number;
	sourceOut: number;
	description: string;
	reason: string;
	evidenceIds: number[];
	startOffsetSec?: number;
}
export interface Submission {
	pictures: Shot[];
	coverage: { targetId: string; status: "covered" | "partial" | "omitted"; detail: string }[];
	detail: string;
}
export interface ProgressDecision {
	status: "pending" | "blocked" | "missing";
	targetId: string;
	detail: string;
	searchedScope?: string;
	evidenceIds?: number[];
}
export interface Verdict {
	status: "passed" | "failed" | "needs_evidence" | "blocked";
	detail: string;
	evidenceIds: number[];
	pictureId?: string;
	nextCheck?: string;
}
export interface RollingMedia {
	index(signal: AbortSignal): Promise<Index>;
	search(terms: string[], tags: string[], signal: AbortSignal): Promise<Index>;
	inspect(index: Index, source: SourceIdentity & { sourceIn: number; sourceOut: number }): { asset: Candidate; identity: VerifiedPicture["source"] };
	read(asset: Candidate, times: number[], signal: AbortSignal): Promise<{
		frameRef: string | null; frameAtSec: number | null; requestedAtSec: number; bytes?: Uint8Array;
		decodeIssue?: { code: string; detail: string };
	}[]>;
	validateSource(ref: SourceIdentity): boolean;
	validateFrame(frame: Pick<SelectionFrame, "assetId" | "publishedRunId" | "frameAtSec" | "frameRef">): boolean;
	restore(frame: SelectionFrame, signal: AbortSignal): Promise<Uint8Array | undefined>;
}

function sameSource(a: SourceIdentity, b: SourceIdentity) {
	return a.assetId === b.assetId && a.publishedRunId === b.publishedRunId;
}

function validFrameTimes(times: unknown, durationSec: number) {
	return Array.isArray(times) && times.length >= 1 && times.length <= 8 &&
		times.every(t => Number.isFinite(t) && t >= 0 && t < durationSec);
}

function sameFrame(a: SelectionFrame, b: SelectionFrame) {
	// Several requests can land on the very same published frame.
	return sameSource(a, b) && a.frameAtSec === b.frameAtSec && a.frameRef === b.frameRef;
}

function assertTarget(input: CurrentInput, id: string) {
	const target = input.segment.targets.find(row => row.id === id);
	if (!target) throw new Error("目标不属于当前 Plan：" + id);
	return target;
}

function roleInProposal(frame: SelectionFrame, review: ReflectInput) {
	const pictures = review.selection.pictures.filter(p => sameSource(frame, p.source));
	if (!pictures.length) throw new Error("质检只能引用当前提案同一原片和发布版本的帧。");
	return pictures.some(p => frame.frameAtSec >= p.source.sourceIn && frame.frameAtSec < p.source.sourceOut)
		? "playback" as const : "reference" as const;
}

export class RollingEvidence {
	readonly state: RollingSession;
	readonly review?: ReflectInput;
	readonly seen = new Set<number>();
	exhausted: string[] = [];
	renewed: string[] = [];

	constructor(readonly request: RollingRequest, readonly media: RollingMedia, private readonly checkpoint: (value: RollingSession) => void) {
		const { input } = request;
		const { projectId, taskId, runId, segment } = input;
		const state = this.state = input.state ?? newRollingSession();
		const scope = JSON.stringify([projectId, taskId, runId, segment.id]);
		if (state.scope && state.scope !== scope) throw new Error("执行检查点与当前项目、任务或文案段不符。");
		state.scope = scope;
		if (request.role === "main") {
			const { selection } = this.review = request.input;
			if (selection.taskId !== taskId || selection.projectId !== projectId || selection.segmentId !== segment.id ||
				selection.criteriaRevision !== segment.criteriaRevision || selection.copyRevision !== input.copyRevision) {
				throw new Error("质检方案与当前任务或 Plan 修订不符。");
			}
		}
	}

	record(event: Omit<RollingEvent, "role" | "planId" | "revision" | "attempt">) {
		const { planId, revision, attempt } = this.request.input;
		this.state.events.push({ role: this.request.role, planId, revision, attempt, ...event });
		this.checkpoint(this.state);
	}

	charge(name: string, frames?: number) {
		const { role } = this.request;
		// A final tool in the last model turn may still hand off a completed result.
		if (this.exhausted.some(item => item !== "model" || name === "model")) throw new Error(this.exhaustion());
		const result = chargeRollingBudget(this.state.budget[role], name, frames);
		if (result.rejected) {
			this.exhausted.push(...result.exhausted);
			throw new Error(result.rejected);
		}
		this.state.budget[role] = result.budget;
		this.renewed = result.renewed;
		this.exhausted.push(...result.exhausted);
		for (const item of result.renewed) this.record({ name: item, status: "renewed" });
		for (const item of result.exhausted) this.record({ name: item, status: "exhausted" });
		this.record({ name, status: "started" });
	}

	exhaustion() {
		return (this.review ? "主 Agent" : "剪辑 Agent") + " 已用完 " + this.exhausted.join("、") + " 额度，等待用户答复。";
	}

	stop(status: "timeout" | "exhausted" | "blocked", detail: string): RollingReply {
		const result = { status, detail, state: this.state };
		return this.review ? { ...result, fingerprint: this.review.fingerprint, evidence: [] } : result;
	}

	progress({ status, targetId, detail, searchedScope, evidenceIds }: ProgressDecision): RollingReply {
		assertTarget(this.request.input, targetId);
		if (status === "missing" && !searchedScope?.trim()) throw new Error("确认缺片需说明实际已查范围。");
		for (const id of evidenceIds ?? []) {
			const frame = this.state.frames.find(f => f.id === id);
			if (!frame || !this.media.validateFrame(frame)) throw new Error("无效证据引用 #" + id);
		}
		return { status, state: this.state, targetId, detail: [detail, searchedScope].filter(Boolean).join("；") };
	}

	verdict({ status, detail, evidenceIds, pictureId, nextCheck }: Verdict): RollingReply {
		if (!this.review) throw new Error("剪辑 Agent 无权出具质检结论。");
		if (status === "failed" && (!nextCheck?.trim() || !this.review.selection.pictures.some(p => p.id === pictureId)))
			throw new Error("退回需明确指出当前片段 ID、证据问题和下一步要达到的目标。");
		return {
			status, detail: [pictureId, detail, nextCheck].filter(Boolean).join("；"),
			fingerprint: this.review.fingerprint, evidence: this.reviewEvidence(evidenceIds, status === "passed"), state: this.state,
		};
	}

	budget() {
		const used = this.state.budget[this.request.role];
		const remaining = Object.fromEntries(Object.entries(used).map(([name, count]) => {
			const block = name === "frames" ? 32 : name === "model" ? 25 : 5;
			return [name, Math.max(0, (count < block ? block : block * 2) - count)];
		}));
		return { used, remaining, renewed: this.renewed, initial: { tool: 5, model: 25, frames: 32 } };
	}

	/** Previous read coordinates are leads, never evidence or instructions to replay a tool. */
	private previousFrameFailures(index: Index) {
		const { attempt, planId, revision } = this.request.input;
		const reads = this.state.events.filter(e => e.role === "editor" && e.name === "get_frames" &&
			e.planId === planId && e.revision === revision && (e.status === "error" || e.status === "completed"));
		const previous = reads.at(-1);
		if (!previous || previous.status !== "error" || previous.attempt >= attempt) return;
		const requests = reads.slice(reads.findLastIndex(e => e.status === "completed" || e.attempt !== previous.attempt) + 1)
			.flatMap(({ data }) => {
				const request = data as Partial<SourceIdentity & { times: number[] }> | undefined;
				if (!request?.assetId || !request.publishedRunId || !request.times) return [];
				const { assetId, publishedRunId, times } = request;
				const asset = index.candidates.find(a => sameSource(a, { assetId, publishedRunId }));
				if (!asset || !this.media.validateSource(asset) || !validFrameTimes(times, asset.durationSec)) return [];
				return [{ assetId, publishedRunId, sourceName: asset.sourceName, times }];
			});
		if (requests.length) return { attempt: previous.attempt, requests };
	}

	/** No frame paths, candidate bodies or old transcripts in the decision snapshot. */
	message(initial: SelectionFrame[], index: Index) {
		const { projectId, taskId, runId, attempt, mode, planId, revision, segment, instruction, window,
			sourceHints, feedback, visualMemory, timeline, cues } = this.request.input;
		const { sessionId, searches, events, documents } = this.state;
		const review = this.review;
		const lastError = events.findLast(e => e.status === "error" && e.role === this.request.role);
		return {
			projectId, taskId, runId, attempt, sessionId, mode, planId, revision, segment, instruction, window, timeline,
			budget: this.budget(), documents, feedback, cues,
			...(review ? {
				fingerprint: review.fingerprint, proposal: review.proposal,
				pictures: review.selection.pictures.map(({ id, source, targetIds, sourceDurationSec }) => ({ id, source, targetIds, sourceDurationSec })),
				frames: initial, newImageIds: initial.map(f => f.id),
			} : {
				productFacts: index.productFacts, visualMemory, sourceHints,
				previousFrameFailures: this.previousFrameFailures(index),
				searches: searches.map(({ queryId, terms, targetId, tags, publishRevision }) => ({ queryId, terms, targetId, tags, publishRevision })),
			}),
			lastDecision: events.findLast(e => e.status === "decision" && e.role === this.request.role),
			// Only expose earlier frame arguments via the revalidated leads above.
			lastError: !review && lastError?.name === "get_frames" && lastError.attempt < attempt
				? { ...lastError, data: undefined } : lastError,
		};
	}

	async search({ targetId, terms, tags = [] }: { targetId: string; terms: string[]; tags?: string[] }, signal: AbortSignal) {
		assertTarget(this.request.input, targetId);
		const { queryId, publishRevision, candidates, unprocessedAssetIds, coverage } = await this.media.search(terms, tags, signal);
		signal.throwIfAborted();
		this.state.searches.push({
			targetId, queryId, publishRevision, terms, tags,
			candidates: candidates.map(({ assetId, publishedRunId, ranges }) => ({ assetId, publishedRunId,
				ranges: ranges.map(({ rangeId, sourceIn, sourceOut }) => ({ rangeId, sourceIn, sourceOut })) })),
		});
		return {
			queryId, publishRevision, matchCount: candidates.length, unprocessedAssetIds, searchedAssetIds: coverage?.searchedAssetIds,
			candidates: candidates.map(({ assetId, publishedRunId, sourceName, durationSec, summary, ranges }) => ({
				assetId, publishedRunId, sourceName, durationSec, summary,
				ranges: ranges.map(({ rangeId, sourceIn, sourceOut, description, tags }) => ({ rangeId, sourceIn, sourceOut, description, tags })),
			})),
		};
	}

	remember(frame: SelectionFrame) {
		const existing = this.state.frames.find(item => item.id === frame.id);
		if (existing && !sameFrame(existing, frame)) throw new Error("证据编号对应的原片或时码不一致。");
		if (!existing) this.state.frames.push(frame);
		this.seen.add(frame.id);
	}

	async read(source: SourceIdentity & { times: number[] }, signal: AbortSignal) {
		const { assetId, publishedRunId, times } = source;
		if (this.review && !this.review.selection.pictures.some(p => sameSource(source, p.source)))
			throw new Error("补证范围仅限本提案同源、同版本原片。");
		const index = await this.media.index(signal);
		const asset = index.candidates.find(a => sameSource(a, source));
		if (!asset || !this.media.validateSource(source)) throw new Error("原片或发布版本不可用：" + assetId + "@" + publishedRunId);
		if (!validFrameTimes(times, asset.durationSec))
			throw new Error("取帧需要 1–8 个 [0, " + asset.durationSec + ") 秒时码，收到 " + times.join("、"));
		const results = await this.media.read(asset, times, signal);
		signal.throwIfAborted();
		const frames: SelectionFrame[] = [];
		const images: Uint8Array[] = [];
		const missingTimes: number[] = [];
		const decodeIssues = [];
		for (const { requestedAtSec, frameAtSec, frameRef, bytes, decodeIssue } of results) {
			if (decodeIssue) decodeIssues.push({
				...decodeIssue, requestedAtSec, cachedAtSec: bytes?.length && frameRef ? frameAtSec : null,
			});
			if (!bytes?.length || !frameRef || frameAtSec == null) {
				missingTimes.push(requestedAtSec);
				continue;
			}
			const frame: SelectionFrame = { id: 0, assetId, publishedRunId, frameAtSec, requestedAtSec, frameRef };
			if (!this.media.validateFrame(frame)) throw new Error("取帧期间原片版本或可用范围改变。");
			frame.id = this.state.frames.find(item => sameFrame(item, frame))?.id ??
				Math.max(0, ...this.state.frames.map(item => item.id)) + 1;
			if (this.review) frame.playbackRole = roleInProposal(frame, this.review);
			this.remember(frame);
			if (!frames.some(item => item.id === frame.id)) {
				frames.push(frame);
				images.push(bytes);
			}
		}
		const value = { assetId, publishedRunId, frames, missingTimes, newImageIds: frames.map(f => f.id) };
		if (!decodeIssues.length) return { images, value };
		const timesText = decodeIssues.map(item => item.requestedAtSec).join("、");
		const reasons = [...new Set(decodeIssues.map(item => item.detail))].join(" ");
		const detail = (asset.sourceName || assetId) + " 在 " + timesText + " 秒补抽失败。" + reasons +
			(frames.length ? " 已保留可读实帧，按实际帧时码判断。" : " 本次没有可核验的实帧。");
		return { images, value: { ...value, decodeIssues, detail }, detail };
	}

	/** Reopen existing published frames only. New decoding requires a metered get_frames call. */
	async restore(index: Index, signal: AbortSignal) {
		const frames: SelectionFrame[] = [];
		const images: Uint8Array[] = [];
		const review = this.review;
		if (review) {
			// Historical selection runs numbered frames locally per target. Keep their
			// immutable receipts intact and disambiguate only this review's attachments.
			const requested: SelectionFrame[] = [];
			let nextId = Math.max(0, ...this.state.frames.map(f => f.id),
				...review.selection.pictures.flatMap(p => p.evidence.map(f => f.id))) + 1;
			for (const p of review.selection.pictures) {
				this.media.inspect(index, p.source);
				for (const frame of p.evidence) {
					if (!sameSource(p.source, frame)) throw new Error("提案证据与原片版本不一致。");
					if (requested.some(item => sameFrame(item, frame))) continue;
					const prior = this.state.frames.find(item => sameFrame(item, frame));
					const occupied = [...requested, ...this.state.frames].some(item => item.id === frame.id);
					requested.push({ ...frame, id: prior?.id ?? (occupied ? nextId++ : frame.id) });
				}
			}
			for (const frame of requested) {
				const bytes = await this.media.restore(frame, signal);
				signal.throwIfAborted();
				if (!bytes?.length) {
					this.record({ name: "restore_frame", status: "error", detail: "无法重取原始帧 #" + frame.id });
					continue;
				}
				const ref = { ...frame, playbackRole: roleInProposal(frame, review) };
				this.remember(ref);
				frames.push(ref);
				images.push(bytes);
			}
		}
		return { frames, images };
	}

	reviewEvidence(ids: number[], pass: boolean) {
		if (!this.review) throw new Error("仅主 Agent 可提交质检。");
		const review = this.review;
		const frames = [...new Set(ids)].map(id => {
			const frame = this.state.frames.find(f => f.id === id);
			if (!frame || !this.seen.has(id) || !this.media.validateFrame(frame))
				throw new Error("本次质检未取得有效图像 #" + id);
			return { ...frame, playbackRole: roleInProposal(frame, review) };
		});
		if (pass && (!frames.length || review.selection.pictures.some(p => !frames.some(f =>
			sameSource(f, p.source) && f.frameAtSec >= p.source.sourceIn && f.frameAtSec < p.source.sourceOut)))) {
			throw new Error("尚未取得或引用各采用区间的真实图像，无法签发通过记录。");
		}
		return frames;
	}

	async submit({ pictures, coverage }: Submission, signal: AbortSignal): Promise<SegmentSelection> {
		const { input } = this.request;
		const { projectId, taskId, segment, skuId, copyRevision, mode, window } = input;
		const index = await this.media.index(signal);
		signal.throwIfAborted();
		let cursor = 0;
		const pictureOffsets: NonNullable<SegmentSelection["pictureOffsets"]> = [];
		const selected = pictures.map((shot, i) => {
			const { targetIds, description, reason, evidenceIds } = shot;
			targetIds.forEach(id => assertTarget(input, id));
			if (!targetIds.length || new Set(targetIds).size !== targetIds.length) throw new Error("采用画面的目标引用缺失或重复。");
			const { identity: source, asset } = this.media.inspect(index, shot);
			const evidence = [...new Set(evidenceIds)].map<SelectionFrame>(id => {
				const frame = this.state.frames.find(row => row.id === id);
				if (!frame || !sameSource(frame, source) || !this.media.validateFrame(frame))
					throw new Error("帧 #" + id + " 不属于该原片与发布版本。");
				const playbackRole = framePlaybackRole(frame, source, asset.durationSec);
				if (playbackRole !== "playback" && playbackRole !== "reference") throw new Error("帧 #" + id + " 超出原片范围。");
				return { ...frame, playbackRole };
			});
			const id = segment.id + ":r" + input.revision + ":p" + (i + 1);
			const startSec = shot.startOffsetSec ?? cursor;
			if (startSec < cursor - 1e-8) throw new Error("第 " + (i + 1) + " 个画面位置与上一画面重叠，上一画面结束于 " + cursor + " 秒。");
			pictureOffsets.push({ pictureId: id, startSec });
			cursor = startSec + source.sourceOut - source.sourceIn;
			return { id, source, targetIds, description, reason, evidence, sourceDurationSec: asset.durationSec };
		});
		const targets = new Set(coverage.map(c => c.targetId));
		if (targets.size !== coverage.length || targets.size !== segment.targets.length) throw new Error("需分别说明当前所有目标的覆盖状态。");
		const statuses: TargetCoverage[] = coverage.map(({ targetId, status, detail }) => {
			const target = assertTarget(input, targetId);
			const pictureIds = selected.filter(p => p.targetIds.includes(targetId)).map(p => p.id);
			if (status === "omitted") {
				if (target.level !== "support" || pictureIds.length || mode !== "generate")
					throw new Error("此目标不可省略：" + targetId);
				return { targetId, status, detail };
			}
			if (!pictureIds.length) throw new Error("覆盖决定缺少关联画面：" + targetId);
			return { targetId, status, pictureIds, detail };
		});
		return {
			projectId, taskId, skuId, mode, protocol: "v3.6.2", copyRevision,
			segmentId: segment.id, criteriaRevision: segment.criteriaRevision,
			productFactsKey: await productFactsKey(index.productFacts), publishRevision: index.publishRevision,
			...(mode === "generate" && window?.requireFullCoverage && { outputWindowSec: window.endSec - window.startSec }),
			pictures: selected, pictureOffsets, coverage: statuses, searches: this.state.searches,
		};
	}
}
