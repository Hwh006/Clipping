import { expect, test } from "bun:test";
import {
	SEMANTIC_CUT_FORMAT,
	validateSemanticArrangement,
	validateSegmentSelection, verifyRoughCutSegment,
	type ArrangedSegment,
	type SemanticArrangement,
	type SemanticVideoVersion,
	type VerifiedPicture,
} from "./semantic-cut";

import { arrangeSubtitleEdit } from "./semantic-subtitle-edit";
import { semanticEditRequest } from "./semantic-edit-request";
import { undoSemanticArrangement } from "./semantic-undo";

const copy = {
	text: "先看产品全貌。\n再看看怎么剪鱼。",
	skuId: "sku",
	revision: 7,
	source: "user" as const,
	retain: [],
};
const frame = {
	id: 1,
	requestedAtSec: 11.25,
	frameAtSec: 11.3,
	frameRef: "frame-1",
};
function picture(
	id: string,
	sourceIn: number,
	frameAtSec: number,
): VerifiedPicture {
	const identity = { assetId: `asset-${id}`, publishedRunId: "published-2" };
	return {
		id,
		source: {
			...identity,
			skuId: copy.skuId,
			sourceFingerprint: `sha-${id}`,
			clipId: `index-${id}`,
			sourceName: `${id}.MP4`,
			sourceIn,
			sourceOut: sourceIn + 1,
		},
		description: `可见画面 ${id}`,
		reason: "实帧证据已核对",
		targetIds: ["intro-product"],
		evidence: [{ ...identity, ...frame, frameAtSec }],
	};
}
function segment(
	id: string,
	start: number,
	end: number,
	startSec: number,
	targetId: string,
): ArrangedSegment {
	const range = { start, end };
	const timeline = {
		startSec,
		endSec: startSec + 2,
		basis: "estimated" as const,
	};
	return {
		id,
		text: copy.text.slice(start, end),
		criteriaRevision: 1,
		range,
		meaning: "说明产品画面",
		targets: [
			{ id: targetId, description: "可见产品", level: "must", tags: [] },
		],
		timeline,
		subtitles: [{ range, timeline }],
		pictures: [],
		selection: {
			projectId: "project",
			taskId: "task",
			copyRevision: copy.revision,
			segmentId: id,
			criteriaRevision: 1,
			publishRevision: "catalog-1",
			pictures: [],
			coverage: [{ targetId, status: "missing", detail: "没有相关画面" }],
		},
	};
}
function arrangement(): SemanticArrangement {
	const cut = copy.text.indexOf("再");
	const intro = segment("intro", 0, cut, 0, "intro-product");
	intro.selection.pictures = [
		picture("overview", 11, 11.3),
		picture("closeup", 4, 4.4),
	];
	intro.selection.coverage = [
		{
			targetId: "intro-product",
			status: "covered",
			pictureIds: ["overview", "closeup"],
		},
	];
	intro.pictures = [
		{ pictureId: "overview", timeline: { startSec: 0, endSec: 1 } },
		{ pictureId: "closeup", timeline: { startSec: 1, endSec: 2 } },
	];
	return {
		format: SEMANTIC_CUT_FORMAT,
		projectId: "project",
		taskId: "task",
		revision: 2,
		copy,
		segments: [intro, segment("fish", cut, copy.text.length, 2, "fish-action")],
	};
}

test("语义版本序列化保留完整原稿、一个段内两条素材、独立时码和缺素材段字幕", () => {
	const planned = arrangement();
	const version: SemanticVideoVersion<{ sceneId: string }> = {
		format: SEMANTIC_CUT_FORMAT,
		number: 1,
		operationId: "generation-1",
		sceneId: "scene",
		revision: "revision-1",
		createdAt: 123,
		arrangement: planned,
		snapshot: { sceneId: "scene" },
		segmentElements: planned.segments.map((item) => ({
			segmentId: item.id,
			pictures: item.pictures.map(({ pictureId, timeline }, index) => ({
				pictureId,
				elementId: "video-" + pictureId,
				timeline,
				source: item.selection.pictures[index].source,
			})),
			subtitles: item.subtitles.map((card) => ({
				...card,
				elementId: "text-" + item.id,
			})),
		})),
	};
	const decoded: typeof version = JSON.parse(JSON.stringify(version));
	validateSemanticArrangement(decoded.arrangement);
	expect(decoded).toEqual(version);
	expect(decoded.arrangement.segments.map((item) => item.text).join("")).toBe(
		copy.text,
	);
	expect(
		decoded.segmentElements[0].pictures.map(({ source, timeline }) => [
			source.sourceIn,
			timeline.startSec,
		]),
	).toEqual([
		[11, 0],
		[4, 1],
	]);
	expect(decoded.segmentElements[1].pictures).toHaveLength(0);
	expect(decoded.segmentElements[1].subtitles[0].timeline.startSec).toBe(2);
});

test("查完缺鱼与取帧失败可区分，保留其他目标结果，拒绝过期回执和范围外证据", () => {
	const missing = arrangement();
	const blocked = structuredClone(missing);
	blocked.segments[1].selection.coverage = [
		{
			targetId: "fish-action",
			status: "blocked",
			code: "FRAMES_NOT_FOUND",
			detail: "未读到实际帧",
		},
	];
	const roundtrip: SemanticArrangement = JSON.parse(JSON.stringify(blocked));
	validateSemanticArrangement(missing);
	validateSemanticArrangement(roundtrip);
	expect(missing.segments[1].selection.coverage[0].status).toBe("missing");
	expect(roundtrip.segments[1].selection.coverage[0]).toMatchObject({
		status: "blocked",
		code: "FRAMES_NOT_FOUND",
	});
	expect(roundtrip.segments[0].selection).toEqual(
		missing.segments[0].selection,
	);
	roundtrip.segments[0].selection.pictures[0].evidence[0].frameAtSec = 12;
	expect(() => validateSemanticArrangement(roundtrip)).toThrow("实帧证据");
	missing.segments[0].selection.copyRevision -= 1;
	expect(() => validateSemanticArrangement(missing)).toThrow("采用稿修订");
});

test("保存回执接受 0.2 秒内的取帧偏差，保留采用区间", () => {
	const value = arrangement();
	const { source, evidence: [lastFrame] } = value.segments[0].selection.pictures[0];
	lastFrame.requestedAtSec = source.sourceOut;
	for (const actual of [12.006667, 12.2]) {
		lastFrame.frameAtSec = actual;
		validateSemanticArrangement(value);
	}
	expect(source.sourceOut).toBe(12);
	lastFrame.frameAtSec = 12.200001;
	expect(() => validateSemanticArrangement(value)).toThrow("实帧证据");
	lastFrame.requestedAtSec = 12.01;
	lastFrame.frameAtSec = 12.02;
	expect(() => validateSemanticArrangement(value)).toThrow("实帧证据");
});

test("回执必须对应实际查片条件、发布索引和已采用画面", () => {
	const stale = arrangement();
	stale.segments[0].criteriaRevision++;
	expect(() => validateSemanticArrangement(stale)).toThrow("查片条件修订");
	const noPublication = arrangement();
	delete noPublication.segments[1].selection.publishRevision;
	expect(() => validateSemanticArrangement(noPublication)).toThrow(
		"覆盖结果与采用片段不符",
	);
	const invalid: SemanticArrangement = JSON.parse(
		JSON.stringify(arrangement()).replace(
			'"status":"missing"',
			'"status":"covered"',
		),
	);
	expect(() => validateSemanticArrangement(invalid)).toThrow(
		"覆盖结果与采用片段不符",
	);
});

test("工程编排接受不同字数的字幕，同时校验原文范围和时间窗", () => {
	const planned = arrangement();
	const opening = planned.segments[0];
	const firstCard = "介绍产品使用场景以及观众会遇到的问题";
	const secondCard = "接着演示操作";
	const setCards = (prefix: string) => {
		const text = prefix + secondCard;
		const range = { start: 0, end: text.length };
		planned.copy = { ...planned.copy, text };
		planned.segments = [
			{
				...opening,
				text,
				range,
				subtitles: [
					{
						range: { start: 0, end: prefix.length },
						timeline: { startSec: 0, endSec: 1 },
					},
					{
						range: { start: prefix.length, end: text.length },
						timeline: { startSec: 1, endSec: 2 },
					},
				],
			},
		];
	};
	expect(firstCard.length).toBe(18);
	setCards(firstCard);
	expect(() => validateSemanticArrangement(planned)).not.toThrow();
	setCards(firstCard + "点");
	expect(() => validateSemanticArrangement(planned)).not.toThrow();
	setCards("哈哈哈");
	expect(() => validateSemanticArrangement(planned)).not.toThrow();
	planned.segments[0].subtitles[1].timeline.startSec = 0.5;
	expect(() => validateSemanticArrangement(planned)).toThrow("字幕内容、原文范围或时间窗无效");
});

test("AC33-04 save and readback preserve reference-only frames without extending playback", () => {
	const cut = arrangement();
	const s = cut.segments[0];
	const picture = s.selection.pictures[0];
	s.selection.protocol = "v3.3";
	s.selection.mode = "generate";
	s.selection.skuId = cut.copy.skuId;
	for (const p of s.selection.pictures) {
		p.sourceDurationSec = 20;
		p.evidence[0].playbackRole = "playback";
		p.evidence[0].requestedAtSec = p.evidence[0].frameAtSec;
		p.evidence.push({ ...p.evidence[0], id: 2, frameAtSec: p.source.sourceOut,
			requestedAtSec: p.source.sourceOut, playbackRole: "reference" });
	}
	const saved = JSON.parse(JSON.stringify(cut));
	validateSemanticArrangement(saved);
	const boundary = picture.evidence[1];
	for (const bad of [{ playbackRole: "playback" }, { frameAtSec: -0.1 }, { frameAtSec: 20 },
		{ assetId: "other" }, { publishedRunId: "stale" }]) {
		picture.evidence[1] = { ...boundary, ...bad } as typeof boundary;
		expect(() => validateSegmentSelection(s.selection, cut, s)).toThrow("实帧证据");
	}
	expect(saved.segments[0].selection.pictures[0].source.sourceOut).toBe(12);
});

test("AC33-14 retain verified partial footage, block required gaps and check inclusive duration bounds", () => {
	const s = arrangement().segments[0];
	const item = s.selection.coverage[0];
	s.targets.push({ id: "other", level: "flexible", tags: [], description: "辅助" });
	s.selection.coverage.push({ targetId: "other", status: "missing", detail: "已查证，可省略。" });
	// Actual narration is checked against the aligned audio window during arrangement.
	expect(verifyRoughCutSegment(s, s.selection, null).kind).toBe("ready");
	for (const estimate of [1, 2, 2.001, 0.9995]) expect(verifyRoughCutSegment(s, s.selection, estimate).kind).toBe("ready");
	for (const estimate of [0.99, 2.01, 2.00101, 0.99949]) expect(verifyRoughCutSegment(s, s.selection, estimate).kind).toBe("repair-duration");
	s.selection.coverage[0] = { targetId: item.targetId, status: "partial",
		pictureIds: s.selection.pictures.map(({ id }) => id), detail: "结果动作缺失" };
	expect(verifyRoughCutSegment(s, s.selection, 1)).toMatchObject({ kind: "waiting-user", targetIds: [item.targetId] });
	expect(s.selection.pictures.length).toBe(2);
});


test("初剪保存接受有理由的辅助目标省略，并阻止把必要画面标记为省略", () => {
	const context = arrangement();
	const segment = context.segments[0];
	const { selection } = segment;
	selection.mode = "generate";
	segment.targets.push({ id: "optional", level: "support", tags: [], description: "补充使用体验" });
	selection.coverage.push({ targetId: "optional", status: "omitted", detail: "已采用画面清楚呈现使用效果。" });
	expect(() => validateSegmentSelection(selection, context, segment)).not.toThrow();
	expect(verifyRoughCutSegment(segment, selection, 1).kind).toBe("ready");
	segment.targets.at(-1)!.level = "must";
	expect(() => validateSegmentSelection(selection, context, segment)).toThrow(/覆盖结果与采用片段不符/);
});

test("显式字幕编辑独立保存短文本并可单独撤销", () => {
	const baseline = arrangement();
	const request = semanticEditRequest("把第二段的字幕改成哈哈哈");
	if (request?.kind !== "subtitle") throw new Error("应识别到字幕修改");
	const edited = arrangeSubtitleEdit({ baseline, request, segmentId: "fish" });
	expect(edited.copy).toEqual(baseline.copy);
	expect(edited.segments[1].subtitles[0].text).toBe("哈哈哈");
	expect(edited.segments[1].pictures).toEqual(baseline.segments[1].pictures);
	expect(() => validateSemanticArrangement(edited)).not.toThrow();
	const undone = undoSemanticArrangement({before: baseline, after: edited, current: edited, copyRevision: baseline.copy.revision + 1});
	expect(undone.segments[1].subtitles).toEqual(baseline.segments[1].subtitles);
	expect(semanticEditRequest("回退上一次改字幕")).toMatchObject({ kind: "undo", filter: "subtitle" });
});
