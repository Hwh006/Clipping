import { expect, test } from "bun:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep, type JsonObject } from "@earendil-works/pi-ai";
import type { PictureTarget, SegmentSelection, UsedSemanticSource } from "../../../../../../rust/ad-script/semantic-cut";
import { patchSegmentVisualCriteria, type VisualCriteriaPatch } from "../../../../../../rust/ad-script/task-visual-criteria";
import type { ProductionVisualMemory } from "../../../../../../rust/ad-script/production-memory-conflict";
import { semanticSource, selectSemanticSegment } from "../../../../../../rust/ad-script/semantic-selection.mjs";
import { createCodexPiModel } from "./codex-provider";
import { drivePiSegment, readPiSegmentRules } from "./segment";

const crab = { assetId: "crab-source", publishedRunId: "n1-run", sourceName: "剪蟹.mov", durationSec: 3,
	summary: "剪蟹操作", ranges: [{ rangeId: "source-segment", sourceIn: 0, sourceOut: 3, description: "切壳", tags: [] }] };
const publication = {
	queryId: "query-v1", publishRevision: "catalog-v1", queryStatus: "succeeded",
	candidates: [crab], unprocessedAssetIds: [], matches: [{
		assetId: crab.assetId, publishRevision: crab.publishedRunId, segmentId: "source-segment", skuId: "sku",
		sourceFingerprint: "crab-sha", fromSec: 0, toSec: 3,
	}],
};
const picked = {
	assetId: crab.assetId, sourceIn: 0.5, sourceOut: 1.25,
	description: "切入后蟹壳分开", reason: "0.65 对位，0.9 刀刃切入，1.1 蟹壳分开", evidenceIds: [0, 1, 2],
};
const functionCall = (name: string, args: JsonObject, id: string) =>
	fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: "toolUse" });
const read = (times: number[], supplement: boolean, id: string) =>
	functionCall("get_frames", { assetId: crab.assetId, times, supplement }, id);
const resolve = (evidenceIds: number[], id: string) =>
	functionCall("resolve", { outcome: "covered", detail: "", pictures: [{ ...picked, evidenceIds }] }, id);

const projectSearchRequest = { selectionPurpose: "project_search_assets", selectionMode: "adjust" };

async function fixture({ steps, segmentId = "A", prior, usedSources, v33 = false, directClip = false, hits = 1, targetCount = 1, optionalSupport = false, codex, visualMemory, visual, projectSearch, emptyUntil = 0 }: {
	v33?: boolean; directClip?: boolean; hits?: number; targetCount?: number; optionalSupport?: boolean;
	projectSearch?: boolean; emptyUntil?: number;
	codex?: NonNullable<Parameters<typeof createCodexPiModel>[0]["invoke"]>;
	steps: FauxResponseStep[]; segmentId?: string;
	prior?: SegmentSelection;
	usedSources?: UsedSemanticSource[];
	visualMemory?: ProductionVisualMemory;
	visual?: VisualCriteriaPatch;
}) {
	const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
	const faux = fauxProvider();
	modelRuntime.registerNativeProvider(faux.provider);
	faux.setResponses(steps);
	const ready = { status: "ready" as const, ...(codex ? await createCodexPiModel({
		route: { provider: "codex", chatModel: "fixture", revision: "fixture", mediaModel: "fixture", legacyMedia: false },
		invoke: codex, requireActiveTool: true,
	}) : { model: faux.getModel(), modelRuntime }) };
	const sources = Array.from({ length: Math.min(hits - 1, 12) }, (_, i) => ({
		...crab, assetId: "extra-" + i, ranges: Array.from({ length: Math.floor((hits - 1) / 12) +
			(i < (hits - 1) % 12 ? 1 : 0) }, (_, n) => ({ ...crab.ranges[0], rangeId: "extra-" + i + "-" + n })),
	}));
	const catalog = { ...publication, candidates: [crab, ...sources] };
	const targets: PictureTarget[] = Array.from({ length: targetCount }, (_, i) => ({
		id: i ? "second" : "crab-target", description: "蟹壳从切入到分开", tags: [], level: "must",
	}));
	if (optionalSupport)
		targets.push({ id: "support", description: "展示剪切的使用体验", tags: [], level: "support" });
	const manuscript = "剪开蟹壳。";
	const segment = { id: segmentId, criteriaRevision: 1, text: manuscript, targets,
		range: { start: 0, end: manuscript.length }, meaning: "厨房剪刀操作" };
	const reads: Array<{ times: number[]; supplement: boolean; window?: { fromSec: number; toSec: number } }> = [];
	const searches: string[][] = [];
	const checkpoints: SegmentSelection[] = [];
	const rules = projectSearch ? readPiSegmentRules(projectSearchRequest) : undefined;
	const result = await drivePiSegment({
		ready, signal: new AbortController().signal, resources: rules?.resources,
		run: (decide, signal) => selectSemanticSegment({
			scope: { projectId: "P", taskId: "T", copyRevision: 1,
				...(rules && { protocol: "v3.3", directClip: true, skuId: "sku", mode: "adjust" }),
				...(v33 && { protocol: "v3.3", directClip, skuId: "sku", mode: "generate", storyboardVersion: "19" }) },
			segment: visual ? patchSegmentVisualCriteria(segment, "crab-target", 1, visual) : segment,
			manuscript, signal, skill: rules?.skill ?? {
				name: "clip-selection", version: "18", body: "用本次查片返回的 `assetId`、`publishedRunId` 和原片时码调用 `get_frames`。",
			},
			decide, prior, usedSources: usedSources as Parameters<typeof selectSemanticSegment>[0]["usedSources"],
			contextSegments: [], visualMemory, window: optionalSupport ? { startSec: 0, endSec: 0.75, basis: "estimated" } : undefined,
			repair: undefined, replaceSource: undefined,
			search: async ({ terms }: { terms: string[] }) => {
				searches.push(terms);
				return { ...catalog, queryId: "query-v" + searches.length, ...(searches.length <= emptyUntil && { candidates: [] }) };
			},
			readIndex: async () => catalog,
			restoreFrame: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
			readFrames: async ({ times, supplement, window }: typeof reads[number]) => {
				reads.push({ times, supplement, window });
				return times.map((at) => ({ requestedAtSec: at, frameAtSec: at + (supplement ? 0 : 0.05),
					frameRef: `/fixture/frame-${at}.jpg`, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }));
			},
			inspect: (index: typeof publication, source: typeof picked) => semanticSource({
				index, source, current: () => true, validateContinuousRange: () => ["source-segment"],
			}),
			checkpoint: (value: typeof checkpoints[number]) => { checkpoints.push(value); },
		}),
	});
	return { result, searches, reads, checkpoints, modelRequests: faux.state.callCount };
}

test("N4's first search sees the scoped visual decision and unchanged manuscript", async () => {
	const requirement = { id: "rule", revision: 2, content: "仅使用平视全景", scope: "开头", status: "effective" as const };
	const data = await fixture({ v33: true, visualMemory: { taskId: "T", effectiveRequirements: [requirement],
		confirmedDecisions: [{ questionId: "question", decision: "keep_requirement", requestQuote: "开头用近景",
			answerText: "确认沿用平视全景", requirement }] }, steps: [
		(context) => {
			const prompt = JSON.stringify(context.messages);
			expect(prompt).toContain("仅使用平视全景");
			expect(prompt).toContain("keep_requirement");
			expect(prompt).toContain("剪开蟹壳。");
			return functionCall("clip_search", { terms: ["切开蟹壳", "平视全景"] }, "query");
		},
		read([0.6, 0.85, 1.1], false, "read"),
		resolve([0, 1, 2], "resolve"),
		fauxAssistantMessage("查证完成"),
	] });
	expect(data.searches[0]).toEqual(["切开蟹壳", "平视全景"]);
});

test("N4 searches for the updated target while keeping the original manuscript", async () => {
	const visual = { description: "允许看到已经分开的蟹壳，无需展示切入过程。", searchTerms: ["已分开的蟹壳"] };
	const data = await fixture({ v33: true, visual, steps: [
		context => {
			const prompt = JSON.stringify(context);
			expect(prompt).toContain(visual.description);
			expect(prompt).toContain("userCriteriaRevision");
			expect(prompt).toContain("剪开蟹壳。");
			expect(prompt).not.toContain("蟹壳从切入到分开");
			return functionCall("clip_search", { terms: ["剪刀", "蟹壳"] }, "query");
		},
		read([0.6, 0.85, 1.1], false, "read"),
		resolve([0, 1, 2], "resolve"),
		fauxAssistantMessage("查证完成"),
	] });
	expect(data.searches[0]).toEqual(["已分开的蟹壳", "剪刀", "蟹壳"]);
	expect(data.result.selection.criteriaRevision).toBe(2);
});

test("Pi calls the actual segment engine one action at a time and sees validated frame bytes", async () => {
	const data = await fixture({ steps: [
		(context) => {
			expect(JSON.stringify(context)).not.toContain("publishedRunId");
			expect(JSON.stringify(context.messages)).toContain('\\"searched\\":false');
			return functionCall("clip_search", { terms: ["切开蟹壳"], gap: "还没有核对剪开的结果", nextCheck: "先找可见的切壳过程" }, "query");
		},
		read([0.6, 0.7, 0.8, 0.9, 1], false, "oversized-batch"),
		(context) => {
			expect(JSON.stringify(context.messages)).toContain('"code":"FRAME_BATCH_SIZE"');
			expect(JSON.stringify(context.messages)).toContain('"maxTimes":4');
			return read([0.75], true, "early-supplement");
		},
		(context) => {
			expect(JSON.stringify(context.messages)).toContain("补帧前请先");
			return read([0.6, 0.85], false, "coarse");
		},
		(context) => {
			const toolResult = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === "coarse");
			expect(toolResult?.role === "toolResult" && toolResult.content.filter((entry) => entry.type === "image")).toHaveLength(2);
			expect(JSON.stringify(toolResult)).toContain('"requestedAtSec":0.6,"frameAtSec":0.65');
			return resolve([0, 99], "invented-frame");
		},
		(context) => {
			expect(JSON.stringify(context.messages)).toContain("实帧 #99 未在本次读取中取得");
			return read([1.1], true, "supplement");
		},
		(context) => {
			const toolResult = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === "supplement");
			expect(toolResult?.role === "toolResult" && toolResult.content.filter((entry) => entry.type === "image")).toHaveLength(1);
			return resolve([0, 1, 2], "resolve");
		},
		fauxAssistantMessage("查证完成"),
	] });
	expect(data.searches).toEqual([["切开蟹壳"]]);
	expect(data.reads).toEqual([
		{ times: [0.6, 0.85], supplement: false, window: undefined },
		{ times: [1.1], supplement: true, window: { fromSec: 0.09999999999999998, toSec: 1.4 } },
	]);
	expect(data.result.selection.coverage).toEqual([{ targetId: "crab-target", pictureIds: ["picture-1"], status: "covered" }]);
	expect(data.result.selection).toMatchObject({ publishRevision: "catalog-v1", pictures: [{ source: {
		assetId: "crab-source", publishedRunId: "n1-run", sourceIn: 0.5, sourceOut: 1.25,
	}, evidence: [{ frameAtSec: 0.65 }, { frameAtSec: 0.9 }, { frameAtSec: 1.1 }] }] });
	expect(data.result.pi.events.filter(({ type }) => type === "model_request").at(-1)).toMatchObject({ stage: "resolved", tools: [] });
	expect(data.result.trace).toContainEqual({ targetId: "crab-target", tool: "agent_decision", round: 1,
		action: "clip_search", gap: "还没有核对剪开的结果", nextCheck: "先找可见的切壳过程" });
	expect(data.checkpoints.at(-1)).toEqual(data.result.selection);
	const resumed = await fixture({ steps: [], prior: data.checkpoints.at(-1) });
	expect(resumed.modelRequests).toBe(0);
	expect(resumed.reads).toHaveLength(0);
	expect(resumed.result.selection.pictures).toEqual(data.result.selection.pictures);
});

test("Pi can omit a redundant support target without starting a second search", async () => {
	const data = await fixture({ v33: true, optionalSupport: true, steps: [
		functionCall("clip_search", { terms: ["蟹壳"] }, "query"),
		read([0.6, 0.85, 1.1], false, "read"),
		resolve([0, 1, 2], "required"),
		functionCall("resolve", { outcome: "omitted", detail: "必要镜头已经看清剪开结果。", pictures: [] }, "optional"),
		fauxAssistantMessage("查证完成"),
	] });
	expect(data.searches).toEqual([["蟹壳"]]);
	expect(data.result.selection.coverage).toMatchObject([
		{ status: "covered" }, { targetId: "support", status: "omitted", detail: "必要镜头已经看清剪开结果。" },
	]);
});

test("the agent can retry a proposal after the tool returns the source conflict", async () => {
	const data = await fixture({
		segmentId: "B", usedSources: [{ assetId: crab.assetId, sourceFingerprint: "crab-sha", segmentId: "A", sourceIn: 0.4, sourceOut: 1.3 }],
		steps: [
			functionCall("clip_search", { terms: ["切壳"] }, "query"),
			read([0.6, 0.85, 1.6, 2], false, "coarse"),
			resolve([0, 1], "overlap"),
			(context) => {
				const reply = JSON.stringify(context.messages);
				expect(reply).toContain('"code":"SOURCE_OVERLAP"');
				expect(reply).toContain('"segmentId":"A","sourceIn":0.4,"sourceOut":1.3');
				return functionCall("resolve", { outcome: "covered", detail: "", pictures: [
					{ ...picked, sourceIn: 1.5, sourceOut: 2.2, evidenceIds: [2, 3] },
				] }, "nonoverlapping");
			},
			fauxAssistantMessage("查证完成"),
		],
	});
	expect(data.result.selection.coverage).toMatchObject([{ status: "covered" }]);
	expect(data.result.selection.pictures).toMatchObject([{ source: { sourceIn: 1.5, sourceOut: 2.2 } }]);
});

const searchCall = (term: string, id: string) => functionCall("clip_search", { terms: [term] }, id);
const idle = () => fauxAssistantMessage("我还没有发起下一步。");

test("project_search_assets has its own instructions and cache identity, leaving unmarked and pinned jobs intact", () => {
	const query = readPiSegmentRules(projectSearchRequest);
	expect(query.resources).toBeUndefined();
	expect(query.skill.name).toBe("project-asset-search");
	expect(readPiSegmentRules(projectSearchRequest, query.skill.fingerprint)).toEqual(query);
	const legacy = readPiSegmentRules({ selectionMode: "adjust" });
	expect(legacy.resources?.skills.map(skill => skill.name)).toEqual(["storyboard", "clip-selection"]);
	expect(query.skill.fingerprint).not.toBe(legacy.skill.fingerprint);
	expect(readPiSegmentRules(projectSearchRequest, legacy.skill.fingerprint).skill).toEqual(legacy.skill);
	expect(readPiSegmentRules({ ...projectSearchRequest, selectionMode: "generate" }).skill).toEqual(legacy.skill);
});

test("project_search_assets changes terms directly, validates real frames and never enters a separate review", async () => {
	const out = await fixture({ projectSearch: true, emptyUntil: 1, steps: [
		(context) => {
			const prompt = JSON.stringify(context);
			expect(prompt).toContain("只读查证");
			expect(prompt).not.toMatch(/N3|storyboard|n3Review|submit_proposal|revise_plan|skill_get/);
			return searchCall("分开", "first");
		},
		searchCall("切入", "retry"),
		(context) => {
			expect(JSON.stringify(context.messages)).toContain("query-v2");
			return functionCall("get_frames", { assetId: crab.assetId, rangeId: "source-segment", times: [0.6, 1.1],
				selectionReason: "核对从切入到分开的变化" }, "direct");
		},
		resolve([0, 99], "invalid-frame"),
		(context) => {
			expect(JSON.stringify(context.messages)).toContain("实帧 #99 未在本次读取中取得");
			return resolve([0, 1], "verified");
		},
		fauxAssistantMessage("完成"),
	] });
	expect(out.searches).toEqual([["分开"], ["切入"]]);
	expect(out.result.selection.coverage[0].status).toBe("covered");
	expect(out.result.selection.frameReads?.[0].queryId).toBe("query-v2");
	expect(JSON.stringify([out.result.pi.events, out.result.trace, out.checkpoints])).not.toMatch(/n3_re|n3Review|n3Revision/);
});

test("project_search_assets requires a distinct successful query before a gap and can continue beyond empty results", async () => {
	const missing = (id: string) => functionCall("resolve", { outcome: "missing", detail: "指定范围换词查证仍无命中。", pictures: [] }, id);
	const out = await fixture({ projectSearch: true, emptyUntil: 3, steps: [
		searchCall("展示", "first"), searchCall(" 展示 ", "duplicate"),
		(context) => {
			expect(JSON.stringify(context.messages)).toContain("SEARCH_TERMS_UNCHANGED");
			return searchCall("切入", "retry");
		},
		searchCall("分开", "more"), missing("gap"), fauxAssistantMessage("完成"),
	] });
	expect(out.searches).toEqual([["展示"], ["切入"], ["分开"]]);
	expect(out.result.selection.coverage[0].status).toBe("missing");
	const restored = await fixture({ projectSearch: true, prior: out.checkpoints[0], emptyUntil: 1, steps: [
		missing("too-early"), searchCall("另一个可见动作", "retry"), missing("confirmed"), fauxAssistantMessage("完成"),
	] });
	expect(restored.searches).toEqual([["另一个可见动作"]]);
	expect(restored.result.pi.events).toContainEqual(expect.objectContaining({ callId: "too-early", status: "rejected" }));
	expect(restored.result.selection.coverage[0].status).toBe("missing");
});

test("AC341-02 Pi accepts a direct matched-range read without a supplement argument", async () => {
	const out = await fixture({ v33: true, directClip: true, hits: 2, steps: [
		searchCall("蟹壳", "search"),
		functionCall("get_frames", { assetId: crab.assetId, rangeId: "source-segment", times: [0.6, 1.1],
			selectionReason: "切壳片段描述对应当前蟹壳分开目标" }, "direct"),
		(context) => {
			const toolResult = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === "direct");
			expect(toolResult?.role === "toolResult" && toolResult.content.filter((entry) => entry.type === "image")).toHaveLength(2);
			expect(JSON.stringify(toolResult)).toContain('"activeFrameIds":[0,1]');
			return resolve([0, 1], "resolve");
		},
		fauxAssistantMessage("完成"),
	] });
	expect(out.reads).toEqual([{ times: [0.6, 1.1], supplement: true, window: { fromSec: 0, toSec: 3 } }]);
	expect(out.result.selection.coverage[0].status).toBe("covered");
	expect(out.result.selection.frameReads?.[0]).toMatchObject({ selectionReason: "切壳片段描述对应当前蟹壳分开目标" });
});

test("AC33-01 a second target starts with only its own search and can reuse the first target's verified frames", async () => {
	const out = await fixture({ v33: true, targetCount: 2, steps: [
		searchCall("蟹壳", "first-search"), read([0.6, 0.8], false, "frames"),
		resolve([0, 1], "first-resolve"), resolve([0, 1], "premature"),
		searchCall("切入", "second-search"), resolve([0, 1], "second-resolve"), fauxAssistantMessage("完成"),
	] });
	expect(out.searches.length).toBe(2);
	expect(out.reads.length).toBe(1);
	expect(out.result.pi.events).toContainEqual({ type: "tool_finished", stage: "search", callId: "premature", name: "resolve", status: "rejected" });
	expect(out.result.selection.coverage.map((item) => item.status)).toEqual(["covered", "covered"]);
	expect(out.result.selection.pictures[0].targetIds).toEqual(["crab-target", "second"]);
});

test("AC33-02 invalid Codex response after 19 hits consumes one model round and leaves the original query usable", async () => {
	const declarations: string[][] = [];
	let correction = "";
	const out = await fixture({ v33: true, hits: 19, steps: [], codex: async ({ prompt, outputSchema }) => {
		const { active_tools, history } = JSON.parse(prompt);
		declarations.push(active_tools.map((item: {name: string}) => item.name));
		const names = declarations.at(-1) ?? [];
		if (names.length) expect(outputSchema).toMatchObject({ properties: {
			tool: { type: "string", enum: names }, arguments_json: { type: "string" }, text: { type: "null" },
		} });
		const step = declarations.length;
		if (step === 1) return { tool: "clip_search", arguments_json: JSON.stringify({ terms: ["剪蟹"] }), text: null };
		if (step === 2) return { tool: "get_frames", arguments_json: "[", text: null };
		if (step === 3) {
			correction = JSON.stringify(history);
			return { tool: "get_frames", arguments_json: JSON.stringify({ assetId: crab.assetId, times: [0.6, 0.8], supplement: false }), text: null };
		}
		if (step === 4) return { tool: "resolve", arguments_json: JSON.stringify({ outcome: "covered", detail: "", pictures: [{ ...picked, evidenceIds: [0, 1] }] }), text: null };
		return { tool: null, arguments_json: null, text: "完成" };
	} });
	expect(declarations[1]).toEqual(declarations[2]);
	expect(correction).toContain("[PI_INVALID_REPLY]");
	expect(correction).toContain("query-v1");
	expect(out.result.pi.events.some((e) => e.type === "model_reply" && e.category === "invalid-provider-reply")).toBe(true);
	expect(out.result.selection.searches?.[0].candidates.flatMap((c) => c.ranges)).toHaveLength(19);
	expect(out.result.selection.coverage[0].status).toBe("covered");
	expect(out.result.pi.used?.modelRounds).toBe(declarations.length);
});

test("AC33-03 after 44 hits a model may read, requery, or pause and resume without reissuing the successful search", async () => {
	for (const requery of [false, true]) {
		const out = await fixture({ v33: true, hits: 44, steps: [searchCall("剪壳", "query"), idle(),
			...(requery ? [searchCall("切入蟹壳", "ask-n3"), searchCall("切入蟹壳", "n3-requery")] : []),
			read([0.6, 0.8], false, "frames"), resolve([0, 1], "resolve"), fauxAssistantMessage("完成"),
		] });
		expect(out.result.selection.coverage[0].status).toBe("covered");
		expect(out.result.selection.searches?.[0].candidates.flatMap((c) => c.ranges)).toHaveLength(44);
		expect(out.searches.length).toBe(requery ? 2 : 1);
		if (requery) {
			expect(out.result.selection.searches?.[1].n3Revision).toMatchObject({ skill: "storyboard", version: "19",
				priorQueryId: "query-v1", skuId: "sku", targetId: "crab-target" });
			expect(out.result.pi.events).toContainEqual(expect.objectContaining({ type: "model_request", stage: "n3_reword", tools: ["clip_search"] }));
		}
	}
	const paused = await fixture({ v33: true, hits: 44, steps: [searchCall("剪壳", "query"), idle(), idle(), idle()] });
	expect(paused.result.pi.reason).toBe("no-progress");
	expect(paused.result.selection.coverage[0].status).toBe("blocked");
	expect(paused.checkpoints.at(-1)?.resume?.[0]).toMatchObject({ queryId: "query-v1", targetId: "crab-target" });
	const resumed = await fixture({ v33: true, hits: 44, prior: paused.checkpoints.at(-1), steps: [
		read([0.6, 0.8], false, "frames"), resolve([0, 1], "resolve"), fauxAssistantMessage("完成"),
	] });
	expect(resumed.searches.length).toBe(0);
	expect(resumed.result.selection.coverage[0].status).toBe("covered");
});
