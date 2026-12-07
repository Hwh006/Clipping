import assert from "node:assert/strict";
import test from "node:test";
import {
	selectSemanticSegment,
	semanticSource,
} from "../../rust/ad-script/semantic-selection.mjs";

const target = (id) => ({
	id,
	description: `可见画面 ${id}`,
	level: "must",
	tags: [],
});
const scope = { projectId: "editor", taskId: "task", copyRevision: 3 };
const segment = {
	id: "food",
	criteriaRevision: 9,
	text: "处理鸡鱼蟹。",
	meaning: "多种食材",
	targets: [target("chicken"), target("fish"), target("crab")],
};
const skill = {
	name: "clip-selection",
	version: "11",
	body: "固定模型回包测试。",
};
const candidate = (
	assetId,
	publishedRunId = `${assetId}-run`,
	split = false,
) => ({
	assetId,
	publishedRunId,
	sourceName: `${assetId}.mp4`,
	summary: assetId,
	durationSec: 4,
	ranges: (split
		? [
				[0, 2],
				[2, 4],
			]
		: [[0, 4]]
	).map(([sourceIn, sourceOut], i) => ({
		rangeId: `${assetId}-${i}`,
		sourceIn,
		sourceOut,
		description: assetId,
		tags: [],
	})),
});
const publication = (
	candidates,
	publishRevision = "pub-1",
	unprocessedAssetIds = [],
) => ({
	queryStatus: "succeeded",
	publishRevision,
	candidates,
	unprocessedAssetIds,
	matches: candidates.flatMap(({ assetId, publishedRunId, ranges }) =>
		ranges.map(({ rangeId, sourceIn, sourceOut }) => ({
			assetId,
			publishRevision: publishedRunId,
			segmentId: rangeId,
			skuId: "sku",
			sourceFingerprint: `hash-${assetId}`,
			fromSec: sourceIn,
			toSec: sourceOut,
		})),
	),
});
function inspect(index, source) {
	return semanticSource({
		index,
		source,
		current: () => true,
		validateContinuousRange: ({
			ranges,
			assetId,
			publishedRunId,
			fromSec,
			toSec,
		}) => {
			const included = ranges.filter(
				(item) =>
					item.assetId === assetId &&
					item.publishRevision === publishedRunId &&
					item.fromSec < toSec &&
					item.toSec > fromSec,
			);
			assert.ok(included.length);
			assert.ok(
				included[0].fromSec <= fromSec &&
					included.at(-1).toSec >= toSec &&
					fromSec < toSec,
			);
			return included.map(({ segmentId }) => segmentId);
		},
	});
}
const frameRead = ({ asset, times }) =>
	times.map((time) => ({
		frameAtSec: time,
		requestedAtSec: time,
		frameRef: `/media/${asset.assetId}-${time}.jpg`,
		bytes: Buffer.from([1, 2, 3]),
	}));
const read = (asset, times = [0.5, 2.5]) => ({
	action: "get_frames",
	assetId: asset.assetId,
	times,
	supplement: false,
});
const pick = (asset, evidenceIds, startOffsetSec = null) => ({
	assetId: asset.assetId,
	sourceIn: 0.5,
	sourceOut: 3,
	description: asset.summary,
	reason: "采用区间中的实帧",
	evidenceIds,
	startOffsetSec,
});
const cover = (...pictures) => ({
	action: "resolve",
	outcome: "covered",
	pictures,
});

async function run(input) {
	return selectSemanticSegment({
		scope,
		skill,
		segment,
		manuscript: segment.text,
		inspect,
		readFrames: async (args) => frameRead(args),
		signal: new AbortController().signal,
		readIndex: input.search,
		...input,
		decide: (request) => request.context.searched || request.context.toolError
			? input.decide(request)
			: { action: "clip_search", terms: [] },
	});
}

test("重新解析后仍用同一素材 ID，重新读取当前索引的实帧", async () => {
	const original = candidate("chicken", "first-index");
	const updated = candidate(original.assetId, "updated-index");
	const input = { segment: { ...segment, targets: [target("chicken")] } };
	const decide = async ({ context, outputSchema }) => {
		assert.equal(Object.hasOwn(outputSchema.properties, "publishedRunId"), false);
		assert.equal(Object.hasOwn(outputSchema.properties.pictures.items.properties, "publishedRunId"), false);
		assert.equal(context.candidates[0].assetId, original.assetId);
		assert.equal(Object.hasOwn(context.candidates[0], "publishedRunId"), false);
		assert.ok(context.images.every((frame) => !Object.hasOwn(frame, "publishedRunId")));
		return context.images.length ? cover(pick(original, [0, 1])) : read(original);
	};
	const before = await run({ ...input, decide, search: async () => publication([original]) });
	assert.equal(before.selection.pictures[0].source.publishedRunId, original.publishedRunId);
	const reads = [];
	const after = await run({
		...input,
		decide,
		prior: before.selection,
		search: async () => publication([updated], "pub-2"),
		readFrames: async (args) => {
			reads.push(args.asset.publishedRunId);
			return frameRead(args);
		},
	});
	assert.deepEqual(reads, [updated.publishedRunId]);
	assert.equal(after.selection.pictures[0].source.publishedRunId, updated.publishedRunId);
	assert.ok(after.selection.pictures[0].evidence.every((frame) => frame.publishedRunId === updated.publishedRunId));
});

test("段内逐项查证，跨索引连续区间和第二条原片同时保留，缺鱼单独记账", async () => {
	const chicken = candidate("chicken", undefined, true);
	const crab = candidate("crab");
	const decisions = [];
	const result = await run({
		search: async () => publication([chicken, crab]),
		decide: async ({ context, frames }) => {
			assert.equal(frames.length, context.images.length);
			const id = context.activeTarget.id;
			decisions.push(id);
			if (
				id === "fish" &&
				context.images.some(({ assetId }) => assetId === "crab")
			)
				return {
					action: "resolve",
					outcome: "missing",
					detail: "候选均为鸡、蟹，缺鱼",
				};
			const asset = id === "chicken" ? chicken : crab;
			const seen = context.images.filter(
				({ assetId }) => assetId === asset.assetId,
			);
			return seen.length
				? cover(
						pick(
							asset,
							seen.map(({ id }) => id),
							id === "chicken" ? 0 : 2.5,
						),
					)
				: read(asset);
		},
	});
	assert.deepEqual(decisions, ["chicken", "chicken", "fish", "fish", "crab"]);
	assert.deepEqual(
		result.selection.coverage.map(({ status }) => status),
		["covered", "missing", "covered"],
	);
	assert.deepEqual(
		result.selection.pictures.map(({ source }) => source.clipId),
		["chicken-0", "crab-0"],
	);
	assert.deepEqual(
		result.selection.pictures[0].evidence.map(({ frameAtSec }) => frameAtSec),
		[0.5, 2.5],
	);
	assert.deepEqual(
		result.selection.pictureOffsets.map(({ startSec }) => startSec),
		[0, 2.5],
	);
});

test("已占用源区间需要换选段，相接的独立区间可继续采用", async () => {
	const asset = candidate("shared");
	const steps = [
		read(asset, [0.5, 1.5, 2.5, 3.5]),
		cover(pick(asset, [0, 1])),
		cover({ ...pick(asset, [2, 3]), sourceIn: 2, sourceOut: 4 }),
	];
	const result = await run({
		segment: { ...segment, targets: [target("fish")] },
		usedSources: [{
			segmentId: "earlier",
			assetId: "previous-import",
			sourceFingerprint: "hash-shared",
			sourceIn: 0,
			sourceOut: 2,
		}],
		search: async () => publication([asset]),
		decide: async () => steps.shift(),
	});
	assert.equal(result.selection.coverage[0].status, "covered");
	assert.equal(result.selection.pictures[0].source.sourceIn, 2);
	assert.equal(result.selection.pictures[0].source.sourceOut, 4);
	assert.equal(result.trace.filter(({ tool }) => tool === "decision_validation").length, 1);
});

test("补抽前必须粗读，与采用范围同源且结果帧早于出点", async () => {
	const chicken = candidate("chicken");
	const crab = candidate("crab");
	const actualReads = [];
	const steps = [
		{ ...read(chicken, [0.6]), supplement: true },
		read(chicken),
		{ ...read(chicken, [0.6]), supplement: true },
		read(crab),
		cover(pick(chicken, [0, 3])),
		cover({ ...pick(chicken, [0, 1]), sourceOut: 2.5 }),
		read(chicken, [4]),
		cover(pick(chicken, [0, 1, 2])),
	];
	const result = await run({
		segment: { ...segment, targets: [target("chicken")] },
		search: async () => publication([chicken, crab]),
		decide: async () => steps.shift(),
		readFrames: async (request) => {
			actualReads.push({ times: request.times, window: request.window });
			return frameRead(request);
		},
	});
	assert.deepEqual(actualReads, [
		{ times: [0.5, 2.5], window: undefined },
		{ times: [0.6], window: { fromSec: 0, toSec: 3 } },
		{ times: [0.5, 2.5], window: undefined },
	]);
	assert.equal(result.selection.coverage[0].status, "covered");
	assert.equal(
		result.trace.filter(({ tool }) => tool === "decision_validation").length,
		4,
	);
	assert.deepEqual(
		result.trace.find(({ requested }) => requested?.times.includes(4)).requested.times,
		[4],
	);
	assert.equal(result.selection.pictures.length, 1);
});

test("取帧时码因解码越过出点时，可在容差内引用并保留原出点", async () => {
	const chicken = candidate("chicken");
	const steps = [read(chicken, [0.5, 3]), cover(pick(chicken, [0, 1]))];
	const result = await run({
		segment: { ...segment, targets: [target("chicken")] },
		search: async () => publication([chicken]),
		decide: async () => steps.shift(),
		readFrames: async (request) => frameRead(request).map((frame) => ({
			...frame,
			frameAtSec: frame.requestedAtSec === 3 ? 3.006667 : frame.frameAtSec,
		})),
	});
	assert.equal(result.selection.coverage[0].status, "covered");
	const [picture] = result.selection.pictures;
	assert.equal(picture.source.sourceOut, 3);
	assert.equal(picture.evidence[1].frameAtSec, 3.006667);
});

test("N4 从命中段向前后读帧，再用采用区间内的帧跨索引重剪", async () => {
	const chicken = candidate("chicken", undefined, true);
	chicken.durationSec = 6;
	chicken.ranges.push({
		rangeId: "chicken-2",
		sourceIn: 4,
		sourceOut: 6,
		description: "动作结果",
		tags: [],
	});
	const recut = {
		...pick(chicken, [0, 2, 4], 0),
		sourceIn: 1.5,
		sourceOut: 4.6,
	};
	const steps = [
		[null, read(chicken, [2.4, 3.5])],
		[null, { ...read(chicken, [1.75]), supplement: true }],
		[/超出已粗读窗口/, read(chicken, [1.75])],
		[null, read(chicken, [0.75, 4.25, 5])],
		[null, cover({ ...recut, evidenceIds: [0, 2, 4, 5] })],
		[/实帧 #5 的实际时码 5 秒超出采用区间/, cover(recut)],
	];
	const result = await run({
		segment: { ...segment, targets: [target("chicken")] },
		window: { startSec: 10, endSec: 13.2 },
		search: async () => publication([chicken]),
		decide: async ({ context }) => {
			assert.equal(context.placementDurationSec, 13.2 - 10);
			const [feedback, step] = steps.shift();
			if (feedback) assert.match(context.feedback, feedback);
			return step;
		},
	});

	assert.equal(result.selection.coverage[0].status, "covered");
	const [picture] = result.selection.pictures;
	assert.deepEqual([picture.source.sourceIn, picture.source.sourceOut], [1.5, 4.6]);
	assert.deepEqual(picture.evidence.map(({ frameAtSec }) => frameAtSec), [2.4, 1.75, 4.25]);
	assert.deepEqual(result.selection.pictureOffsets, [
		{ pictureId: picture.id, startSec: 0 },
	]);
	const expanded = result.trace.find(({ frames }) => frames?.some(({ frameAtSec }) => frameAtSec === 1.75));
	assert.equal(expanded.supplement, false);
	assert.equal(expanded.frames[0].frameAtSec, 1.75);
	const rejected = result.trace.find(({ proposedRanges }) => proposedRanges);
	assert.deepEqual(rejected.proposedRanges, [{
		assetId: chicken.assetId,
		sourceIn: 1.5,
		sourceOut: 4.6,
		evidenceIds: [0, 2, 4, 5],
	}]);
});

test("同段超估时只复核当前目标，保留已选画面及无法缩短的证据", async () => {
	const chicken = candidate("chicken");
	const crab = candidate("crab", undefined, true);
	const first = { ...pick(chicken, [0, 1]), sourceOut: 2.5 };
	const overlong = { ...pick(crab, [2, 3]), sourceOut: 2.503 };
	for (const canFit of [true, false]) {
		const result = await run({
			segment: { ...segment, targets: [target("chicken"), target("crab")] },
			window: { startSec: 6, endSec: 10 },
			search: async () => publication([chicken, crab]),
			decide: async ({ context }) => {
				const { activeTarget, images, placementReview, remainingPlacementSec } = context;
				if (activeTarget.id === "chicken")
					return images.length ? cover(first) : read(chicken, [0.5, 2]);
				assert.equal(remainingPlacementSec, 2);
				if (images.length === 2) return read(crab, [1, 2.1]);
				if (!placementReview) return cover(overlong);
				assert.ok(placementReview.overBySec > 0);
				assert.deepEqual(placementReview.pictures, [overlong]);
				return cover({ ...overlong, sourceOut: 2.5, evidenceIds: canFit ? [2, 3] : [2, 1] });
			},
		});
		assert.deepEqual(result.selection.coverage.map(({ status }) => status), ["covered", "covered"]);
		assert.deepEqual(result.selection.pictures.map(({ source }) => source.sourceOut), [
			2.5,
			canFit ? 2.5 : 2.503,
		]);
		assert.equal(result.trace.find(({ tool }) => tool === "placement_review").accepted, canFit);
	}
});

test("无配音的估时是下限，保留长于估时的完整画面", async () => {
	const chicken = candidate("chicken", undefined, true);
	const steps = [
		read(chicken),
		cover({ ...pick(chicken, [0, 1], 0), sourceIn: 0, sourceOut: 4 }),
	];
	const result = await run({
		segment: { ...segment, targets: [target("chicken")] },
		window: { startSec: 0, endSec: 22 / 6, basis: "estimated" },
		search: async () => publication([chicken]),
		decide: async ({ context }) => {
			assert.equal(context.placementDurationSec, 22 / 6);
			assert.equal(context.minPlacementDurationSec, 22 / 6);
			assert.equal(context.maxPlacementDurationSec, null);
			return steps.shift();
		},
	});
	assert.equal(result.selection.coverage[0].status, "covered");
	assert.equal(result.selection.pictures[0].source.sourceOut, 4);
	assert.deepEqual(result.selection.pictureOffsets, [{ pictureId: "picture-1", startSec: 0 }]);
	assert.equal(result.trace.some(({ tool }) => tool === "placement_review"), false);
});

test("失败、预算与已查完分开，停止后保留已核对区间并只重跑改版原片", async () => {
	const chicken = candidate("chicken");
	const crab = candidate("crab");
	const controller = new AbortController();
	const first = await run({
		signal: controller.signal,
		search: async () => publication([chicken, crab]),
		decide: async ({ context }) => {
			if (context.activeTarget.id === "chicken")
				return context.images.length
					? cover(pick(chicken, [0, 1]))
					: read(chicken);
			controller.abort();
			return null;
		},
	});
	assert.deepEqual(
		first.selection.coverage.map(({ status }) => status),
		["covered", "pending", "pending"],
	);
	assert.ok(first.trace.some(({ code }) => code === "SELECTION_STOPPED"));
	const resumed = [];
	const blocked = { action: "resolve", outcome: "blocked", detail: "剪鱼取帧失败，需要续查" };
	const remaining = await run({
		prior: first.selection,
		search: async () => publication([chicken, crab]),
		decide: async ({ context }) => {
			resumed.push(context.activeTarget.id);
			return context.activeTarget.id === "fish"
				? context.feedback
					? blocked
					: read(chicken)
				: read(crab, [0.5, 1, 2, 3]);
		},
		readFrames: async () => [],
		frameBudget: 2,
	});
	assert.deepEqual(resumed, ["fish", "fish"]);
	assert.deepEqual(
		remaining.selection.coverage.map(({ status }) => status),
		["covered", "blocked", "pending"],
	);
	assert.equal(remaining.selection.coverage[1].code, "FRAMES_NOT_FOUND");
	const changed = candidate("chicken", "rebound-run");
	const fresh = await run({
		prior: first.selection,
		search: async () => publication([changed, crab], "pub-2"),
		turnBudget: 2,
		decide: async ({ context }) => {
			assert.equal(context.activeTarget.id, "chicken");
			return read(changed);
		},
	});
	assert.equal(fresh.selection.coverage[0].status, "pending");
	assert.equal(fresh.selection.pictures.length, 0);
});

test("索引或取帧中断保留鸡蟹证据，剪鱼续查完成后才能转为确认缺片", async () => {
	const chicken = candidate("chicken");
	const crab = candidate("crab");
	const search = async () => publication([chicken, crab]);
	const missing = {
		action: "resolve",
		outcome: "missing",
		detail: "已核对鸡和蟹素材，缺鱼",
	};
	const frameError = Object.assign(new Error("剪鱼候选取帧失败"), {
		code: "FRAMES_NOT_FOUND",
	});
	let checkpoint;
	const save = (receipt) => {
		checkpoint = receipt;
	};
	const first = await run({
		search,
		checkpoint: save,
		readFrames: async (args) => {
			if (args.times.includes(0.75)) throw frameError;
			return frameRead(args);
		},
		decide: async ({ context }) => {
			const id = context.activeTarget.id;
			if (id === "fish")
				return context.feedback ? { ...missing, outcome: "blocked" } : read(chicken, [0.75, 2.75]);
			const asset = id === "chicken" ? chicken : crab;
			const seen = context.images.filter(
				({ assetId }) => assetId === asset.assetId,
			);
			return seen.length
				? cover(
						pick(
							asset,
							seen.map(({ id }) => id),
						),
					)
				: read(asset);
		},
	});
	assert.deepEqual(
		first.selection.coverage.map(({ status }) => status),
		["covered", "blocked", "covered"],
	);
	assert.deepEqual(first.selection.coverage[1], {
		targetId: "fish",
		status: "blocked",
		code: frameError.code,
		detail: frameError.message,
	});
	const pictures = first.selection.pictures;
	assert.deepEqual(
		pictures.map(({ source }) => source.assetId),
		["chicken", "crab"],
	);

	const unavailable = await run({
		prior: checkpoint,
		checkpoint: save,
		search: async () => ({ queryStatus: "failed" }),
		decide: async () => assert.fail("索引失效时不能继续决策"),
	});
	assert.equal(unavailable.invalidated, true);
	assert.ok(
		unavailable.selection.coverage.every(
			({ status, code }) =>
				status === "blocked" && code === "INDEX_UNAVAILABLE",
		),
	);
	assert.deepEqual(checkpoint, first.selection);

	const exhausted = await run({
		search,
		prior: checkpoint,
		checkpoint: save,
		frameBudget: 2,
		turnBudget: 2,
		readFrames: async () => {
			throw frameError;
		},
		decide: async ({ context }) => {
			assert.equal(context.activeTarget.id, "fish");
			return read(chicken);
		},
	});
	assert.deepEqual(exhausted.selection.coverage.map(({ status }) => status), ["covered", "pending", "covered"]);
	assert.deepEqual(exhausted.selection.pictures, pictures);
	assert.deepEqual(exhausted.selection.resume, [{ targetId: "fish", assetId: chicken.assetId, times: [0.5, 2.5], framesRead: false }]);

	const completed = await run({
		search,
		prior: checkpoint,
		checkpoint: save,
		decide: async ({ context }) => {
			assert.equal(context.activeTarget.id, "fish");
			if (!context.images.length) assert.equal(context.resume.assetId, chicken.assetId);
			const unread = [chicken, crab].find(
				(asset) =>
					!context.images.some(({ assetId }) => assetId === asset.assetId),
			);
			return unread ? read(unread) : missing;
		},
	});
	assert.deepEqual(
		completed.selection.coverage.map(({ status }) => status),
		["covered", "missing", "covered"],
	);
	assert.deepEqual(completed.selection.pictures, pictures);
	assert.deepEqual(
		completed.trace.find(({ tool }) => tool === "checkpoint_resume")?.targetIds,
		["chicken", "crab"],
	);
});

test("同一批时码在工具失败后可以重试，恢复后可按实帧确认缺片", async () => {
	const chicken = candidate("chicken");
	let calls = 0;
	const result = await run({
		segment: { ...segment, targets: [target("fish")] },
		search: async () => publication([chicken]),
		readFrames: async (request) => {
			if (++calls === 1) throw Object.assign(new Error("暂时无法读取原片"), { code: "FRAMES_NOT_FOUND" });
			return frameRead(request);
		},
		decide: async ({ context }) => {
			if (calls === 1) assert.deepEqual(context.toolError, {
				code: "FRAMES_NOT_FOUND", detail: "暂时无法读取原片", assetId: chicken.assetId, times: [0.5, 2.5],
			});
			return context.images.length
				? { action: "resolve", outcome: "missing", detail: "实帧均是剪鸡，未找到剪鱼" }
				: read(chicken);
		},
	});
	assert.equal(calls, 2);
	assert.equal(result.selection.coverage[0].status, "missing");
});

const searchWith = (...terms) => ({ action: "clip_search", terms });
const singleTarget = { ...segment, targets: [target("edge")] };
const v33Scope = { ...scope, protocol: "v3.3", mode: "generate", skuId: "sku", storyboardVersion: "19" };

async function replay33({ catalog, steps, segment: selectedSegment = singleTarget, ...options }) {
	const checkpoints = [];
	const contexts = [];
	let query = 0;
	const receipt = await selectSemanticSegment({
		scope: v33Scope, segment: selectedSegment, manuscript: segment.text, skill,
		search: async () => ({ ...catalog, queryId: "query-" + (++query) }),
		readIndex: async () => catalog, readFrames: frameRead, inspect,
		restoreFrame: async () => Buffer.from([1, 2, 3]),
		signal: new AbortController().signal, checkpoint: (selection) => checkpoints.push(structuredClone(selection)),
		decide: ({ context }) => {
			contexts.push(context);
			const step = steps.shift();
			if (!step) throw Object.assign(new Error("暂停运行"), { code: "PI_SELECTION_INTERRUPTED" });
			return step;
		}, ...options,
	});
	return { ...receipt, contexts, checkpoints };
}

const directScope = { ...v33Scope, directClip: true };
const directAsset = {
	...candidate("published"),
	ranges: ["尚未剪入", "沿切口下剪", "蟹壳分开", "另一只螃蟹"].map((description, i) => ({
		rangeId: `range-${i}`, sourceIn: i, sourceOut: i + 1, description, tags: [], ranking: { score: i === 1 ? 2 : 0 },
	})),
};
const exactRead = (rangeId, times, direction) => ({
	action: "get_frames", assetId: directAsset.assetId, rangeId, times,
	...(direction ? { direction, reason: "核对同次动作的缺失阶段" } : { selectionReason: "片段描述写明沿切口下剪" }),
});

test("AC341-02 direct scoped reads need no coarse read and save the selected published hit", async () => {
	const alternative = candidate("second-source");
	const catalog = publication([directAsset, alternative]);
	const reads = [];
	const out = await replay33({ catalog, scope: directScope, steps: [
		searchWith("下剪"), exactRead("range-1", [1.1, 1.7]),
		cover({ ...pick(directAsset, [0, 1]), sourceIn: 1.05, sourceOut: 1.85 }),
	], readFrames: (args) => { reads.push(args); return frameRead(args); } });
	assert.equal(out.contexts[1].candidates.length, 2);
	const published = out.contexts[1].candidates[0];
	assert.equal(published.publishedRunId, directAsset.publishedRunId);
	assert.deepEqual(published.ranges.map(({ rangeId }) => rangeId), ["range-1"]);
	assert.deepEqual(published.ranges[0].adjacentRanges.map(({ rangeId }) => rangeId), ["range-0", "range-2"]);
	assert.equal(reads.length, 1);
	assert.equal(reads[0].supplement, true);
	assert.deepEqual(reads[0].window, { fromSec: 1, toSec: 2 });
	assert.equal(out.selection.coverage[0].status, "covered");
	assert.deepEqual(out.checkpoints.at(-1).frameReads, [{
		targetId: "edge", queryId: "query-1", assetId: directAsset.assetId, publishedRunId: directAsset.publishedRunId,
		rangeId: "range-1", sourceIn: 1, sourceOut: 2, description: "沿切口下剪", selectionReason: "片段描述写明沿切口下剪",
		requestedTimes: [1.1, 1.7], missingTimes: [],
		frames: [{ id: 0, requestedAtSec: 1.1, frameAtSec: 1.1 }, { id: 1, requestedAtSec: 1.7, frameAtSec: 1.7 }],
	}]);
});

test("AC341-03/05 directional reads need a same-publication neighbor and preserve reference frame roles", async () => {
	const catalog = publication([directAsset]);
	const reads = [];
	const out = await replay33({ catalog, scope: directScope, steps: [
		searchWith("下剪"), exactRead("range-0", [0.9], "before"), exactRead("range-1", [1.2, 2]),
		exactRead("range-1", [1.2, 1.8]), exactRead("range-2", [2.2], "before"), exactRead("range-3", [3.2], "after"),
		exactRead("range-0", [0.9], "before"), exactRead("range-2", [2.2], "after"),
		cover({ ...pick(directAsset, [0, 1, 2, 3]), sourceIn: 1.15, sourceOut: 2.4 }),
	], readFrames: (args) => { reads.push(args); return frameRead(args); } });

	assert.deepEqual(out.trace.filter(({ tool }) => tool === "decision_validation").map(({ code }) => code),
		["FRAME_ADJACENCY_REQUIRED", "FRAME_OUTSIDE_MATCHED_RANGE", "FRAME_ADJACENCY_REQUIRED", "FRAME_ADJACENCY_REQUIRED"]);
	assert.deepEqual(reads.map(({ window }) => window), [{ fromSec: 1, toSec: 2 }, { fromSec: 0, toSec: 1 }, { fromSec: 2, toSec: 3 }]);
	assert.deepEqual(out.selection.frameReads.slice(1).map(({ direction, requestedTimes, frames }) =>
		[direction, requestedTimes, frames.map(({ frameAtSec }) => frameAtSec)]), [["before", [0.9], [0.9]], ["after", [2.2], [2.2]]]);
	assert.deepEqual(out.selection.pictures[0].evidence.map(({ playbackRole }) => playbackRole), ["playback", "playback", "reference", "playback"]);
	const resumed = await replay33({ catalog, scope: directScope, prior: out.checkpoints.at(-1), steps: [] });
	assert.deepEqual(resumed.selection.frameReads, out.selection.frameReads);
	assert.equal(resumed.contexts.length, 0);

	const changed = await replay33({ catalog, scope: directScope, steps: [searchWith("下剪"), exactRead("range-1", [1.2])],
		readFrames: () => { throw Object.assign(new Error("新发布"), { code: "QUERY_CHANGED" }); } });
	assert.equal(changed.invalidated, true);
	assert.equal(changed.selection.coverage[0].code, "QUERY_CHANGED");
	assert.deepEqual(changed.selection.pictures, []);
});

test("AC341-04/05 out-of-window decoder frames are rejected and a verified gap stays off track", async () => {
	const catalog = publication([directAsset]);
	const missing = { action: "resolve", outcome: "missing", detail: "只看到下剪过程和遮挡，缺同一次分开结果。", pictures: [] };
	const out = await replay33({ catalog, scope: directScope, steps: [
		searchWith("下剪"), exactRead("range-1", [1.9]), exactRead("range-1", [1.9, 1.4]), exactRead("range-2", [2.2], "after"),
		missing, searchWith("分开结果"), searchWith("分开结果"), missing,
	], readFrames: (args) => frameRead(args).map((frame) => args.times.length === 1 && frame.requestedAtSec === 1.9
		? { ...frame, frameAtSec: 2 } : frame) });
	assert.equal(out.contexts[2].toolError.code, "FRAMES_NOT_FOUND");
	assert.deepEqual(out.selection.frameReads[0].frames, []);
	assert.deepEqual(out.selection.frameReads[0].missingTimes, [1.9]);
	assert.equal(out.selection.searches.length, 2);
	assert.deepEqual(out.selection.coverage, [{ targetId: "edge", status: "missing", detail: missing.detail }]);
	assert.deepEqual(out.selection.pictures, []);
});

test("AC341-05 a missing cached image cannot alias a new frame when resuming", async () => {
	const catalog = publication([directAsset]);
	const first = await replay33({ catalog, scope: directScope, steps: [searchWith("下剪"), exactRead("range-1", [1.2, 1.8])] });
	const resumed = await replay33({ catalog, scope: directScope, prior: first.selection, restoreFrame: () => undefined, steps: [
		exactRead("range-2", [2.2], "after"), exactRead("range-1", [1.4]), exactRead("range-2", [2.2], "after"),
		cover({ ...pick(directAsset, [2, 3]), sourceIn: 1.35, sourceOut: 2.4 }),
	] });
	assert.ok(resumed.trace.some(({ code }) => code === "FRAME_ADJACENCY_REQUIRED"));
	assert.deepEqual(resumed.selection.frameReads.map(({ frames }) => frames.map(({ id }) => id)), [[0, 1], [2], [3]]);
	assert.equal(resumed.selection.coverage[0].status, "covered");
});

test("a zero-hit reword keeps verified candidates under the same published scope", async () => {
	const catalog = publication([directAsset]);
	const picked = cover({ ...pick(directAsset, [0, 1]), sourceIn: 1.05, sourceOut: 1.85 });
	let query = 0;
	const result = await replay33({
		catalog, scope: directScope,
		steps: [
			searchWith("下剪"), exactRead("range-1", [1.1, 1.7]),
			searchWith("分离结果"), searchWith("寻找另一角度"), picked,
		],
		search: async () => ({
			...catalog, queryId: "query-" + (++query),
			candidates: query === 1 ? catalog.candidates : [],
		}),
	});

	assert.deepEqual(result.selection.searches[1].candidates, []);
	assert.deepEqual(result.contexts.at(-1).activeFrameIds, [0, 1]);
	assert.equal(result.selection.coverage[0].status, "covered");

	const checkpoint = result.checkpoints.find(({ searches }) => searches.length === 2);
	const resumed = await replay33({ catalog, scope: directScope, prior: checkpoint, steps: [picked] });
	assert.equal(resumed.selection.coverage[0].status, "covered");
	const revoked = await replay33({ catalog: publication([]), scope: directScope, prior: checkpoint, steps: [] });
	assert.deepEqual(revoked.contexts[0].activeFrameIds, []);
	assert.deepEqual(revoked.selection.pictures, []);
});

test("the newest search clues survive the first query's term limit", async () => {
	const segmentWithClues = {
		...singleTarget,
		searchClues: [
			{ targetId: "edge", terms: Array.from({ length: 8 }, (_, i) => `旧线索甲 ${i}`) },
			{ targetId: "edge", terms: Array.from({ length: 8 }, (_, i) => `旧线索乙 ${i}`) },
			{ targetId: "edge", terms: ["新线索甲.mp4", "新线索乙.mp4"] },
		],
	};
	const result = await replay33({ catalog: publication([directAsset]), segment: segmentWithClues, steps: [searchWith("下剪")] });
	assert.equal(result.selection.searches[0].terms.length, 12);
	assert.deepEqual(result.selection.searches[0].terms.slice(0, 2), ["新线索甲.mp4", "新线索乙.mp4"]);
});

test("a mistyped candidate ID is rejected with the exact current source of the cited frames", async () => {
	const asset = candidate("original-uuid");
	const picture = pick(asset, [0, 1]);
	const result = await replay33({ catalog: publication([asset]), steps: [
		searchWith("剪刀"), read(asset, [1, 2]), cover({ ...picture, assetId: "original-uuld" }), cover(picture),
	] });
	const rejection = result.trace.find((step) => step.code === "CANDIDATE_NOT_FOUND");
	assert.ok(rejection.error.includes(asset.assetId));
	assert.equal(result.selection.pictures.length, 1);
	assert.equal(result.selection.pictures[0].source.assetId, asset.assetId);
});

test("AC33-04 preserves the half-open cut and independently labels source-boundary references", async () => {
	const asset = { ...candidate("knife"), durationSec: 15,
		ranges: [{ rangeId: "knife-0", sourceIn: 0, sourceOut: 15, description: "剪刀", tags: [] }] };
	const catalog = publication([asset]);
	const selected = { ...pick(asset, [0, 1, 2]), sourceIn: 6.5, sourceOut: 12.5 };
	const result = await replay33({ catalog, steps: [
		searchWith("剪刀"), read(asset, [6.5, 8, 12.5]), cover(selected),
	] });
	const picture = result.selection.pictures[0];
	assert.equal(picture.source.sourceOut, 12.5);
	assert.deepEqual(picture.evidence.map((frame) => frame.playbackRole), ["playback", "playback", "reference"]);
	assert.equal(picture.sourceDurationSec, 15);
	assert.equal(result.selection.searches[0].queryId, "query-1");
	const rejected = await replay33({ catalog, steps: [
		searchWith("剪刀"), read(asset, [12.5, 13]), cover({ ...selected, evidenceIds: [0, 1] }),
	] });
	assert.equal(rejected.selection.pictures.length, 0);
	assert.ok(rejected.trace.some((event) => event.code === "INVALID_SELECTION"));
});

test("AC33-01/07 enforce target-local search, explicit rewording for a required gap and source-wide generation exclusions", async () => {
	const asset = candidate("knife");
	const catalog = publication([asset]);
	const absent = { action: "resolve", outcome: "missing", detail: "已核对仍没有对应画面", pictures: [] };
	const segment = { ...singleTarget, targets: [target("first"), target("second")] };
	const result = await replay33({ catalog, segment, steps: [
		searchWith("剪"), read(asset), cover(pick(asset, [0, 1])),
		cover(pick(asset, [0, 1])), searchWith("鱼"), absent, searchWith("鱼鳍"), searchWith(" 鱼 "), searchWith("鱼鳍"), absent,
	] });
	assert.deepEqual(result.contexts[3].allowedActions, ["clip_search"]);
	assert.equal(result.contexts[4].toolError.code, "SEARCH_REQUIRED");
	assert.equal(result.contexts[5].allowedActions.includes("resolve"), true);
	assert.equal(result.contexts[8].toolError.code, "N3_TERMS_UNCHANGED");
	assert.equal(result.contexts[7].n3Review.targetId, "second");
	assert.deepEqual(result.selection.coverage.map((item) => item.status), ["covered", "missing"]);
	assert.deepEqual(result.selection.searches.map((item) => item.targetId), ["first", "second", "second"]);
	const used = [{ segmentId: "previous", assetId: "reimport", sourceFingerprint: "hash-knife", sourceIn: 3, sourceOut: 4 }];
	const blocked = await replay33({ catalog, usedSources: used, steps: [searchWith("剪刀"), read(asset), cover(pick(asset, [0, 1]))] });
	assert.equal(blocked.selection.searches[0].excluded[0].code, "SOURCE_ALREADY_USED");
	assert.equal(blocked.trace.some((event) => event.tool === "get_frames"), false);
	assert.equal(blocked.selection.pictures.length, 0);
	const adjusted = await replay33({ catalog, scope: { ...v33Scope, mode: "adjust" }, usedSources: used, steps: [
		searchWith("剪刀"), read(asset), cover(pick(asset, [0, 1])),
	] });
	assert.equal(blocked.contexts[0].selectionMode, "generate");
	assert.equal(adjusted.contexts[0].selectionMode, "adjust");
	assert.equal(adjusted.selection.pictures[0].source.sourceOut, used[0].sourceIn);
	assert.equal(adjusted.selection.coverage[0].status, "covered");
});

test("AC33-03 durable target search and available frame bytes survive a fresh run; changed publications recheck", async () => {
	const asset = candidate("knife");
	const catalog = publication([asset]);
	const interrupted = await replay33({ catalog, steps: [searchWith("剪刀"), read(asset)] });
	assert.ok(interrupted.selection.resume.some((point) => point.queryId === "query-1"));
	const resumed = await replay33({ catalog, prior: interrupted.selection, steps: [cover(pick(asset, [0, 1]))] });
	assert.deepEqual(resumed.contexts[0].allowedActions, ["clip_search", "get_frames", "resolve"]);
	assert.equal(resumed.contexts[0].queryId, "query-1");
	assert.equal(resumed.selection.pictures.length, 1);
	const changed = await replay33({ catalog: { ...catalog, publishRevision: "new" }, prior: interrupted.selection, steps: [] });
	assert.deepEqual(changed.contexts[0].allowedActions, ["clip_search"]);
	assert.deepEqual(changed.contexts[0].images, []);
});

test("AC33-15 N3 rewords exactly one scoped query after an empty result; a third search cannot change the original track", async () => {
	const catalog = { ...publication([]), productFacts: { skuId: "sku", sellingPoints: "磁吸", skuDescription: "白柄" } };
	const out = await replay33({ catalog, scope: { ...v33Scope, mode: "adjust" }, steps: [
		searchWith("收刀"), searchWith("收纳"), searchWith("放回刀套"), searchWith("继续找"),
		{ action: "resolve", outcome: "missing", pictures: [], detail: "换词后二查仍无刀套画面" },
	] });
	assert.deepEqual(out.contexts[2].n3Review, {
		skill: "storyboard", version: "19", priorQueryId: "query-1", priorTerms: ["收刀"], proposedTerms: ["收纳"],
		projectId: scope.projectId, taskId: scope.taskId, copyRevision: scope.copyRevision,
		segmentId: singleTarget.id, targetId: "edge", criteriaRevision: singleTarget.criteriaRevision,
		skuId: "sku", publishRevision: "pub-1", tags: [],
	});
	assert.equal(out.contexts[2].product.skuDescription, "白柄");
	assert.deepEqual(out.contexts[3].allowedActions, ["resolve"]);
	assert.equal(out.contexts[4].toolError.code, "RECHECK_EXHAUSTED");
	assert.equal(out.selection.coverage[0].status, "missing");
	assert.equal(out.selection.pictures.length, 0);
	assert.deepEqual(out.selection.searches.map((q) => q.terms), [["收刀"], ["放回刀套"]]);
	assert.ok(out.trace.some((e) => e.tool === "n3_rewrite_applied" && e.priorQueryId === "query-1" && e.queryId === "query-2"));
});

test("V3.3 only restores a missing target for the same product facts and publication", async () => {
	const catalog = { ...publication([]), productFacts: { skuId: "sku", skuRevision: 1 } };
	const missing = () => [searchWith("收刀"), searchWith("收纳"), searchWith("放回刀套"),
		{ action: "resolve", outcome: "missing", pictures: [], detail: "换词后二查仍无刀套画面" }];
	const first = await replay33({ catalog, steps: missing() });
	assert.equal(first.selection.coverage[0].status, "missing");
	const resumed = await replay33({ catalog, prior: first.selection, steps: [] });
	assert.equal(resumed.contexts.length, 0);
	for (const [updated, prior] of [
		[{ ...catalog, productFacts: { ...catalog.productFacts, skuRevision: 2 } }, first.selection],
		[{ ...catalog, publishRevision: "pub-2" }, first.selection],
		[catalog, { ...first.selection, productFactsKey: undefined }],
	]) {
		const changed = await replay33({ catalog: updated, prior, steps: missing() });
		assert.equal(changed.contexts[0].activeTarget.id, "edge");
		assert.equal(changed.selection.coverage[0].status, "missing");
		assert.deepEqual(changed.selection.searches.map((entry) => entry.terms), [["收刀"], ["放回刀套"]]);
	}
});

test("V3.3 accepts the original millisecond-rounded cut and recuts only larger deficits using existing evidence", async () => {
	const asset = candidate("display");
	asset.durationSec = 10;
	asset.ranges[0].sourceOut = 10;
	const catalog = publication([asset]);
	const estimate = 29 / 6;
	const window = { startSec: 31, endSec: 31 + estimate, basis: "estimated" };
	const subject = { ...singleTarget, estimatedSeconds: estimate, targets: [{ ...target("display"), level: "support" }] };
	const original = { ...pick(asset, [0, 1, 2], 0), sourceIn: 2.015, sourceOut: 6.848 };
	const observed = [searchWith("商品外观"), read(asset, [2.52, 4.501667, 6.516667])];
	const accepted = await replay33({ catalog, segment: subject, window, steps: [...observed, cover(original)] });
	assert.equal(accepted.selection.coverage[0].status, "covered");
	assert.equal(accepted.selection.pictures[0].source.sourceOut, 6.848);
	const stored = await replay33({ catalog, segment: subject, window, prior: accepted.selection, steps: [] });
	assert.equal(stored.contexts.length, 0);
	const short = { ...original, sourceOut: 6.847 };
	const recut = { ...short, sourceOut: 6.85 };
	const first = [...observed, cover(short)];
	const fixed = await replay33({ catalog, segment: subject, window, steps: [...first, cover(recut)] });
	const review = fixed.contexts[3];
	assert.ok(review.resume.placement.underBySec > 0.00133 && review.resume.placement.underBySec < 0.00134);
	assert.equal(review.resume.placement.minSec, estimate);
	assert.equal(review.resume.placement.maxSec, 2 * estimate);
	assert.deepEqual(review.resume.placement.ranges[0].evidenceIds, [0, 1, 2]);
	assert.equal(fixed.selection.pictures[0].source.sourceOut, recut.sourceOut);
	assert.equal(fixed.selection.coverage[0].status, "covered");

	// Reproduce a completed checkpoint from the older engine, and a new one stopped before the recut.
	const old = structuredClone(fixed.selection);
	old.pictures[0].source.sourceOut = short.sourceOut;
	const paused = await replay33({ catalog, segment: subject, window, steps: first, turnBudget: first.length });
	assert.equal(paused.selection.coverage[0].status, "pending");
	assert.equal(paused.selection.frameRefs.length, 3);
	assert.equal(paused.selection.placementBaseline.pictures[0].source.sourceOut, short.sourceOut);
	assert.equal(paused.selection.resume[0].placement.ranges[0].queryId, "query-1");
	const oldTimingReview = { ...paused.selection, placementBaseline: {
		pictures: accepted.selection.pictures, pictureOffsets: accepted.selection.pictureOffsets, coverage: accepted.selection.coverage,
	} };
	const restored = await replay33({ catalog, segment: subject, window, prior: oldTimingReview, steps: [] });
	assert.equal(restored.contexts.length, 0);
	assert.equal(restored.selection.pictures[0].source.sourceOut, original.sourceOut);
	assert.ok(restored.trace.some((entry) => entry.tool === "placement_restored"));
	const lostFrame = await replay33({ catalog, segment: subject, window, prior: oldTimingReview, steps: [], restoreFrame: async () => undefined });
	assert.ok(!lostFrame.trace.some((entry) => entry.tool === "placement_restored"));
	assert.notEqual(lostFrame.selection.coverage[0].status, "covered");
	for (const prior of [old, paused.selection]) {
		const recovered = await replay33({ catalog, segment: subject, window, prior, steps: [
			{ action: "resolve", outcome: "missing", pictures: [], detail: "所选时长不足" }, cover(recut),
		] });
		assert.equal(recovered.contexts[0].images.length, 3);
		assert.equal(recovered.contexts[1].toolError.code, "PLACEMENT_DURATION");
		assert.equal(recovered.selection.coverage[0].status, "covered");
		assert.equal(recovered.selection.pictures[0].source.sourceOut, recut.sourceOut);
		assert.equal(recovered.trace.filter((entry) => entry.tool === "clip_search" || entry.tool === "get_frames").length, 0);
	}
});

test("N3 terms seed the first query per target; verified required pictures can omit a redundant support shot", async () => {
	const appearance = candidate("appearance");
	const use = candidate("use");
	const catalog = publication([appearance, use]);
	const requested = [];
	const optionalTarget = { ...target("optional"), level: "support", searchTerms: ["进一步切割"] };
	const chosenAppearance = pick(appearance, [0, 1], 0);
	const chosenUse = pick(use, [2, 3], 2.5);
	const edition = await replay33({
		catalog,
		frameBudget: 4,
		window: { startSec: 0, endSec: 4, basis: "estimated" },
		segment: { ...singleTarget, targets: [
			{ ...target("appearance"), searchTerms: ["轮廓", "外壳"] },
			{ ...target("use"), searchTerms: ["压下", "切口"] },
			optionalTarget,
		] },
		search: async (args) => {
			requested.push(args.terms);
			return { ...publication([requested.length === 1 ? appearance : use]), queryId: "query-" + requested.length };
		},
		steps: [
			{ action: "resolve", outcome: "omitted", pictures: [], detail: "仍须核对外观" },
			searchWith("外壳", "正面"), read(appearance), cover(chosenAppearance),
			searchWith("断开"), read(use), cover(chosenUse),
			{ action: "resolve", outcome: "omitted", pictures: [], detail: "第二个镜头已看清操作和结果。" },
		],
	});
	assert.deepEqual(requested, [["轮廓", "外壳", "正面"], ["压下", "切口", "断开"]]);
	assert.equal(edition.contexts.at(-1).canOmitSupport, true);
	assert.equal(edition.contexts[1].toolError.code, "INVALID_SELECTION");
	assert.deepEqual(edition.selection.coverage.map(({ status }) => status), ["covered", "covered", "omitted"]);
	assert.deepEqual(edition.selection.pictures.map(({ source }) => source.assetId), ["appearance", "use"]);
	assert.equal(edition.selection.resume, undefined);

	const resumed = await replay33({ catalog, prior: edition.selection, steps: [],
		window: { startSec: 0, endSec: 4, basis: "estimated" },
		segment: edition.contexts.at(-1).segment,
	});
	assert.deepEqual(resumed.selection.coverage, edition.selection.coverage);
	assert.equal(resumed.contexts.length, 0);
});

test("V3.3 reviews only the contributing picture after a later flexible target is omitted", async () => {
	const asset = candidate("display");
	const catalog = publication([asset]);
	const picture = { ...pick(asset, [0, 1]), sourceIn: 0, sourceOut: 2.95 };
	const edition = await replay33({ catalog,
		window: { startSec: 0, endSec: 3, basis: "estimated" },
		segment: { ...singleTarget, targets: [...singleTarget.targets, { ...target("optional"), level: "flexible" }] },
		steps: [searchWith("外观"), read(asset), cover(picture), searchWith("特写"),
			{ action: "resolve", outcome: "missing", pictures: [], detail: "不需要额外特写" },
			cover({ ...picture, sourceOut: 3.05 })],
	});
	assert.deepEqual(edition.selection.coverage.map((item) => item.status), ["covered", "missing"]);
	assert.deepEqual(edition.contexts.map((context) => context.activeTarget.id), ["edge", "edge", "edge", "optional", "optional", "edge"]);
	assert.equal(edition.selection.pictures.length, 1);
	assert.equal(edition.selection.pictures[0].source.sourceOut, 3.05);
});

test("V3.3 upper estimate accepts exactly 1ms with no extra model round and reviews a larger excess", async () => {
	const asset = candidate("presentation");
	asset.durationSec = 6;
	asset.ranges[0].sourceOut = 6;
	const catalog = publication([asset]);
	const window = { startSec: 0, endSec: 2, basis: "estimated" };
	for (const [extra, accepted] of [[0.001, true], [0.00101, false]]) {
		const proposed = { ...pick(asset, [0, 1], 0), sourceIn: 0, sourceOut: 4 + extra };
		const result = await replay33({ catalog, window,
			steps: [searchWith("外观"), read(asset, [0.5, 2.5]), cover(proposed), ...(!accepted ? [cover({ ...proposed, sourceOut: 4 })] : [])] });
		assert.equal(result.contexts.length, accepted ? 3 : 4);
		assert.equal(result.selection.pictures[0].source.sourceOut, accepted ? proposed.sourceOut : 4);
		assert.equal(result.selection.pictureOffsets[0].startSec, 0);
	}
});

test("AC33-20 resumed targets share one playback interval and retain their own evidence and exact shortfall", async () => {
	const asset = candidate("IMG_1886");
	const catalog = publication([asset]);
	const subject = { ...segment, targets: [target("sheath"), target("hang")] };
	const estimate = 25 / 6;
	const window = { startSec: 0, endSec: estimate, basis: "estimated" };
	const cut = { ...pick(asset, [0, 1], 0), sourceIn: 0.5, sourceOut: 0.5 + 31 / 12 };
	const partial = (picture, detail) => ({ action: "resolve", pictures: [picture], detail, outcome: "partial" });
	const checkpoint = await replay33({ catalog, segment: subject, window, steps: [
		searchWith("刀套"), read(asset, [0.6, 1.1]), searchWith("合刀"), searchWith("套住刀刃"),
		partial(cut, "看不到刀刃入套的过程"),
	], turnBudget: 5 });
	assert.equal(checkpoint.selection.pictureOffsets[0].startSec, 0);
	const resumed = await replay33({ catalog, segment: subject, window, prior: checkpoint.selection, steps: [
		searchWith("挂回"), read(asset, [2.0, 2.9]), searchWith("松手"), searchWith("保持悬挂"),
		partial({ ...cut, sourceOut: cut.sourceOut + 1e-10, startOffsetSec: null, evidenceIds: [2, 3], reason: "松手后仍悬挂" }, "无法辨认冰箱侧面"),
	] });
	assert.equal(resumed.contexts[0].activeTarget.id, "hang");
	assert.equal(resumed.contexts[0].retainedPictures[0].startOffsetSec, 0);
	assert.deepEqual(resumed.contexts[0].allowedActions, ["clip_search"]);
	const { pictures, coverage, pictureOffsets, placementIssue } = resumed.selection;
	assert.equal(pictures.length, 1);
	assert.deepEqual(coverage.map((c) => [c.targetId, c.pictureIds, c.detail]), [
		["sheath", [pictures[0].id], "看不到刀刃入套的过程"],
		["hang", [pictures[0].id], "无法辨认冰箱侧面"],
	]);
	assert.deepEqual(pictures[0].targetEvidence.map((e) => [e.targetId, e.evidence.map((f) => f.frameAtSec)]),
		[["sheath", [0.6, 1.1]], ["hang", [2, 2.9]]]);
	assert.equal(pictures[0].targetEvidence[1].reason, "松手后仍悬挂");
	assert.deepEqual(pictureOffsets, [{ pictureId: pictures[0].id, startSec: 0 }]);
	assert.ok(Math.abs(placementIssue.durationSec - 31 / 12) < 1e-8);
	assert.ok(Math.abs(placementIssue.underBySec - 19 / 12) < 1e-8);

	// Old uncommitted checkpoints stored two picture IDs with automatic ordering.
	const old = structuredClone(resumed.selection);
	const second = { ...old.pictures[0], id: "old-second", targetIds: ["hang"] };
	old.pictures[0].targetIds = ["sheath"];
	old.pictures.push(second);
	old.coverage[1].pictureIds = [second.id];
	delete old.pictureOffsets;
	const repaired = await replay33({ catalog, segment: subject, window, prior: old, steps: [] });
	assert.equal(repaired.contexts.length, 0);
	assert.equal(repaired.selection.pictures.length, 1);
	assert.deepEqual(repaired.selection.coverage, coverage);
});

test("AC33-20 an explicit placement conflict returns both positions; another cut on the same original survives", async () => {
	const asset = candidate("IMG_1886"), catalog = publication([asset]);
	const subject = { ...segment, targets: [target("sheath"), target("hang")] };
	const first = { ...pick(asset, [0, 1], 0), sourceIn: 0, sourceOut: 2 };
	const second = { ...first, sourceIn: 2, sourceOut: 4, evidenceIds: [2, 3], startOffsetSec: 2 };
	const resumed = await replay33({ catalog, segment: subject, steps: [
		searchWith("刀套"), read(asset, [0.5, 1, 2.5, 3]), cover(first),
		searchWith("悬挂"), cover(second, { ...first, startOffsetSec: 2 }), cover({ ...first, startOffsetSec: null }, second),
	] });
	assert.deepEqual(resumed.contexts[5].toolError, {
		code: "PLACEMENT_CONFLICT", detail: resumed.contexts[5].feedback, assetId: asset.assetId,
		sourceIn: 0, sourceOut: 2, acceptedOffsetSec: 0, proposedOffsetSec: 2,
	});
	assert.equal(resumed.contexts[5].retainedPictures.length, 1);
	assert.deepEqual(resumed.selection.pictures.map(({ source, targetIds }) => [source.sourceIn, source.sourceOut, targetIds]),
		[[0, 2, ["sheath", "hang"]], [2, 4, ["hang"]]]);
	assert.deepEqual(resumed.selection.pictureOffsets.map((p) => p.startSec), [0, 2]);
});

test("整段换片要求使用实帧选够原时长，普通调整可用较短区间", async () => {
	const asset = candidate("chicken");
	for (const requireFullCoverage of [true, false]) {
		const selected = pick(asset, [0, 1]);
		const steps = [read(asset), cover(selected)];
		if (requireFullCoverage) steps.push(cover({ ...selected, sourceOut: 3.5 }));
		let feedback;
		const result = await run({
			scope: { ...scope, mode: "adjust" },
			segment: { ...segment, targets: [target("chicken")] },
			window: { startSec: 10, endSec: 13, requireFullCoverage },
			search: async () => publication([asset]),
			decide: async ({ context }) => { feedback = context.feedback; return steps.shift(); },
		});
		assert.deepEqual(steps, []);
		assert.equal(result.selection.pictures[0].source.sourceOut, requireFullCoverage ? 3.5 : 3);
		if (requireFullCoverage) assert.match(feedback, /原时间窗为 3 秒/);
	}
});

test("a playback frame rounded onto the native exclusive end is corrected before N4 returns the cut", async () => {
	const asset = candidate("chicken");
	const first = { ...pick(asset,[1,2]), sourceIn:0.500001,sourceOut:3.000001 };
	const corrected = { ...first,sourceIn:0.51,sourceOut:3.01 };
	const steps = [read(asset,[0.5,1.5,3]),cover(first),cover(corrected)];
	let feedback;
	const result = await run({
		scope:{...scope,mode:"adjust"},segment:{...segment,targets:[target("chicken")]},
		window:{startSec:10,endSec:12.5,requireFullCoverage:true},
		search:async()=>publication([asset]),
		decide:async({context})=>{feedback=context.feedback;return steps.shift();},
	});
	assert.match(feedback,/原生播放时码取整/);
	assert.equal(result.selection.pictures[0].source.sourceOut,3.01);
});

test("精确成片用分配的交付窗查证新片，通常的估算时长不会覆盖它", async () => {
	const asset = candidate("exact");
	const initial = pick(asset, [0, 1]);
	const result = await replay33({ catalog: publication([asset]), window: {startSec: 7, endSec: 10, basis: "estimated", requireFullCoverage: true},
		steps: [searchWith("剪刀"), read(asset), cover(initial), cover({...initial, sourceOut: 3.5})] });
	assert.equal(result.selection.outputWindowSec, 3);
	assert.equal(result.selection.pictures[0].source.sourceOut, 3.5);
	assert.ok(result.contexts.some(row => row.feedback?.includes("分配时长为 3 秒")));
});
