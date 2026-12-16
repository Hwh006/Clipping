import { expect, test } from "bun:test";
import { inputError, acceptsConfirmation, toolResource } from "./tool-registry";
import type {
	SegmentSelection,
	SemanticCopy,
	SemanticSegment,
	VerifiedPicture,
} from "./semantic-cut";
import { countSubtitleCharacters } from "./semantic-cut";
import {
	assembleSemanticTimeline,
	semanticCaptionPlacements,
	semanticTargetCueWindows,
	validateContinuousSemanticFootage,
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

function picture(id: string, targetId: string, sourceIn = 4, length = 1): VerifiedPicture {
	const source = {
		clipId: id + "-clip",
		assetId: id + "-asset",
		sourceName: id + ".mp4",
		skuId: "sku",
		sourceFingerprint: id + "-fingerprint",
		publishedRunId: "pub",
		sourceIn,
		sourceOut: sourceIn + length,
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

function fixture(groups: string[][] = [recommendation, ["没有弹簧结构画面。\n"], food]): SemanticTimelineInput & {
	captions: SemanticCaptionPlan[];
} {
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
		[picture("全貌", "target-0", 4, 1.4), picture("近景", "target-0", 8, 22 / 6 - 1.4)],
		[picture("同款外观", "target-1", 4, countSubtitleCharacters(groups[1].join("")) / 6)],
		[picture("剪蟹", "target-2", 2, 34 / 6)],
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
					? { targetId: targets[0].id, status: "partial", detail: "找不到弹簧", pictureIds: ["同款外观"] }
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

test("rolling proposals retain actual short placements and shared sources for main-agent review", () => {
	const input = fixture();
	for (const row of input.selections) {
		row.protocol = "v3.6.2";
		row.skuId = input.copy.skuId;
		row.mode = "generate";
		for (const picture of row.pictures) {
			picture.sourceDurationSec = 20;
			picture.source.assetId = "same-source";
			picture.evidence[0].assetId = "same-source";
			picture.evidence[0].playbackRole = "playback";
		}
	}
	const second = input.selections[1].pictures[0];
	second.source.sourceOut = second.source.sourceIn + 0.6;
	const result = assembleSemanticTimeline(input);
	expect(result.segments[1].timeline.endSec - result.segments[1].timeline.startSec).toBeCloseTo(0.6);
	second.source.sourceOut = 21;
	expect(() => assembleSemanticTimeline(input)).toThrow("实帧证据无效");
});

test("推荐段和剪食材段分别保留 3 卡、4 卡，画面连续的语义待补段仍保留原文", () => {
	const arrangement = assembleSemanticTimeline(fixture());
	const [intro, missing, demo] = arrangement.segments;
	expect(intro.subtitles.map(({ timeline }) => timeline)).toEqual([
		{ startSec: 0, endSec: 1.5 },
		{ startSec: 1.5, endSec: 17 / 6 },
		{ startSec: 17 / 6, endSec: 22 / 6 },
	]);
	expect(intro.pictures[0].timeline.startSec).toBe(0);
	expect(intro.pictures[1].timeline.startSec).toBeCloseTo(1.4);
	expect(intro.selection.pictures.map(({ source }) => source.sourceIn)).toEqual(
		[4, 8],
	);
	expect(missing.pictures).toHaveLength(1);
	expect(missing.subtitles).toHaveLength(1);
	expect(missing.text).toContain("。\n");
	expect(demo.timeline.startSec).toBe(missing.timeline.endSec);
	expect(demo.timeline.endSec - demo.timeline.startSec).toBeCloseTo(34 / 6);
	expect(demo.subtitles).toHaveLength(4);
});

test("连续配音段按原生时码判断片尾覆盖，同一播放刻度的舍入差不会触发重查", () => {
	const arrangement = assembleSemanticTimeline(fixture());
	const segment = arrangement.segments.at(-1)!;
	segment.timeline.basis = "audio-aligned";
	Object.assign(segment.selection, {
		protocol: "v3.3", mode: "generate",
		outputWindowSec: segment.timeline.endSec - segment.timeline.startSec,
	});
	segment.pictures.at(-1)!.timeline.endSec = segment.timeline.endSec - 0.000001;
	expect(() => validateContinuousSemanticFootage(arrangement)).not.toThrow();

	segment.pictures.at(-1)!.timeline.endSec = segment.timeline.endSec - 1 / 120_000;
	expect(() => validateContinuousSemanticFootage(arrangement)).toThrow("缺少连续画面");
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
	input.selections[0].pictures[1].source.sourceOut += 0.333333333;
	expect(() => assembleSemanticTimeline({
		...input,
		hasNarration: true,
		audioAlignment: alignment,
	})).toThrow("超出配音时间窗 0.333 秒");
	expect(assembleSemanticTimeline(input).segments[0].timeline.endSec).toBeCloseTo(4);
});

test("无配音拒绝尾部和中间空档，允许完整画面延长并顺延后段", () => {
	const input = fixture();
	const estimate = 22 / 6;
	const second = input.selections[0].pictures[1];
	input.selections[0].pictureOffsets![1].startSec += 0.3;
	expect(() => assembleSemanticTimeline(input)).toThrow("缺少连续画面");
	input.selections[0].pictureOffsets![1].startSec = 1.4;
	second.source.sourceOut -= 0.3;
	expect(() => assembleSemanticTimeline(input)).toThrow("缺少连续画面");
	second.source.sourceOut += 0.6;
	const [intro, next] = assembleSemanticTimeline(input).segments;
	expect(intro.timeline.endSec).toBeCloseTo(estimate + 0.3);
	expect(intro.pictures[1].timeline.endSec).toBe(intro.timeline.endSec);
	expect(intro.subtitles.at(-1)!.timeline.endSec).toBe(estimate);
	expect(next.timeline.startSec).toBe(intro.timeline.endSec);
});

test("技术中断和确认无片不可能生成，待补段可生成，原文空白和识别字符串不被吞掉", () => {
	const interrupted = fixture();
	interrupted.selections[1].pictures = [];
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

test("跨文案段禁止重复原片内容，独立区间仍可采用", () => {
	const input = fixture();
	const first = input.selections[0].pictures[0];
	const third = input.selections[2].pictures[0];
	third.source.sourceFingerprint = first.source.sourceFingerprint;
	const duration = third.source.sourceOut - third.source.sourceIn;
	third.source.sourceIn = first.source.sourceIn;
	third.source.sourceOut = third.source.sourceIn + duration;
	third.evidence[0].frameAtSec = third.source.sourceIn + 0.1;
	expect(() => assembleSemanticTimeline(input)).toThrow("重用了同一原片");
	third.source.sourceIn = first.source.sourceOut;
	third.source.sourceOut = third.source.sourceIn + duration;
	third.evidence[0].frameAtSec = third.source.sourceIn + 0.1;
	expect(() => assembleSemanticTimeline(input)).not.toThrow();
});

test("声称已覆盖的镜头必须出现在该项原文对应的字幕窗", () => {
	const input = fixture();
	const intro = input.segments[0];
	intro.targets[0].quote = recommendation[2];
	const second = {
		id: "target-other",
		description: "展示全貌",
		level: "support" as const,
		tags: [],
	};
	intro.targets.push(second);
	input.selections[0].pictures[1].targetIds = [second.id];
	input.selections[0].coverage = [
		{ targetId: intro.targets[0].id, status: "covered", pictureIds: ["全貌"] },
		{ targetId: second.id, status: "covered", pictureIds: ["近景"] },
	];
	expect(() => assembleSemanticTimeline(input)).toThrow("未放到对应字幕");
	intro.targets[0].quote = recommendation[0];
	const aligned = assembleSemanticTimeline(input);
	input.audioAlignment = aligned.segments.map(({ id, timeline, subtitles }) => ({ segmentId: id, timeline, subtitles }));
	input.hasNarration = true;
	const selection = input.selections[0];
	selection.protocol = "v3.6.2";
	selection.mode = "generate";
	selection.skuId = input.copy.skuId;
	selection.outputWindowSec = aligned.segments[0].timeline.endSec;
	for (const picture of selection.pictures) {
		picture.sourceDurationSec = 20;
		picture.evidence[0].playbackRole = "playback";
	}
	expect(() => assembleSemanticTimeline(input)).not.toThrow();
	intro.targets[0].quote = recommendation[2];
	expect(() => assembleSemanticTimeline(input)).toThrow("未放到对应字幕");
	intro.targets[0].quote = recommendation[0];
	selection.pictures[1].source.sourceOut -= 0.2;
	expect(() => assembleSemanticTimeline(input)).toThrow("缺少连续画面");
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


test("V3.3 keeps the original source endpoints and closes the final caption on real footage within one millisecond", () => {
	const text = "再加上它本身的配色就特別漂亮放在厨房里也像一件精致的小摆件";
	const estimate = countSubtitleCharacters(text) / 6;
	expect(estimate).toBe(29 / 6);
	const make = (sourceOut: number) => {
		const input = fixture([[text.slice(0, 14), text.slice(14)], ["没有弹簧结构画面。"], food]);
		const selected = input.selections[0];
		const chosen = picture("display", "target-0", 2.015, sourceOut - 2.015);
		chosen.source.sourceOut = sourceOut;
		chosen.sourceDurationSec = 15;
		chosen.evidence[0].playbackRole = "playback";
		chosen.evidence.push({ ...chosen.evidence[0], id: 2, requestedAtSec: 4.5, frameAtSec: 4.501667 });
		Object.assign(selected, { mode: "generate", protocol: "v3.3", skuId: input.copy.skuId,
			pictures: [chosen], pictureOffsets: [{ pictureId: chosen.id, startSec: 0 }],
			coverage: [{ targetId: "target-0", status: "covered", pictureIds: [chosen.id] }] });
		input.segments[0].targets[0].quote = text.slice(14);
		return input;
	};
	for (const sourceOut of [6.848, 2.015 + estimate - 0.001, 2.015 + 2 * estimate + 0.001]) {
		const [first, next] = assembleSemanticTimeline(make(sourceOut)).segments;
		expect(first.selection.pictures[0].source.sourceOut).toBe(sourceOut);
		expect(first.timeline.endSec).toBe(sourceOut - 2.015);
		expect(first.subtitles.at(-1)!.timeline.endSec).toBe(Math.min(estimate, first.timeline.endSec));
		expect(first.pictures[0].timeline.endSec).toBe(next.timeline.startSec);
	}
	for (const duration of [estimate - 0.00101, 2 * estimate + 0.00101])
		expect(() => assembleSemanticTimeline(make(2.015 + duration))).toThrow();
	const gap = make(6.848);
	gap.selections[0].pictureOffsets![0].startSec = 0.0003;
	expect(() => assembleSemanticTimeline(gap)).toThrow("缺少连续画面");
	const exact = make(5.015);
	exact.selections[0].outputWindowSec = 3;
	const [planned] = assembleSemanticTimeline(exact).segments;
	expect(planned.timeline.endSec).toBeCloseTo(3, 6);
	expect(planned.subtitles.at(-1)!.timeline.endSec).toBeCloseTo(3, 6);
	expect(planned.text).toBe(text);
	exact.selections[0].outputWindowSec = 2.5;
	expect(() => assembleSemanticTimeline(exact)).toThrow("交付时长");
	const strictTotal = make(6.848);
	const total = assembleSemanticTimeline(strictTotal).segments.at(-1)!.timeline.endSec;
	expect(() => assembleSemanticTimeline({ ...strictTotal, durationConstraint: { kind: "maximum", seconds: total - 0.0003 } })).toThrow("至多");
	const outside = make(6.848);
	outside.selections[0].pictures[0].sourceDurationSec = 6.8479;
	expect(() => assembleSemanticTimeline(outside)).toThrow("实帧证据");
	const strict = make(6.848);
	const aligned = assembleSemanticTimeline(strict).segments.map((s) => ({ segmentId: s.id, timeline: s.timeline, subtitles: s.subtitles }));
	aligned[0] = { ...aligned[0], timeline: { ...aligned[0].timeline, endSec: aligned[0].timeline.endSec - 0.0003 } };
	expect(() => assembleSemanticTimeline({ ...strict, audioAlignment: aligned, hasNarration: true })).toThrow("配音时间窗");
});

test("repair places a quoted target on the same exact or narrated caption window as assembly", () => {
	const {segments, copy, captions} = fixture();
	const segment = segments[0];
	segment.targets[0].quote = recommendation[1];
	const cards = captions[0].ranges;
	const elapsed = recommendation.map(line => countSubtitleCharacters(line));
	const total = elapsed.reduce((sum, count) => sum + count, 0);
	const precise = semanticCaptionPlacements(segment, copy.text, cards, 0, 5);
	const [cue] = semanticTargetCueWindows(segment, precise);
	expect(cue.startSec).toBeCloseTo(5 * elapsed[0] / total);
	expect(cue.endSec).toBeCloseTo(5 * (elapsed[0] + elapsed[1]) / total);
	const narration = cards.map((range, i) => ({ range, timeline: { startSec: 8 + 2*i, endSec: 10 + 2*i } }));
	const spoken = semanticCaptionPlacements(segment, copy.text, cards, 8, undefined, narration);
	expect(semanticTargetCueWindows(segment, spoken)[0]).toMatchObject({startSec: 10, endSec: 12});
});
