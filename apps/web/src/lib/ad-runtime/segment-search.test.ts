import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
	declarations,
	dialoguePhase,
} from "../../../../../rust/ad-script/planner-tools";
import { createSegmentSearchTool } from "./segment-search";

const projectId = "project-a";
const scope = {
	projectId,
	taskId: "task-1",
	skuId: "sku-2",
	excludedAssetIds: ["excluded"],
};
const signal = new AbortController().signal;
const candidate = { assetId: "scissors", publishedRunId: "r1" };
const found = {
	projectId,
	taskId: scope.taskId,
	targetSkuId: scope.skuId,
	queryStatus: "succeeded",
	candidates: [candidate],
};
const search = {
	name: "clip_search",
	callId: "query",
	input: { projectId },
} as const;
const read = {
	name: "get_frames",
	callId: "frame",
	input: { projectId, ...candidate, times: [1.2, 2.4] },
} as const;

afterEach(() => mock.restore());

test("dialogue and segment lookup declare separate callable tools", () => {
	const dialogue = declarations();
	expect(dialogue.map(({ name }) => name)).toContain("asset_list");
	expect(dialogue.map(({ name }) => name)).toContain("asset_get");
	expect(dialogue.every(({ effect }) => effect === "read")).toBe(true);
	expect(dialogue.map(({ name }) => name)).not.toContain("get_frames");
	expect(declarations(dialoguePhase("帮我导出"))).toHaveLength(0);
	const segment = declarations("segment_search");
	expect(segment.map(({ name }) => name)).toEqual([
		"clip_search",
		"get_frames",
	]);
	expect(segment[0]?.inputSchema.required).not.toContain("skuId");
});

test("segment search uses host scope and accepts only current-run published source candidates", async () => {
	const frames = [
		{ requestedAtSec: 1.2, frameAtSec: 1.25, frameRef: "/original-frame" },
		{ requestedAtSec: 2.4, frameAtSec: 2.5, frameRef: "/another-frame" },
	];
	const fetcher = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.json(found))
		.mockResolvedValueOnce(Response.json({ ...candidate, frames }));
	const tool = createSegmentSearchTool(scope);
	const hostileSearch = {
		...search,
		input: {
			projectId,
			terms: ["开合"],
			skuId: "sku-wrong",
			taskId: "other",
			excludedAssetIds: [],
		},
	};

	expect(
		await tool({
			call: {
				...hostileSearch,
				input: { ...hostileSearch.input, projectId: "project-b" },
			},
			signal,
		}),
	).toMatchObject({ status: "failed" });
	expect(
		await tool({ call: { ...search, name: "timeline_generate" }, signal }),
	).toMatchObject({ status: "failed" });
	expect(await tool({ call: read, signal })).toMatchObject({
		value: { code: "QUERY_CHANGED" },
	});
	expect(fetcher).not.toHaveBeenCalled();
	expect(await tool({ call: hostileSearch, signal })).toMatchObject({
		businessResult: "success",
	});
	expect(
		await tool({
			call: { ...read, input: { ...read.input, publishedRunId: "old" } },
			signal,
		}),
	).toMatchObject({ status: "failed" });
	expect(await tool({ call: read, signal })).toMatchObject({
		businessResult: "success",
		value: { frames },
	});
	const bound = {
		protocol: "v3.2",
		taskId: scope.taskId,
		skuId: scope.skuId,
		excludedAssetIds: ["excluded"],
	};
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(fetcher).toHaveBeenNthCalledWith(
		1,
		"/api/ad-library/command/clip_search?projectId=project-a",
		expect.objectContaining({
			body: JSON.stringify({ ...bound, terms: ["开合"] }),
		}),
	);
	expect(fetcher).toHaveBeenNthCalledWith(
		2,
		"/api/ad-library/command/get_frames?projectId=project-a",
		expect.objectContaining({
			body: JSON.stringify({ ...bound, ...candidate, times: [1.2, 2.4] }),
		}),
	);
});

test("segment search distinguishes incomplete and explicit zero matches from read errors", async () => {
	const result = { ...found, candidates: [] };
	spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.json({ ...result, outcome: "incomplete" }))
		.mockResolvedValueOnce(
			Response.json({
				...found,
				outcome: "matched",
				unprocessedAssetIds: ["pending"],
			}),
		)
		.mockResolvedValueOnce(Response.json({ ...result, outcome: "empty" }))
		.mockResolvedValueOnce(
			Response.json(
				{ error: "索引已更新", code: "QUERY_CHANGED" },
				{ status: 409 },
			),
		);
	const tool = createSegmentSearchTool(scope);
	expect(await tool({ call: search, signal })).toMatchObject({
		status: "completed",
		businessResult: "partial",
	});
	expect(await tool({ call: search, signal })).toMatchObject({
		status: "completed",
		businessResult: "partial",
		value: { candidates: [candidate], unprocessedAssetIds: ["pending"] },
	});
	expect(await tool({ call: search, signal })).toMatchObject({
		status: "completed",
		businessResult: "empty",
	});
	expect(await tool({ call: search, signal })).toMatchObject({
		status: "failed",
		value: { code: "QUERY_CHANGED" },
	});
});

test("segment search reports missing frames and preserves a partial receipt", async () => {
	const frames = [
		{ requestedAtSec: 1.2, frameAtSec: 1.25, frameRef: "/original-frame" },
		{ requestedAtSec: 2.4, frameAtSec: null, frameRef: null },
	];
	spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.json(found))
		.mockResolvedValueOnce(Response.json({ ...candidate, frames: [frames[1]] }))
		.mockResolvedValueOnce(Response.json({ ...candidate, frames }));
	const tool = createSegmentSearchTool(scope);
	await tool({ call: search, signal });
	expect(await tool({ call: read, signal })).toMatchObject({
		status: "failed",
		value: { code: "FRAMES_NOT_FOUND" },
	});
	expect(await tool({ call: read, signal })).toMatchObject({
		status: "completed",
		businessResult: "partial",
		value: { frames },
	});
});
