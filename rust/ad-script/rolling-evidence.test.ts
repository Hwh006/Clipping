import { expect, test } from "bun:test";
import { chargeEditorialRound, type CurrentInput, type RollingSession } from "./rolling-agent";
import { RollingEvidence, type RollingMedia, type Submission } from "./rolling-evidence";

const input: CurrentInput = {
	projectId: "project", taskId: "task", runId: "run", attempt: 1, skuId: "sku", planId: "plan", revision: 1,
	segment: { id: "s", text: "展示包装", meaning: "静态", range: { start: 0, end: 4 }, criteriaRevision: 1,
		targets: [{ id: "t", description: "包装外观", tags: [], level: "must" }] },
	instruction: "展示包装", mode: "generate", copyRevision: 1, window: { startSec: 0, endSec: 3, basis: "estimated" },
};
const source = { assetId: "one", publishedRunId: "v1" };
const asset = { ...source, sourceName: "包装.mp4", durationSec: 9, summary: "包装", ranges: [] };
const index = { publishRevision: "catalog", queryId: "query", candidates: [asset] };
const pixels = new Uint8Array([255, 216, 255, 217]);
const media: RollingMedia = {
	async index() { return index; },
	async search() { return { ...index, candidates: [] }; },
	async read(_asset, times) {
		return times.map(time => ({ requestedAtSec: time, frameAtSec: time + 0.01, frameRef: "frame-" + time, bytes: pixels }));
	},
	async restore() { return pixels; },
	validateSource: ref => ref.assetId === source.assetId && ref.publishedRunId === source.publishedRunId,
	validateFrame: ref => ref.assetId === source.assetId && ref.publishedRunId === source.publishedRunId,
	inspect(_index, shot) {
		if (shot.assetId !== asset.assetId || shot.publishedRunId !== asset.publishedRunId) throw new Error("原片版本不符。");
		return { asset, identity: { ...shot, skuId: input.skuId, clipId: "clip", sourceFingerprint: "hash", sourceName: asset.sourceName } };
	},
};
const signal = new AbortController().signal;
const proposal = (evidenceIds: number[] = []): Submission => ({
	pictures: [{ ...source, targetIds: ["t"], sourceIn: 2, sourceOut: 2.3, evidenceIds, description: "静止", reason: "可见" }],
	detail: "可辨", coverage: [{ targetId: "t", status: "covered", detail: "包装" }],
});
const editor = (state?: RollingSession) => new RollingEvidence({ role: "editor", input: { ...input, state } }, media, () => {});

test("only failed reads still valid for this plan, version and grant become recovery leads", () => {
	const first = editor();
	for (const data of [{ ...source, times: [1, 2], observation: "历史推测" },
		{ ...source, times: [10] }, { ...source, publishedRunId: "old", times: [1] }])
		first.record({ name: "get_frames", status: "error", data });
	const next = { ...input, attempt: 2, state: first.state };
	const view = (current: CurrentInput, library = media) =>
		new RollingEvidence({ role: "editor", input: current }, library, () => {}).message([], index);
	const snapshot = view(next);
	expect(snapshot.lastError?.data).toBeUndefined();
	expect("previousFrameFailures" in snapshot && snapshot.previousFrameFailures).toEqual({ attempt: 1,
		requests: [{ ...source, sourceName: asset.sourceName, times: [1, 2] }] });
	for (const stale of [view({ ...next, revision: 2 }), view({ ...next, planId: "other" }),
		view(next, { ...media, validateSource: () => false }), view({ ...next, attempt: 1 })])
		expect(stale).not.toHaveProperty("previousFrameFailures", expect.anything());
	first.record({ name: "get_frames", status: "completed", data: { ...source, times: [1] } });
	expect(view(next)).not.toHaveProperty("previousFrameFailures", expect.anything());
});

test("a revision keeps charged calls and models, each role has a separate renewal", async () => {
	const first = editor(chargeEditorialRound());
	first.charge("model");
	for (let i = 0; i < 4; i++) first.charge("get_frames", 8);
	expect(first.renewed).toEqual(["frames"]);
	expect(first.budget().remaining).toEqual({ model: 23, frames: 32, get_frames: 1 });
	const next = new RollingEvidence({ role: "editor", input: { ...input, state: first.state, revision: 2 } }, media, () => {});
	next.charge("get_frames", 1);
	expect(next.renewed).toEqual(["get_frames"]);
	expect(next.budget().remaining).toEqual({ model: 23, frames: 31, get_frames: 5 });
	expect(() => next.charge("get_frames", 9)).toThrow("8");
	expect(next.state.budget.main).toEqual({});
	for (let i = 0; i < 10; i++) next.charge("clip_search");
	expect(next.exhausted).toEqual(["clip_search"]);
	expect(() => next.charge("model")).toThrow("等待用户");
	expect(next.state.budget.editor.clip_search).toBe(10);
	expect(next.state.events.filter(e => e.status === "renewed")).toHaveLength(3);
	expect(() => new RollingEvidence({ role: "editor", input: { ...input, state: next.state, taskId: "other" } }, media, () => {}))
		.toThrow("检查点");
});

test("empty searches, out-of-bounds reads and failed frame tools do not decide missing or force a new strategy", async () => {
	const current = editor();
	for (let i = 0; i < 2; i++) {
		const receipt = await current.search({ terms: ["同词"], targetId: "t" }, signal);
		expect(receipt.matchCount).toBe(0);
	}
	expect(current.state.events).toEqual([]);
	expect(() => current.progress({ status: "missing", targetId: "t", detail: "缺少展示" })).toThrow("已查范围");
	expect(current.progress({ status: "missing", targetId: "t", detail: "缺少展示", searchedScope: "两次同词查询" }).status)
		.toEqual("missing");
	await expect(current.read({ ...source, times: [9] }, signal)).rejects.toThrow("[0, 9)");
	await expect(current.read({ ...source, publishedRunId: "revoked", times: [0] }, signal)).rejects.toThrow("版本不可用");
	const read = await current.read({ ...source, times: [0, 1, 2, 3, 4, 5, 6, 7] }, signal);
	expect(read.value.newImageIds).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
	expect(read.images.length).toBe(8);
	expect(read.value).not.toHaveProperty("candidates");
	expect(JSON.stringify(current.state)).not.toContain("bytes");
	await expect(current.submit(proposal([10]), signal)).rejects.toThrow("帧 #10");
	expect((await current.submit(proposal(), signal)).pictures[0].evidence).toEqual([]);
	expect(() => current.verdict({ status: "passed", detail: "ok", evidenceIds: [3] })).toThrow("无权");
});

test("review distinguishes reference and playback images, preserves evidence after failed reopen and lets main supplement", async () => {
	const current = editor();
	await current.read({ ...source, times: [1.7, 2.1] }, signal);
	const selection = await current.submit(proposal([1, 2]), signal);
	expect(selection.pictures[0].evidence.map(f => f.playbackRole)).toEqual(["reference", "playback"]);
	const command = { role: "main" as const, input: { ...input, state: current.state, fingerprint: "fp",
		selection, proposal: {}, timeline: [] } };
	const driver = new RollingEvidence(command, { ...media, restore: async ref => ref.id === 1 ? pixels : undefined }, () => {});
	const restored = await driver.restore(index, signal);
	expect(restored.frames.map(f => f.id)).toEqual([1]);
	expect(restored.images).toEqual([pixels]);
	expect(() => driver.reviewEvidence([2], true)).toThrow("有效图像");
	expect(() => driver.reviewEvidence([1], true)).toThrow("采用区间");
	expect(driver.verdict({ status: "needs_evidence", detail: "缺少剪入区间", evidenceIds: [1] }).status).toBe("needs_evidence");
	await expect(driver.read({ ...source, assetId: "another", times: [2] }, signal)).rejects.toThrow("同源");
	expect((await driver.read({ ...source, times: [2.2] }, signal)).value.newImageIds).toEqual([3]);
	expect(driver.verdict({ status: "passed", detail: "包装稳定可见", evidenceIds: [3] })).toMatchObject({
		status: "passed", fingerprint: "fp", evidence: [{ ...source, frameAtSec: 2.21, playbackRole: "playback" }],
	});
	expect(() => driver.verdict({ status: "failed", detail: "不合适", evidenceIds: [] })).toThrow("下一步");
});

test("historical targets may reuse local frame numbers without overwriting either restored image", async () => {
	const current = editor();
	await current.read({ ...source, times: [2.1, 2.2] }, signal);
	const selection = await current.submit(proposal([1, 2]), signal);
	const [first, second] = selection.pictures[0].evidence;
	first.id = second.id = 0;
	const review = new RollingEvidence({ role: "main", input: {
		...input, selection, mode: "adjust", fingerprint: "old", proposal: {}, timeline: [],
	} }, media, () => {});
	const restored = await review.restore(index, signal);
	expect(restored.frames.map(frame => frame.id)).toEqual([0, 1]);
	expect(review.reviewEvidence([0, 1], true).map(f => f.frameAtSec)).toEqual([first.frameAtSec, second.frameAtSec]);
	expect(first.id).toBe(second.id);
});
