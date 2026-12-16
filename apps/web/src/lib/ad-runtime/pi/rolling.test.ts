import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RollingMedia } from "../../../../../../rust/ad-script/rolling-evidence";
import { selectionSkill, type CurrentInput, type RollingSession } from "../../../../../../rust/ad-script/rolling-agent";
import { advance, reportProgress, resumeWorkflow } from "../../../../../../rust/ad-script/rolling-workflow";
import { localAiSettings } from "../ai-settings-server";
import { rollingSkillPrompt } from "../skills-server";
import { createCodexPiModel } from "./codex-provider";
import * as provider from "./model-provider";
import { driveRollingAgent, runRollingAgent } from "./rolling";
import { selectPiSegment } from "./segment";

const input: CurrentInput = {
	projectId: "p", taskId: "t", runId: "r", skuId: "sku", attempt: 1, planId: "plan", revision: 1,
	segment: { id: "s", criteriaRevision: 1, meaning: "展示", text: "挂在冰箱", range: { start: 0, end: 4 },
		targets: [{ id: "goal", level: "must", tags: [], description: "松手后吸附" }] },
	instruction: "生成", mode: "generate", copyRevision: 1,
};
const source = { assetId: "asset", publishedRunId: "v1" };
const asset = { ...source, durationSec: 8, sourceName: "实拍", summary: "检索结果描述", ranges: [] };
const index = { publishRevision: "pub", queryId: "q", candidates: [asset] };
// A real 16x16 JPEG passes Pi's prompt-image decoder.
const bytes = Buffer.from("/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJ/AB//Z", "base64");
const media: RollingMedia = {
	index: async () => index,
	search: async terms => ({ ...index, candidates: terms[0] === "empty" ? [] : [asset] }),
	inspect(...[, { assetId, publishedRunId, sourceIn, sourceOut }]) {
		return { asset, identity: { assetId, publishedRunId, sourceIn, sourceOut, skuId: input.skuId,
			clipId: "clip", sourceName: asset.sourceName, sourceFingerprint: "original" } };
	},
	async read(...[, times]) {
		return times.map(t => ({ frameRef: "/fixture/" + t, frameAtSec: t, requestedAtSec: t, bytes }));
	},
	restore: async () => bytes, validateFrame: () => true, validateSource: () => true,
};

async function mockModel({ steps, observe }: {
	steps: [string, object][];
	observe: (context: { prompt: string; systemPrompt: string; images: number; n: number }) => void;
}) {
	let n = 0;
	const model = await createCodexPiModel({
		requireActiveTool: true,
		route: { provider: "codex", revision: "mock", chatModel: "mock", mediaModel: "mock", legacyMedia: false },
		invoke: async ({ prompt, systemPrompt = "", images }) => {
			observe({ prompt, systemPrompt, images: images?.length ?? 0, n });
			if (!steps[n]) throw new Error("意外的额外模型轮次");
			const [tool, args] = steps[n++];
			return { tool, arguments_json: JSON.stringify(args), text: null };
		},
	});
	return { status: "ready" as const, ...model };
}

test("segment search and editor use the media route while Reflect keeps the chat model and effort", async () => {
	const request = new Request("http://localhost/");
	const options = { request, signal: request.signal, checkpoint: () => {} };
	const route = spyOn(localAiSettings(), "aiRouteForRequest").mockResolvedValue({
		provider: "codex", revision: "accepted", legacyMedia: false,
		chatModel: "gpt-chat", reasoningEffort: "high", mediaModel: "gpt-media", mediaReasoningEffort: "default",
	});
	const resolve = spyOn(provider, "resolvePiModel").mockResolvedValue({
		status: "unavailable", provider: "codex", reason: "stop after routing",
	});
	try {
		await expect(selectPiSegment({ request, projectId: input.projectId, body: {
			selectionMode: "adjust", selectionPurpose: "project_search_assets",
		} })).rejects.toThrow("stop after routing");
		await expect(runRollingAgent({ ...options, command: { role: "editor", input } })).rejects.toThrow("stop after routing");
		const selection = { ...input, segmentId: input.segment.id, criteriaRevision: 1, pictures: [], coverage: [] };
		await expect(runRollingAgent({ ...options, command: { role: "main",
			input: { ...input, selection, fingerprint: "fp", timeline: [], proposal: {} },
		} })).rejects.toThrow("stop after routing");
		expect(resolve.mock.calls.map(([r]) => [r.chatModel, r.reasoningEffort])).toEqual([
			["gpt-media", "default"], ["gpt-media", "default"], ["gpt-chat", "high"],
		]);
	} finally {
		resolve.mockRestore();
		route.mockRestore();
	}
});

test("editor loads the current tools and adds recovery instructions when continuing or receiving feedback", () => {
	const first = selectionSkill(input, rollingSkillPrompt);
	expect(first).toContain("【search.md】");
	expect(first).toContain("【boundaries.md】");
	expect(first).toContain("startOffsetSec");
	expect(first).toContain("cues");
	expect(first).not.toMatch(/【recovery.md】|directClip|selectionReason|canOmitSupport|resolve|N3|N4/);
	for (const change of [{ attempt: 2 }, { revision: 2 }, { feedback: { nextCheck: "复查松手后状态" } }]) {
		expect(selectionSkill({ ...input, ...change }, rollingSkillPrompt)).toContain("【recovery.md】");
	}
});

test("the editor sees the decode cause, recovers real cached images and charges each requested time once", async () => {
	const root = await mkdtemp(join(tmpdir(), "opencut-frame-recovery-"));
	const previous = process.env.OPENCUT_AD_HOME;
	process.env.OPENCUT_AD_HOME = join(root, "library");
	try {
		const calls: number[][] = [];
		const decodeIssue = { code: "FFMPEG_UNAVAILABLE", detail: "找不到 FFmpeg" };
		const ready = await mockModel({ steps: [
			["get_frames", { ...source, times: [0.1] }],
			["get_frames", { ...source, times: [1, 1.1, 2] }],
			["submit_proposal", {
				pictures: [{ ...source, sourceIn: 0.9, sourceOut: 1.2, targetIds: ["goal"], evidenceIds: [1],
					description: "已读展示", reason: "仅供复核" }],
				coverage: [{ targetId: "goal", status: "covered", detail: "已核对" }], detail: "交回复核",
			}],
		], observe({ prompt, images, n }) {
			if (n === 1) {
				expect(prompt).toContain("找不到 FFmpeg");
				expect(prompt).toContain("retryable");
				expect(images).toBe(0);
			}
			if (n === 2) {
				expect(prompt).toContain("cachedAtSec");
				expect(prompt).toContain("missingTimes");
				expect(images).toBe(1);
			}
		} });
		const cut = await driveRollingAgent({
			command: { role: "editor", input }, ready, signal: new AbortController().signal, checkpoint: () => {},
			media: { ...media, async read(_asset, times) {
				calls.push(times);
				return times.map(requestedAtSec => requestedAtSec >= 1 && requestedAtSec < 1.3
					? { requestedAtSec, frameAtSec: 1.3, frameRef: "/fixture/1.3", bytes, decodeIssue }
					: { requestedAtSec, frameAtSec: null, frameRef: null, decodeIssue });
			} },
		});
		if (cut.status !== "proposed") throw new Error(cut.status + " " + cut.detail);
		expect(calls).toEqual([[0.1], [1, 1.1, 2]]);
		expect(cut.state.budget.editor).toMatchObject({ get_frames: 2, frames: 4 });
		expect(cut.state.frames).toHaveLength(1);
		expect(cut.state.events.find(e => e.name === "get_frames" && e.status === "error")?.detail).toContain("0.1");
		expect(cut.selection.pictures[0].evidence[0]).toMatchObject({ frameAtSec: 1.3, playbackRole: "reference" });
	} finally {
		if (previous === undefined) delete process.env.OPENCUT_AD_HOME;
		else process.env.OPENCUT_AD_HOME = previous;
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	}
});

test("blocked Execute resumes after five failed reads, preserving the plan and spending only newly chosen frames", async () => {
	const root = await mkdtemp(join(tmpdir(), "opencut-resume-"));
	const previous = process.env.OPENCUT_AD_HOME;
	process.env.OPENCUT_AD_HOME = join(root, "library");
	try {
		const signal = new AbortController().signal;
		const { projectId, taskId, runId, segment, copyRevision } = input;
		const binding = { projectId, taskId, runId, copyRevision, mode: "generate" as const, sceneId: "scene",
			manuscript: segment.text, attempt: 2 };
		const cp = resumeWorkflow(undefined, binding);
		advance(cp, { type: "plan", segmentId: segment.id, range: segment.range, text: segment.text, detail: segment });
		const current = { ...input, attempt: binding.attempt, planId: cp.core.plan!.id,
			cues: [{ targetId: "goal", startSec: 0.08, endSec: 4.96 }] };
		const requests: [string, object][] = [8, 8, 6, 6, 4].map((length, i) => ["get_frames",
			{ ...source, times: Array.from({ length }, (_, n) => i + n / 10) }]);
		const failed = await driveRollingAgent({
			command: { role: "editor", input: current }, signal, checkpoint: () => {},
			media: { ...media, async read() { throw new Error("解码失败"); } },
			ready: await mockModel({ steps: [...requests, ["report_progress",
				{ status: "blocked", targetId: "goal", detail: "取帧失败" }]], observe() {} }),
		});
		expect(failed.status).toBe("blocked");
		expect(() => reportProgress(cp, failed)).toThrow("取帧失败");
		advance(cp, { type: "pause", kind: "blocked", reason: failed.detail });
		const resumed = resumeWorkflow(structuredClone(cp), { ...binding, attempt: 3 });
		expect(resumed.core.phase).toBe("executing");
		expect(resumed.core.plan).toEqual(cp.core.plan);
		expect(resumed.session!.budget.editor).toMatchObject({ get_frames: 5, frames: 32 });
		const read = spyOn(media, "read");
		try {
			const cut = await driveRollingAgent({
				command: { role: "editor", input: { ...current, attempt: resumed.core.attempt, state: resumed.session,
					feedback: resumed.feedback } }, media, signal, checkpoint: () => {},
				ready: await mockModel({ steps: [
					["get_frames", { ...source, times: [0.25, 5.1] }],
					["submit_proposal", {
						pictures: [{ ...source, sourceIn: 0, sourceOut: 5.6, targetIds: ["goal"], evidenceIds: [1, 2],
							description: "实拍", reason: "看到目标" }],
						coverage: [{ targetId: "goal", status: "covered", detail: "已查证" }], detail: "交回复核",
					}],
				], observe({ prompt, images, n }) {
					if (n === 0) {
						const snapshot = JSON.parse(JSON.parse(prompt).history[0].content[0].text);
						expect(snapshot.previousFrameFailures.requests).toHaveLength(5);
						expect(snapshot.budget.remaining).toMatchObject({ get_frames: 5, frames: 32 });
						expect(snapshot.cues).toEqual(current.cues);
						expect(images).toBe(0);
					} else expect(images).toBe(2);
				} }),
			});
			if (cut.status !== "proposed") throw new Error(cut.status + " " + cut.detail);
			expect(read).toHaveBeenCalledTimes(1);
			expect(read.mock.calls[0][1]).toEqual([0.25, 5.1]);
			expect(cut.state.budget.editor).toMatchObject({ get_frames: 6, frames: 34 });
		} finally { read.mockRestore(); }
	} finally {
		if (previous === undefined) delete process.env.OPENCUT_AD_HOME;
		else process.env.OPENCUT_AD_HOME = previous;
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	}
});

test("Pi editor and main keep separate tools, image evidence, checkpoints and independent dispatch counts", async () => {
	const root = await mkdtemp(join(tmpdir(), "opencut-review-"));
	const previous = process.env.OPENCUT_AD_HOME;
	process.env.OPENCUT_AD_HOME = join(root, "library");
	try {
		const signal = new AbortController().signal;
		const snapshots: RollingSession[] = [];
		const checkpoint = (state: RollingSession) => snapshots.push(structuredClone(state));
		const search: [string, object] = ["clip_search", { targetId: "goal", terms: ["empty"] }];
		const ready = await mockModel({ steps: [
			search, search, search, search, search,
			["clip_search", { targetId: "goal", terms: ["冰箱"] }],
			["get_frames", { ...source, times: [9] }],
			["get_frames", { ...source, times: [1], retainRefs: [], releaseRefs: [] }],
			["submit_proposal", {
				pictures: [{ ...source, sourceIn: 0.2, sourceOut: 1.8, targetIds: ["goal"], evidenceIds: [1],
					description: "看到吸附", reason: "可见" }],
				coverage: [{ targetId: "goal", status: "covered", detail: "吸附" }], detail: "提交",
			}],
		], observe({ prompt, systemPrompt, images, n }) {
			expect(prompt).not.toContain("reflect_current");
			expect(systemPrompt).not.toContain("reflect_current");
			expect(systemPrompt.match(/【boundaries\.md】/g)).toHaveLength(1);
			expect(prompt).toContain("revise_plan");
			expect(prompt).toContain("read_tool_result");
			if (n === 8) {
				expect(images).toEqual(1);
				expect(prompt.match(/检索结果描述/g)).toHaveLength(1);
			}
		} });
		const cut = await driveRollingAgent({ command: { role: "editor", input }, ready, media, signal, checkpoint });
		if (cut.status !== "proposed") throw new Error(cut.status + " " + cut.detail);
		expect(cut.state.budget.editor).toEqual({ model: 9, clip_search: 6, get_frames: 2, frames: 2, submit_proposal: 1 });
		expect(cut.selection.pictures[0].evidence).toHaveLength(1);
		expect(cut.state.events.find(e => e.status === "completed" && e.name === "get_frames")?.data)
			.toEqual({ ...source, times: [1], retainRefs: [], releaseRefs: [] });
		expect(snapshots.some(s => s.events.some(e => e.status === "renewed" && e.name === "clip_search"))).toBe(true);
		expect(snapshots.some(s => s.events.some(e => e.status === "error" && e.name === "get_frames"))).toBe(true);
		const review = await mockModel({ steps: [
			["reflect_current", { status: "needs_evidence", detail: "仍需观察后续", evidenceIds: [1] }],
			["get_frames", { ...source, times: [2] }],
			["reflect_current", { status: "failed", pictureId: cut.selection.pictures[0].id,
				detail: "手再次介入", evidenceIds: [1, 2], nextCheck: "确认松手后的稳定状态" }],
		], observe({ prompt, systemPrompt, images, n }) {
			const names = JSON.parse(prompt).active_tools.map((tool: { name: string }) => tool.name);
			expect(names).toContain("reflect_current");
			expect(names).not.toContain("submit_proposal");
			expect(systemPrompt).not.toContain("【boundaries.md】");
			expect(systemPrompt).toContain("跨不同文案段复用");
			expect(systemPrompt).toContain("剪点外");
			expect(images).toBe(n === 2 ? 2 : 1);
			expect(prompt).toContain("previous-source");
		} });
		const result = await driveRollingAgent({
			command: { role: "main", input: { ...input, selection: cut.selection, state: cut.state,
				fingerprint: "fp", timeline: [{ assetId: "previous-source" }], proposal: { endSec: 1.6 } } },
			ready: review, media, signal, checkpoint,
		});
		if (result.status !== "failed") throw new Error(result.status + " " + result.detail);
		expect(result.detail).toContain("手再次介入");
		expect(result.state.budget.main).toEqual({ model: 3, reflect_current: 2, get_frames: 1, frames: 1 });
		expect(result.evidence.map(f => f.playbackRole)).toEqual(["playback", "reference"]);
	} finally {
		if (previous === undefined) delete process.env.OPENCUT_AD_HOME;
		else process.env.OPENCUT_AD_HOME = previous;
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	}
});
