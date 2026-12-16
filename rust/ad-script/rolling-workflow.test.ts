import { expect, test } from "bun:test";
import { advance, confirmWrite, prepareCurrentCut, reportProgress, resumeWorkflow, retainedCut } from "./rolling-workflow";
import type { RollingInput } from "./rolling-core";
import type { SemanticArrangement, SegmentSelection, SemanticCopy } from "./semantic-cut";
import type { RollingSession } from "./rolling-agent";
import { currentAudioWindow } from "./rolling-plan";
import { requireWriteRetry } from "./rolling-adjustment";

const copy: SemanticCopy = { skuId: "sku", revision: 1, source: "user", retain: [], text: "看看外观。看看用法。" };
const input: RollingInput = { projectId: "p", taskId: "t", runId: "r", sceneId: "s", mode: "generate",
	attempt: 1, manuscript: copy.text, copyRevision: copy.revision };
const session: RollingSession = { sessionId: "first", events: [], documents: [], searches: [], frames: [],
	budget: { editor: { model: 7 }, main: { model: 2 } } };

function prepare(i: number, previous?: SemanticArrangement) {
	const range = { start: 5 * i, end: 5 * (i + 1) };
	const id = "seg" + i;
	const target = { id, description: "展示", level: "must" as const, tags: [] };
	const segment = { id, range, meaning: "看清", text: copy.text.slice(range.start, range.end),
		criteriaRevision: 1, targets: [target] };
	const plan = { segment, captions: [range] };
	const voice = { subtitles: [0, 1].map(n => ({ range: { start: n * 5, end: n * 5 + 5 },
		timeline: { startSec: n + 0.15, endSec: n + 1 } })) };
	const audio = currentAudioWindow(copy.text, plan, i, voice);
	const selection: SegmentSelection = {
		protocol: "v3.6.2", mode: "generate", taskId: "t", projectId: "p", skuId: "sku", segmentId: id,
		criteriaRevision: 1, copyRevision: 1, publishRevision: "pub",
		coverage: [{ targetId: id, status: "covered", pictureIds: [id] }],
		pictures: [{ id, targetIds: [id], evidence: [], description: "画面", reason: "符合", sourceDurationSec: 9,
			source: { assetId: id, clipId: id, publishedRunId: "pub", skuId: "sku", sourceName: "demo",
				sourceFingerprint: id, sourceIn: 3, sourceOut: 3.85 } }],
	};
	return { plan, arrangement: prepareCurrentCut(copy, plan, selection, previous, audio) };
}

test("preserving an existing picture respects its source grant and the new spoken window", () => {
	const { plan, arrangement } = prepare(0);
	const { selection, timeline } = arrangement.segments[0];
	const request = { projectId: "p", taskId: "t", skuId: copy.skuId, segment: plan.segment, copyRevision: copy.revision };
	expect(retainedCut(request, selection, timeline).pictures[0].source).toEqual(selection.pictures[0].source);
	expect(() => retainedCut({ ...request, allowedAssetIds: ["different"] }, selection, timeline)).toThrow("授权");
	expect(() => retainedCut({ ...request, excludedAssetIds: ["seg0"] }, selection, timeline)).toThrow("授权");
	expect(() => retainedCut(request, selection, { ...timeline, endSec: 2 })).toThrow("时间窗");
});

test("two audio-located segments preserve the first track, recover a lost receipt, then finalize", () => {
	let cp = resumeWorkflow(undefined, input);
	let prior: SemanticArrangement | undefined;
	for (const i of [0, 1]) {
		const { plan, arrangement } = prepare(i, prior);
		const { segment } = plan;
		const patch = { segment: arrangement.segments.at(-1) };
		if (prior) expect(arrangement.segments[0]).toEqual(prior.segments[0]);
		expect(patch.segment!.subtitles[0].timeline.startSec).toBe(i + 0.15);
		expect(patch.segment!.timeline.startSec).toBe(i + 0.15);
		expect(arrangement.copy.text).toBe(copy.text.slice(0, segment.range.end));
		advance(cp, { type: "plan", segmentId: segment.id, detail: plan, range: segment.range, text: segment.text });
		const baseline = "rev" + i;
		advance(cp, { type: "submit", baseline, patch });
		const fingerprint = cp.core.proposal!.fingerprint;
		const write = { type: "write", actor: "main", operationId: "op" + i, baseline, fingerprint, patch } as const;
		expect(() => advance(cp, write)).toThrow();
		reportProgress(cp, { status: "passed", detail: "核实了指向的区间", fingerprint, evidence: [], state: session });
		expect(() => advance(cp, { ...write, patch: { changed: true } })).toThrow();
		advance(cp, write);
		if (!i) {
			cp = resumeWorkflow(structuredClone(cp), { ...input, attempt: 2 });
			expect(cp.core.phase).toBe("reconciling");
			expect(() => advance(cp, write)).toThrow();
		}
		expect(cp.core.cursor).toBe(segment.range.start);
		confirmWrite(cp, "rev" + (i + 1));
		expect(cp.core.cursor).toBe(segment.range.end);
		prior = arrangement;
	}
	expect(cp.core.phase).toBe("finalizing");
	advance(cp, { type: "finalize", baseline: "rev2", operationId: "r" });
	expect(cp.core.pending?.final).toBeTrue();
	const final = cp.core.pending!;
	advance(cp, { type: "receipt", result: "absent", operationId: final.operationId, fingerprint: final.fingerprint });
	expect(() => requireWriteRetry(cp.core)).toThrow("重试写入");
	advance(cp, { type: "pause", kind: "blocked", reason: "确认最终保存" });
	cp = resumeWorkflow(structuredClone(cp), { ...input, attempt: 3 });
	expect(() => requireWriteRetry(cp.core, false)).toThrow("重试写入");
	requireWriteRetry(cp.core, true);
	expect(() => advance(cp, { type: "finalize", baseline: "rev2", operationId: "other" })).toThrow();
	advance(cp, { type: "finalize", baseline: "rev2", operationId: "r" });
	confirmWrite(cp, "final-revision");
	expect(cp.core.phase).toBe("completed");
	expect(cp.core.receipts).toHaveLength(3);
});

test("missing waits for a scoped answer, ordinary recovery preserves budgets and timeout restart resets only active usage", () => {
	let cp = resumeWorkflow(undefined, input);
	cp.session = session;
	cp.elapsedMs = 49_000;
	advance(cp, { type: "pause", kind: "missing", reason: "缺少要求的画面" });
	expect(() => resumeWorkflow(cp, input)).toThrow();
	cp = resumeWorkflow(cp, { ...input, attempt: 2 }, "已补充素材");
	expect(cp.session!.budget).toEqual(session.budget);
	expect(cp.elapsedMs).toBe(49_000);
	advance(cp, { type: "pause", kind: "timeout", reason: "超时" });
	expect(() => resumeWorkflow(cp, { ...input, attempt: 3 }, "继续")).toThrow();
	cp = resumeWorkflow(cp, { ...input, attempt: 3 }, "重新开始", true);
	expect(cp.elapsedMs).toBe(0);
	expect(cp.session!.budget).toEqual({ main: {}, editor: {} });
	expect(cp.sessions[0]).toEqual(session);
});
