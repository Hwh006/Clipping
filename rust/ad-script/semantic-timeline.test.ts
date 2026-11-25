import { expect, test } from "bun:test";
import { inputError, acceptsConfirmation, toolResource } from "./tool-registry";
import type {
	SegmentSelection,
	SemanticCopy,
	SemanticSegment,
	VerifiedPicture,
} from "./semantic-cut";
import {
	assembleSemanticTimeline,
	type SemanticCaptionPlan,
	type SemanticTimelineInput,
} from "./semantic-timeline";

const recommendation = [
	"我觉得所有厨房剪刀",
	"都应该和瑞士力康",
	"好好学一学。",
];
const food = [
	"这样剪食材的时候",
	"就轻松多了",
	"不用反复使劲捏，",
	"处理鸡肉、鱼蟹这些食材也更顺手。",
];

function picture(id: string, targetId: string, sourceIn = 4): VerifiedPicture {
	const source = {
		clipId: id + "-clip",
		assetId: id + "-asset",
		sourceName: id + ".mp4",
		skuId: "sku",
		sourceFingerprint: "fingerprint",
		publishedRunId: "pub",
		sourceIn,
		sourceOut: sourceIn + 1,
	};
	return {
		id,
		source,
		description: "可见剪刀",
		reason: "帧内可辨",
		targetIds: [targetId],
		evidence: [
			{
				id: 1,
				assetId: source.assetId,
				publishedRunId: source.publishedRunId,
				requestedAtSec: sourceIn + 0.5,
				frameAtSec: sourceIn + 0.5,
				frameRef: "frame",
			},
		],
	};
}

function fixture(): SemanticTimelineInput & {
	captions: SemanticCaptionPlan[];
} {
	const groups = [recommendation, ["没有弹簧结构画面。\n"], food];
	const projectId = "project";
	const taskId = "task";
	const copy: SemanticCopy = {
		text: groups.flat().join(""),
		skuId: "sku",
		source: "user",
		retain: [],
		revision: 2,
	};
	let offset = 0;
	const captions: SemanticCaptionPlan[] = groups.map((cards, index) => ({
		segmentId: `segment-${index}`,
		ranges: cards.map((card) => {
			const start = offset;
			offset += card.length;
			return { start, end: offset };
		}),
	}));
	const segments: SemanticSegment[] = captions.map(
		({ segmentId, ranges }, index) => ({
			id: segmentId,
			criteriaRevision: 3,
			meaning: `段 ${index}`,
			text: groups[index].join(""),
			range: { start: ranges[0].start, end: ranges.at(-1)!.end },
			targets: [
				{
					id: `target-${index}`,
					description: `目标 ${index}`,
					level: "must",
					tags: [],
				},
			],
		}),
	);
	const pictures = [
		[picture("全貌", "target-0"), picture("近景", "target-0", 8)],
		[],
		[picture("剪蟹", "target-2", 2)],
	];
	const selections: SegmentSelection[] = segments.map(
		({ id, criteriaRevision, targets }, index) => ({
			segmentId: id,
			criteriaRevision,
			projectId,
			taskId,
			copyRevision: copy.revision,
			publishRevision: "search",
			pictures: pictures[index],
			coverage: [
				index === 1
					? { targetId: targets[0].id, status: "missing", detail: "找不到弹簧" }
					: {
							targetId: targets[0].id,
							status: "covered",
							pictureIds: pictures[index].map(({ id }) => id),
						},
			],
		}),
	);
	selections[0].pictureOffsets = [
		{ pictureId: "全貌", startSec: 0 },
		{ pictureId: "近景", startSec: 1.4 },
	];
	return {
		projectId,
		taskId,
		revision: 4,
		copy,
		segments,
		selections,
		captions,
	};
}

test("推荐段和剪食材段分别保留 3 卡、4 卡，按 6 字/秒计算，缺画面段仍保留原文字幕和时窗", () => {
	const arrangement = assembleSemanticTimeline(fixture());
	const [intro, missing, demo] = arrangement.segments;
	expect(intro.subtitles.map(({ timeline }) => timeline)).toEqual([
		{ startSec: 0, endSec: 1.5 },
		{ startSec: 1.5, endSec: 17 / 6 },
		{ startSec: 17 / 6, endSec: 22 / 6 },
	]);
	expect(intro.pictures.map(({ timeline }) => timeline.startSec)).toEqual([
		0, 1.4,
	]);
	expect(intro.selection.pictures.map(({ source }) => source.sourceIn)).toEqual(
		[4, 8],
	);
	expect(missing.pictures).toEqual([]);
	expect(missing.subtitles).toHaveLength(1);
	expect(missing.text).toContain("。\n");
	expect(demo.timeline.startSec).toBe(missing.timeline.endSec);
	expect(demo.timeline.endSec - demo.timeline.startSec).toBeCloseTo(34 / 6);
	expect(demo.subtitles).toHaveLength(4);
});

test("已有配音按可靠时码保留字幕位置，缺时码、证据超窗和硬性总时长均阻断", () => {
	const input = fixture();
	const estimated = assembleSemanticTimeline(input);
	const alignment = estimated.segments.map((segment) => ({
		segmentId: segment.id,
		timeline: {
			startSec: segment.timeline.startSec + 1,
			endSec: segment.timeline.endSec + 1,
		},
		subtitles: segment.subtitles.map(({ range, timeline }) => ({
			range,
			timeline: {
				startSec: timeline.startSec + 1,
				endSec: timeline.endSec + 1,
			},
		})),
	}));
	const aligned = assembleSemanticTimeline({
		...input,
		hasNarration: true,
		audioAlignment: alignment,
	});
	expect(aligned.segments[0].subtitles[0].timeline).toEqual({
		startSec: 1,
		endSec: 2.5,
	});
	expect(aligned.segments[0].timeline.basis).toBe("audio-aligned");
	const lastCaptionEnd = aligned.segments.at(-1)!.timeline.endSec;
	expect(() =>
		assembleSemanticTimeline({
			...input,
			hasNarration: true,
			audioAlignment: alignment,
			narrationEndSec: lastCaptionEnd + 3,
			durationConstraint: { kind: "maximum", seconds: lastCaptionEnd + 1 },
		}),
	).toThrow("至多");
	expect(() =>
		assembleSemanticTimeline({ ...input, hasNarration: true }),
	).toThrow("缺少可靠");
	expect(() =>
		assembleSemanticTimeline({
			...input,
			durationConstraint: { kind: "maximum", seconds: 2 },
		}),
	).toThrow("至多2 秒");
	input.selections[0].pictureOffsets![1].startSec = 3;
	expect(() => assembleSemanticTimeline({
		...input,
		hasNarration: true,
		audioAlignment: alignment,
	})).toThrow("超出配音时间窗 0.333 秒");
	input.selections[0].pictureOffsets![1].startSec = 3.2;
	expect(() => assembleSemanticTimeline(input)).toThrow(
		"超出估算时间窗 0.533 秒",
	);
});

test("无配音初剪只为实际采用画面扩展估时窗，最多 0.5 秒", () => {
	const input = fixture();
	const estimate = 22 / 6;
	for (const endSec of [3.67, estimate + 0.5]) {
		input.selections[0].pictureOffsets![1].startSec = endSec - 1;
		const [intro, next] = assembleSemanticTimeline(input).segments;
		expect(intro.timeline.endSec).toBe(endSec);
		expect(intro.pictures[1].timeline.endSec).toBe(endSec);
		expect(intro.selection.pictures[1].source.sourceOut).toBe(9);
		expect(intro.subtitles.at(-1)!.timeline.endSec).toBe(estimate);
		expect(next.timeline.startSec).toBe(endSec);
	}
	input.selections[0].pictureOffsets![1].startSec = estimate + 0.501 - 1;
	expect(() => assembleSemanticTimeline(input)).toThrow("超出估算时间窗 0.501 秒");
});

test("技术中断和确认无片不可能生成，待补段可生成，原文空白和识别字符串不被吞掉", () => {
	const interrupted = fixture();
	interrupted.selections[1].coverage = [
		{
			targetId: "target-1",
			status: "blocked",
			code: "FRAME_NOT_FOUND",
			detail: "取帧失败",
		},
	];
	expect(() => assembleSemanticTimeline(interrupted)).toThrow("取帧失败");
	const missing = fixture();
	for (const selection of missing.selections) {
		selection.pictures = [];
		selection.coverage = [
			{
				targetId: selection.coverage[0].targetId,
				status: "missing",
				detail: "已查完",
			},
		];
	}
	expect(() => assembleSemanticTimeline(missing)).toThrow("没有可用画面");
	const truncated = fixture();
	truncated.captions[1].ranges[0].end -= 1;
	expect(() => assembleSemanticTimeline(truncated)).toThrow("未连续覆盖原文");
});

test("时间线生成工具按语义编排资源和原始用户授权分派，旧分镜调用保持可用", () => {
	const semantic = {
		projectId: "p",
		format: "semantic-cut-v1",
		taskId: "t",
		copyRevision: 1,
		arrangementRevision: 2,
		sceneId: "scene",
	};
	const legacy = {
		projectId: "p",
		storyboardId: "storyboard",
		storyboardRevision: 2,
	};
	expect(inputError("timeline_generate", "chat", "p", semantic)).toBeNull();
	expect(toolResource("timeline_generate", semantic)).toBe("projectId");
	expect(
		inputError("timeline_generate", "chat", "p", {
			...semantic,
			arrangementRevision: -1,
		}),
	).toContain("arrangementRevision");
	expect(
		acceptsConfirmation(
			"timeline_generate",
			"chat",
			{ kind: "user-message", id: "message", text: "用这段文案生成视频" },
			semantic,
		),
	).toBe(true);
	expect(
		acceptsConfirmation(
			"timeline_generate",
			"chat",
			{ kind: "user-message", id: "message", text: "只保存文案" },
			semantic,
		),
	).toBe(false);
	expect(inputError("timeline_generate", "chat", "p", legacy)).toBeNull();
	expect(toolResource("timeline_generate", legacy)).toBe("storyboardId");
	expect(
		acceptsConfirmation(
			"timeline_generate",
			"chat",
			{ kind: "user-message", id: "legacy", text: "生成初剪" },
			legacy,
		),
	).toBe(true);
});
