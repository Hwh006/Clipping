import { expect, test } from "bun:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep, type JsonObject } from "@earendil-works/pi-ai";
import type { SegmentSelection, UsedSemanticSource } from "../../../../../../rust/ad-script/semantic-cut";
import { semanticSource, selectSemanticSegment } from "../../../../../../rust/ad-script/semantic-selection.mjs";
import { drivePiSegment } from "./segment";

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
	assetId: crab.assetId, publishedRunId: crab.publishedRunId, sourceIn: 0.5, sourceOut: 1.25,
	description: "切入后蟹壳分开", reason: "0.65 对位，0.9 刀刃切入，1.1 蟹壳分开", evidenceIds: [0, 1, 2],
};
const functionCall = (name: string, args: JsonObject, id: string) =>
	fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: "toolUse" });
const read = (times: number[], supplement: boolean, id: string) =>
	functionCall("get_frames", { assetId: crab.assetId, publishedRunId: crab.publishedRunId, times, supplement }, id);
const resolve = (evidenceIds: number[], id: string) =>
	functionCall("resolve", { outcome: "covered", detail: "", pictures: [{ ...picked, evidenceIds }] }, id);

async function fixture({ steps, segmentId = "A", prior, usedSources }: {
	steps: FauxResponseStep[]; segmentId?: string;
	prior?: SegmentSelection;
	usedSources?: UsedSemanticSource[];
}) {
	const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
	const faux = fauxProvider();
	modelRuntime.registerNativeProvider(faux.provider);
	faux.setResponses(steps);
	const ready = { status: "ready" as const, model: faux.getModel(), modelRuntime };
	const reads: Array<{ times: number[]; supplement: boolean; window?: { fromSec: number; toSec: number } }> = [];
	const searches: string[][] = [];
	const checkpoints: SegmentSelection[] = [];
	const result = await drivePiSegment({
		ready, signal: new AbortController().signal,
		run: (decide, signal) => selectSemanticSegment({
			scope: { projectId: "P", taskId: "T", copyRevision: 1 },
			segment: { id: segmentId, criteriaRevision: 1, text: "剪开蟹壳。", targets: [{
				id: "crab-target", description: "蟹壳从切入到分开", tags: [], level: "must",
			}] },
			manuscript: "剪开蟹壳。", signal, skill: { name: "clip-selection", version: "18", body: "Fixture N4" },
			decide, prior, usedSources: usedSources as Parameters<typeof selectSemanticSegment>[0]["usedSources"],
			contextSegments: [], window: undefined, repair: undefined, replaceSource: undefined,
			search: async ({ terms }: { terms: string[] }) => { searches.push(terms); return publication; },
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

test("Pi calls the actual segment engine one action at a time and sees validated frame bytes", async () => {
	const data = await fixture({ steps: [
		functionCall("clip_search", { terms: ["切开蟹壳"] }, "query"),
		read([0.75], true, "early-supplement"),
		(context) => {
			expect(JSON.stringify(context.messages)).toContain("补帧前请先");
			return read([0.6, 0.85], false, "coarse");
		},
		(context) => {
			const toolResult = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === "coarse");
			expect(toolResult?.role === "toolResult" && toolResult.content.filter((entry) => entry.type === "image")).toHaveLength(2);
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
	expect(data.searches).toEqual([[], ["切开蟹壳"], []]);
	expect(data.reads).toEqual([
		{ times: [0.6, 0.85], supplement: false, window: undefined },
		{ times: [1.1], supplement: true, window: { fromSec: 0.09999999999999998, toSec: 1.4 } },
	]);
	expect(data.result.selection.coverage).toEqual([{ targetId: "crab-target", pictureIds: ["picture-1"], status: "covered" }]);
	expect(data.result.selection).toMatchObject({ publishRevision: "catalog-v1", pictures: [{ source: {
		assetId: "crab-source", publishedRunId: "n1-run", sourceIn: 0.5, sourceOut: 1.25,
	}, evidence: [{ frameAtSec: 0.65 }, { frameAtSec: 0.9 }, { frameAtSec: 1.1 }] }] });
	expect(data.result.pi.events.filter(({ type }) => type === "model_request").at(-1)).toMatchObject({ stage: "resolved", tools: [] });
	expect(data.checkpoints.at(-1)).toEqual(data.result.selection);
	const resumed = await fixture({ steps: [], prior: data.checkpoints.at(-1) });
	expect(resumed.modelRequests).toBe(0);
	expect(resumed.reads).toHaveLength(0);
	expect(resumed.result.selection.pictures).toEqual(data.result.selection.pictures);
});

test("the engine rejects Pi proposals that reuse another segment's source interval", async () => {
	const data = await fixture({
		segmentId: "B", usedSources: [{ assetId: crab.assetId, sourceFingerprint: "crab-sha", segmentId: "A", sourceIn: 0.4, sourceOut: 1.3 }],
		steps: [read([0.6, 0.85], false, "coarse"), resolve([0, 1], "resolve1"), resolve([0, 1], "resolve2"), resolve([0, 1], "resolve3"), fauxAssistantMessage("未找到可采纳区间")],
	});
	expect(data.result.selection.pictures).toHaveLength(0);
	expect(data.result.selection.coverage).toMatchObject([{ status: "blocked", code: "INVALID_SELECTION", detail: expect.stringContaining("文案段 A") }]);
});
