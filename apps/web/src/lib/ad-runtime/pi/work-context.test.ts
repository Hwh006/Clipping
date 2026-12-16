import { test, expect } from "bun:test";
import { Type } from "@earendil-works/pi-ai";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { WorkContext } from "../../../../../../rust/ad-script/working-context";
import { createCodexPiModel } from "./codex-provider";
import { createDeepSeekPiModel } from "./model-provider";
import { runOpenCutPi, type PiBusinessTool } from "./session";
import { openWorkContext } from "./work-context";

const source = { assetId: "C01", publishedRunId: "v1" };
const frames = [0, 1].map(id => ({ ...source, id, frameAtSec: id * 2, requestedAtSec: id * 2, frameRef: "frame-" + id }));
const images = frames.map(({ id }) => ({ type: "image" as const, mimeType: "image/jpeg", data: id ? "YQ==" : "Yg==" }));
const receipt = { status: "completed" as const, images, value: { frames, newImageIds: [0, 1] } };
const call = { name: "get_frames", stage: "execute_current", callId: "read-01", args: { ...source, times: [0, 2] } };

async function withTask(run: (work: WorkContext, saved: string[]) => Promise<void>) {
	const home = process.env.OPENCUT_AD_HOME;
	const root = await mkdtemp(join(tmpdir(), "oc-history-"));
	process.env.OPENCUT_AD_HOME = join(root, "library");
	const saved: string[] = [];
	try {
		await run({
			projectId: "p", runId: "r", taskId: "t", role: "editor", generation: 1, revision: 1, planId: "plan-01",
			authorization: "scope-v1", onModelDispatch() {}, onToolDispatch() {}, remainingBudget: () => ({}),
			onDocument(id) { saved.push(id); },
			validateSource: ref => ref.publishedRunId === "v1", validateFrame: f => f.frameRef === "frame-" + f.frameAtSec / 2,
		}, saved);
	} finally {
		if (home !== undefined) process.env.OPENCUT_AD_HOME = home;
		else delete process.env.OPENCUT_AD_HOME;
		await rm(root, { recursive: true, force: true });
	}
}

async function untilSaved({ saved, count }: { saved: string[]; count: number }) {
	for (let i = 0; i < 100 && saved.length < count; i++) await delay(10);
	expect(saved.length).toBe(count);
}

test("immutable results replay by identity, recheck source version and require exact handoff scope", () =>
	withTask(async (work, saved) => {
		const archive = await openWorkContext({ work });
		const docId = archive.record({ call, result: receipt });
		expect(archive.docs.get(docId)?.body).toBeDefined();
		expect(archive.record({ call, result: receipt })).toBe(docId);
		expect(() => archive.record({ call, result: { ...receipt, value: "stale" } })).toThrow("原证据");
		expect((await archive.read({ docId })).images).toEqual(images);
		await untilSaved({ saved, count: 1 });
		expect(archive.docs.get(docId)?.body).toBeUndefined();
		const restored = await openWorkContext({ work: { ...work, role: "main", generation: 2, sharedRefs: saved } });
		const page = restored.search({ assetId: "C01", sourceIn: 1, sourceOut: 3, tool: "get_frames" });
		expect(page.results.map(row => row.docId)).toEqual([docId]);
		const subset = await restored.read({ docId, sourceIn: 1, sourceOut: 3 });
		expect(subset.images).toEqual(images.slice(1));
		expect(subset.frames).toEqual(frames.slice(1));
		for (const changes of [{ role: "main" as const }, { projectId: "elsewhere" }, { taskId: "different" },
			{ authorization: "other" }, { validateSource: () => false }]) {
			const denied = await openWorkContext({ work: { ...work, ...changes } });
			expect(denied.search({}).results).toEqual([]);
			await expect(denied.read({ docId })).rejects.toThrow("范围");
		}
		const stale = await openWorkContext({ work: { ...work, validateFrame: () => false } });
		await expect(stale.read({ docId })).rejects.toThrow("版本");
	}));

test("original candidates, frames, compacted history and read-only replay use the actual Codex dispatch", () =>
	withTask(async (work, saved) => {
		const modelCalls: string[] = [], tools: string[] = [], dispatches: number[] = [];
		const model = await createCodexPiModel({
			route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false },
			invoke: async ({ prompt, images }) => {
				const i = modelCalls.push(prompt);
				dispatches.push(images?.length ?? 0);
				if (i > 1) await untilSaved({ saved, count: i - 1 });
				const choose = (tool: string) => (args: object) => ({ tool, arguments_json: JSON.stringify(args), text: null });
				if (i === 1) return choose("clip_search")({});
				if (i === 2) return choose("get_frames")({ observation: "检索到 C01，需要核对动作" });
				if (i === 3) return choose("search_tool_results")({ observation: "仍在对位，退回", tool: "get_frames" });
				if (i === 4) return choose("read_tool_result")({ docId: saved[1], sourceIn: 1 });
				return choose("done")({});
			},
		});
		const business = (name: string) => (value: PiBusinessTool["execute"]): PiBusinessTool => ({
			name, label: name, description: name, stages: ["execute_current"],
			parameters: Type.Object({ observation: Type.Optional(Type.String()) }), execute: value,
		});
		const result = await runOpenCutPi({
			...model, terminalStage: "handoff", message: "当前 Plan", initialStage: "execute_current", systemPrompt: "按实帧判断",
			workContext: { ...work, historyTokenLimit: 1, onToolDispatch: name => tools.push(name) },
			tools: [
				business("clip_search")(async () => ({ status: "completed", value: { candidates: [
					{ ...source, ranges: [], description: "仅本次搜索含完整候选".repeat(2000) },
				] } })),
				business("get_frames")(async () => receipt),
				business("done")(async () => ({ status: "completed", value: "ok", nextStage: "handoff" })),
			],
		});
		expect(result.error).toBeUndefined();
		expect(result.reason).toBe("complete");
		expect(tools).toEqual(["clip_search", "get_frames", "search_tool_results", "read_tool_result", "done"]);
		expect(modelCalls).toHaveLength(5);
		expect(modelCalls[1]).toContain("仅本次搜索含完整候选");
		expect(modelCalls.slice(2).join("")).not.toContain("仅本次搜索含完整候选");
		expect(modelCalls[4]).toContain("仍在对位，退回");
		expect(result.used.requests[3].coveredEventIds.length).toBeGreaterThan(1);
		expect(result.used.requests[4].historyChars).toBeLessThan(result.used.requests[4].fullHistoryChars);
		expect(dispatches).toEqual([0, 0, 2, 0, 1]);
		await untilSaved({ saved, count: 5 });
		const resume = { ...work, sharedRefs: saved, generation: 2 };
		const restored = await openWorkContext({ work: resume, message: "当前 Plan" });
		expect(restored.previous.some(s => s.decision.includes("仍在对位"))).toBe(true);
		expect((await openWorkContext({ work: resume, message: "改变了要求" })).previous).toEqual([]);
		expect((await openWorkContext({ work: { ...resume, revision: 2 }, message: "当前 Plan" })).previous).toEqual([]);
	}));

test("only a release decision can unblock excessive pinned evidence, without restoring it under a new plan", () =>
	withTask(async (work, saved) => {
		const archive = await openWorkContext({ work });
		const pinned = archive.record({ call: { ...call, name: "clip_search" }, result: { status: "completed", value: { description: "受保护的候选".repeat(5000) } } });
		archive.record({ call: { ...call, callId: "decision", name: "retain", args: { retainRefs: [pinned] } }, result: { status: "completed", value: {} } });
		await untilSaved({ saved, count: 2 });
		const context = { ...work, sharedRefs: saved, generation: 2 };
		expect((await openWorkContext({ work: context })).retained.has(pinned)).toBe(true);
		expect((await openWorkContext({ work: { ...context, revision: 2 } })).retained.size).toBe(0);
		const prompts: string[] = [];
		const { model, modelRuntime } = await createCodexPiModel({
			route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false },
			invoke: async ({ prompt }) => {
				if (prompts.push(prompt) === 1) return { tool: "search_tool_results", arguments_json: JSON.stringify({ releaseRefs: [pinned] }), text: null };
				return { tool: "done", arguments_json: "{}", text: null };
			},
		});
		const result = await runOpenCutPi({
			modelRuntime, model: { ...model, contextWindow: 24000 }, workContext: context,
			initialStage: "execute_current", terminalStage: "handoff", message: "当前任务", systemPrompt: "执行",
			tools: [{ name: "done", stages: ["execute_current"], description: "交接", label: "交接",
				parameters: Type.Object({}), execute: async () => ({ status: "completed", value: null, nextStage: "handoff" }) }],
		});
		expect(result.reason).toBe("complete");
		expect(result.used.requests[0].capacityShortfall).toBeGreaterThan(0);
		expect(JSON.parse(prompts[0]).active_tools.map((t: { name: string }) => t.name)).toEqual(["search_tool_results"]);
		expect(prompts[1]).toContain("当前任务");
		expect(prompts[1]).not.toContain("受保护的候选");
		await untilSaved({ saved, count: 4 });
	}));

test("native transport preserves paired calls and attaches each recalled image exactly once", () =>
	withTask(async (work, saved) => {
		const archive = await openWorkContext({ work });
		const docId = archive.record({ call, result: receipt });
		await untilSaved({ saved, count: 1 });
		const requests: string[] = [];
		const request = Object.assign(async (...[, init]: Parameters<typeof fetch>) => {
			const index = requests.push(String(init?.body));
			const name = index === 3 ? "done" : "read_tool_result";
			const args = name === "done" ? {} : { docId };
			const tool_calls = [{ index: 0, id: "native-" + index, type: "function", function: { name, arguments: JSON.stringify(args) } }];
			const chunk = ({ delta, finish_reason }: { delta: object; finish_reason: string | null }) => "data: " + JSON.stringify({
				id: "test", model: "deepseek-flash", choices: [{ index: 0, delta, finish_reason }],
			}) + "\n\n";
			return new Response(chunk({ delta: { tool_calls }, finish_reason: null }) + chunk({ delta: {}, finish_reason: "tool_calls" }) + "data: [DONE]\n\n", {
				headers: { "Content-Type": "text/event-stream" },
			});
		}, { preconnect: () => {} });
		const model = await createDeepSeekPiModel({ modelId: "deepseek-flash", key: "fixture-key", request });
		const result = await runOpenCutPi({
			...model, initialStage: "reflect", terminalStage: "handoff", message: "复核", systemPrompt: "只看同源画面",
			workContext: { ...work, role: "main", sharedRefs: saved },
			tools: [{ name: "done", stages: ["reflect"], description: "交接", label: "交接",
				parameters: Type.Object({}), execute: async () => ({ status: "completed", value: null, nextStage: "handoff" }) }],
		});
		expect(result.reason).toBe("complete");
		expect(requests).toHaveLength(3);
		expect(requests[2].match(/data:image\/jpeg/g)).toHaveLength(2);
		expect(requests[2]).toContain("visibleImageIds");
		expect(requests[2]).toContain("native-1");
		expect(requests[2]).toContain("native-2");
		expect(result.used.requests[2].serializedChars).toBeGreaterThan(0);
		await untilSaved({ saved, count: 4 });
	}));

test("a dropped initial attachment cannot silently authorize Reflect or charge a provider round", () =>
	withTask(async (work) => {
		let dispatched = 0;
		const model = await createCodexPiModel({
			route: { provider: "codex", mediaModel: "fixture", revision: "fixture", legacyMedia: false },
			invoke: async () => { throw new Error("Unexpected dispatch"); },
		});
		const result = await runOpenCutPi({
			...model, initialStage: "reflect", systemPrompt: "复核", tools: [],
			workContext: { ...work, role: "main", onModelDispatch: () => { dispatched++; } },
			message: JSON.stringify({ frames, newImageIds: [0, 1] }) + "\n\n[Image omitted: malformed]",
		});
		expect(result.reason).toBe("model-error");
		expect(result.error).toContain("附件数量不符");
		expect(dispatched).toBe(0);
	}));
