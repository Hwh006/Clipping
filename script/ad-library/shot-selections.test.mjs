import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { validateSelection } from "../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-rules.mjs";
import { shotSelections } from "./shot-selections.mjs";

const assetMatches = [
	{ assetId: "asset", reason: "能显示收纳动作" },
	{ assetId: "other-asset", reason: "能看到同一结果的另一角度" },
];
const matches = [
	{
		assetId: "asset",
		segmentId: "run:0",
		publishRevision: "run",
		fromSec: 1,
		toSec: 3,
	},
	{
		assetId: "other-asset",
		segmentId: "other-run:0",
		publishRevision: "other-run",
		fromSec: 4,
		toSec: 8,
	},
	{
		assetId: "unlisted-asset",
		segmentId: "unlisted:0",
		publishRevision: "unlisted",
		fromSec: 1,
		toSec: 3,
	},
].map((item) => ({
	...item,
	outputKind: "clip_index",
	usability: "usable",
}));
const selected = [
	{ rangeId: "other-run:0", fromSec: 5, toSec: 6, reason: "看到归位后的结果" },
	{ rangeId: "run:0", reason: "可以看清动作路径" },
];

function fixture(t) {
	const db = new DatabaseSync(":memory:");
	t.after(() => db.close());
	let currentRevision = "library-rev-1";
	let current = true;
	let beforeBrowse;
	const create = () =>
		shotSelections({
			db,
			validateSelection,
			browse: async () => {
				await beforeBrowse?.();
				return { publishRevision: currentRevision, matches };
			},
			isCurrent: () => current,
		});
	const manager = create();
	const stored = () =>
		db
			.prepare("SELECT queryId, receipt FROM opencut_shot_query ORDER BY rowid")
			.all()
			.filter(({ receipt }) => receipt !== null)
			.map(({ queryId, receipt }) => ({ queryId, ...JSON.parse(receipt) }));
	const query = {
		projectId: "project",
		shotId: "shot",
		queryId: "query-1",
		targetSkuId: "sku",
		criteriaRevision: 1,
		selection: { durationSec: 2 },
	};
	function offer({
		queryId = query.queryId,
		criteriaRevision = query.criteriaRevision,
		hasDecision = true,
		missing = null,
	} = {}) {
		const key = manager.begin(query.projectId, {
			...query,
			queryId,
			criteriaRevision,
		});
		manager.complete(key, {
			publishRevision: currentRevision,
			assetMatches,
			outcome: hasDecision ? "matched" : "unavailable",
			selected: missing ? [] : selected,
			decision: { missing },
		});
		return {
			projectId: query.projectId,
			shotId: query.shotId,
			queryId,
			criteriaRevision,
			publishRevision: currentRevision,
			selected: missing ? [] : selected,
			assetMatches,
			fallback: false,
		};
	}
	return {
		manager,
		create,
		offer,
		stored,
		setRevision: (value) => {
			currentRevision = value;
		},
		setCurrent: (value) => {
			current = value;
		},
		beforeBrowse: (value) => {
			beforeBrowse = value;
		},
	};
}

test("writeback preserves multi-asset order and interval, and replays the receipt in a fresh command host", async (t) => {
	const f = fixture(t);
	const request = f.offer();
	const result = await f.manager.apply("project", request);
	assert.equal(result.accepted, true);
	assert.deepEqual(result.selectedIds, ["other-run:0", "run:0"]);
	assert.deepEqual(result.selected[1], {
		rangeId: "run:0",
		fromSec: 1,
		toSec: 3,
		reason: selected[1].reason,
	});
	assert.deepEqual(result.rejectedReasons, []);
	assert.equal(result.selection.source, "skill");
	assert.equal(result.selection.criteriaRevision, 1);
	assert.equal(result.selection.queryId, "query-1");
	assert.equal(result.selection.publishRevision, "library-rev-1");
	assert.ok(Number.isFinite(result.selection.decidedAt));
	assert.equal(Object.hasOwn(result, "chosenRange"), false);
	assert.deepEqual(await f.create().apply("project", request), result);
	assert.equal(f.stored().length, 1);
});

test("rejects out-of-bounds, too-long, and unknown intervals without adopting part of a decision", async (t) => {
	const f = fixture(t);
	const request = f.offer();
	for (const [invalid, expected] of [
		[{ ...selected[0], fromSec: 3 }, /超出索引时码/],
		[{ ...selected[0], fromSec: 4, toSec: 7 }, /超过镜头时长/],
		[{ ...selected[0], rangeId: "unknown:0" }, /不在输入清单/],
		[{ ...selected[1], rangeId: "unlisted:0" }, /不在输入清单/],
	]) {
		const result = await f.manager.apply("project", {
			...request,
			selected: [selected[1], invalid],
		});
		assert.equal(result.accepted, false);
		assert.deepEqual(result.selectedIds, []);
		assert.match(result.rejectedReasons[0].reason, expected);
		assert.equal(result.rejectedReasons[0].rangeId, invalid.rangeId);
	}
	assert.equal(f.stored().length, 0);
	assert.equal((await f.manager.apply("project", request)).accepted, true);
});

test("rejects wrong project, stale criteria, changed library revision and stale raw publications", async (t) => {
	const f = fixture(t);
	const request = f.offer();
	await assert.rejects(f.manager.apply("another-project", request), {
		status: 422,
	});
	await assert.rejects(
		f.manager.apply("project", { ...request, criteriaRevision: 0 }),
		(error) => error.status === 409 && error.extra.code === "STALE_SELECTION",
	);
	f.setRevision("library-rev-2");
	await assert.rejects(
		f.manager.apply("project", request),
		(error) => error.status === 409 && error.extra.code === "STALE_SELECTION",
	);
	f.setRevision("library-rev-1");
	f.setCurrent(false);
	await assert.rejects(
		f.manager.apply("project", request),
		(error) => error.status === 409 && error.extra.rejectedReasons.length === 2,
	);
	assert.equal(f.stored().length, 0);
});

test("a newer query supersedes an in-flight write, while distinct completed queries have distinct receipts", async (t) => {
	const f = fixture(t);
	const older = f.offer();
	let latest;
	f.beforeBrowse(() => {
		f.beforeBrowse(undefined);
		latest = f.offer({ queryId: "query-2", criteriaRevision: 2 });
	});
	await assert.rejects(
		f.manager.apply("project", older),
		(error) => error.status === 409 && error.extra.code === "STALE_SELECTION",
	);
	const first = await f.manager.apply("project", latest);
	assert.equal(first.accepted, true);
	const next = f.offer({ queryId: "query-3", criteriaRevision: 2 });
	const second = await f.manager.apply("project", {
		...next,
		selected: [selected[1]],
	});
	assert.deepEqual(second.selectedIds, ["run:0"]);
	assert.deepEqual(
		f.stored().map(({ queryId }) => queryId),
		["query-2", "query-3"],
	);
	assert.deepEqual(await f.manager.apply("project", latest), first);
	assert.equal(f.stored().length, 2);
});

test("an unavailable recommendation does not write a false empty result, but an explicit absence may", async (t) => {
	const f = fixture(t);
	const unavailable = f.offer({ hasDecision: false });
	await assert.rejects(
		f.manager.apply("project", { ...unavailable, selected: [] }),
		(error) => error.status === 409 && error.extra.code === "STALE_SELECTION",
	);
	const missing = f.offer({ queryId: "query-2", missing: "没有拍到剪切动作" });
	const result = await f.manager.apply("project", missing);
	assert.equal(result.accepted, true);
	assert.deepEqual(result.selectedIds, []);
	assert.deepEqual(
		f.stored().map(({ queryId }) => queryId),
		["query-2"],
	);
});
