import { expect, test } from "bun:test";
import { canVerifyFootageCondition, replacementRequirement, replaceProjectSegment, historicalProjectSegment, reuseProjectSegment } from "./project-picture-edit";

test("a selection receipt proves availability only for a positive footage condition", () => {
	expect(canVerifyFootageCondition("如果找到合适的剪鸡素材，就替换第二段。")).toBe(true);
	expect(canVerifyFootageCondition("有空先查素材；若有可用画面，则换上。")).toBe(true);
	for (const message of [
		"如果只有开头变了，把第二段换成新镜头。",
		"如果没找到剪鸡的素材就跳过。",
		"如果找到合适素材，而且只有开头变了，就换第二段。",
		"如果找到素材，如果主管也确认，就换。",
	])
		expect(canVerifyFootageCondition(message)).toBe(false);
});

test("a rounded model out-point fits when it plays through the same native tick", () => {
	const version = fixture();
	const [target] = locateSemanticPictureEdit({ version,kind:"replace",elementId:"element-chicken" });
	const exact = answer({ version,target,duration:2 });
	exact.pictures[0].source.sourceOut -= 0.000000333333;
	const result = planSemanticPictureEdit({version,target,selection:exact,requestedSeconds:2});
	expect(result.arrangement.segments[0].pictures[0].timeline).toEqual({startSec:0,endSec:2});
	exact.pictures[0].source.sourceOut -= 0.0003;
	expect(() => planSemanticPictureEdit({version,target,selection:exact,requestedSeconds:2})).toThrow(/指定时长/);
});
import { undoSemanticArrangement } from "./semantic-undo";
import { adjustmentDiff } from "./rolling-adjustment";
import { advance, resumeWorkflow } from "./rolling-workflow";
import { arrangeSubtitleEdit } from "./semantic-subtitle-edit";
import {
	historicalPictureSelection,
	locateSemanticPictureEdit,
	planSemanticPictureEdit,
	semanticPictureEditSearch,
	SemanticPictureEditError,
	type SemanticPictureEditTarget,
} from "./semantic-picture-edit";
import {
	SEMANTIC_CUT_FORMAT,
	type ArrangedSegment,
	type SegmentSelection,
	type SemanticVideoVersion,
	type VerifiedPicture,
} from "./semantic-cut";

const copy = {
	text: "厨剪处理鸡肉鱼蟹。\n另一次剪蟹真方便。",
	skuId: "sku",
	revision: 1,
	source: "user" as const,
	retain: [],
};

function picture({
	id,
	targetIds,
	duration = 2,
	description,
}: {
	id: string;
	targetIds: string[];
	duration?: number;
	description?: string;
}): VerifiedPicture {
	const identity = { assetId: "asset-" + id, publishedRunId: "pub-" + id };
	return {
		id,
		targetIds,
		description: description ?? id,
		reason: "已验证完整画面",
		source: {
			...identity,
			sourceName: `${id}.MP4`,
			skuId: copy.skuId,
			clipId: `clip-${id}`,
			sourceFingerprint: `fingerprint-${id}`,
			sourceIn: 6,
			sourceOut: 6 + duration,
		},
		evidence: [
			{
				...identity,
				id: 1,
				frameRef: "frame",
				requestedAtSec: 6,
				frameAtSec: 6,
			},
		],
	};
}

function fixture(): SemanticVideoVersion<null> {
	const offset = copy.text.indexOf("另");
	const specs = [
		{
			id: "food",
			start: 0,
			end: 7,
			range: { start: 0, end: offset },
			positions: [0, 4],
			pictures: [
				picture({
					id: "chicken",
					targetIds: ["chicken"],
					description: "剪切整鸡",
				}),
				picture({ id: "crab", targetIds: ["crab"], description: "剪开蟹壳" }),
			],
			goals: [
				["chicken", "剪鸡"],
				["fish", "剪鱼"],
				["crab", "剪蟹"],
			],
		},
		{
			id: "close",
			start: 7,
			end: 9,
			range: { start: offset, end: copy.text.length },
			positions: [7],
			pictures: [
				picture({
					id: "another-crab",
					targetIds: ["second-crab"],
					description: "剪断蟹腿",
				}),
			],
			goals: [["second-crab", "剪蟹"]],
		},
	];
	const segments = specs.map(
		({
			id,
			start,
			end,
			range,
			positions,
			pictures,
			goals,
		}): ArrangedSegment => {
			const timeline = {
				startSec: start,
				endSec: end,
				basis: "estimated" as const,
			};
			return {
				id,
				range,
				text: copy.text.slice(range.start, range.end),
				meaning: id === "food" ? "食材操作" : "使用感受",
				criteriaRevision: 1,
				targets: goals.map(([targetId, description]) => ({
					id: targetId,
					description,
					level: "must",
					tags: [],
				})),
				timeline,
				subtitles: [{ range, timeline }],
				pictures: pictures.map(({ id }, index) => ({
					pictureId: id,
					timeline: {
						startSec: positions[index],
						endSec: positions[index] + 2,
					},
				})),
				selection: {
					projectId: "project",
					taskId: "task",
					copyRevision: copy.revision,
					segmentId: id,
					criteriaRevision: 1,
					publishRevision: "catalog",
					pictures,
					coverage: goals.map(([targetId]) => {
						const item = pictures.find(({ targetIds }) =>
							targetIds.includes(targetId),
						);
						return item
							? { targetId, status: "covered" as const, pictureIds: [item.id] }
							: {
									targetId,
									status: "missing" as const,
									detail: "未找到真实剪鱼",
								};
					}),
				},
			};
		},
	);
	const arrangement = {
		format: SEMANTIC_CUT_FORMAT,
		projectId: "project",
		taskId: "task",
		revision: 1,
		copy,
		segments,
	} as const;
	return {
		...arrangement,
		arrangement,
		format: SEMANTIC_CUT_FORMAT,
		number: 2,
		operationId: "operation",
		sceneId: "scene",
		revision: "stored-scene",
		createdAt: 0,
		snapshot: null,
		segmentElements: segments.map((segment) => ({
			segmentId: segment.id,
			pictures: segment.pictures.map(({ pictureId, timeline }, index) => ({
				pictureId,
				timeline,
				elementId: `element-${pictureId}`,
				source: segment.selection.pictures[index].source,
			})),
			subtitles: segment.subtitles.map((item) => ({
				...item,
				elementId: `sub-${segment.id}`,
			})),
		})),
	};
}

function answer({
	version,
	target,
	duration,
	id = "candidate",
}: {
	version: ReturnType<typeof fixture>;
	target: SemanticPictureEditTarget;
	duration: number;
	id?: string;
}): SegmentSelection {
	const { segment } = semanticPictureEditSearch({ version, target });
	const targetIds = segment.targets.map(({ id }) => id);
	return {
		projectId: version.arrangement.projectId,
		taskId: version.arrangement.taskId,
		segmentId: segment.id,
		criteriaRevision: segment.criteriaRevision,
		copyRevision: copy.revision,
		publishRevision: "new-catalog",
		pictures: [picture({ id, targetIds, duration })],
		coverage: targetIds.map((targetId) => ({
			targetId,
			status: "covered",
			pictureIds: [id],
		})),
	};
}

test("V3.6.2 classifies the final diff on a legacy saved scene, including mixed changes", () => {
	const version = fixture();
	const before = version.arrangement;
	const [target] = locateSemanticPictureEdit({ version, kind: "replace", elementId: "element-chicken" });
	const selection = answer({ version, target, duration: 2 });
	Object.assign(selection, { protocol: "v3.6.2", mode: "adjust", skuId: copy.skuId });
	selection.pictures[0].sourceDurationSec = 10;
	selection.pictures[0].evidence[0].playbackRole = "playback";
	const replaced = planSemanticPictureEdit({ version, target, selection }).arrangement;
	const subtitle = (baseline: typeof before) => arrangeSubtitleEdit({ baseline, segmentId: "food",
		request: { kind: "subtitle", preview: false, replacement: "字幕更新", target: { segmentNumber: 1 } } });
	for (const [after, visual] of [[subtitle(before), false], [replaced, true], [subtitle(replaced), true]] as const) {
		const cp = resumeWorkflow(undefined, { mode: "adjust", projectId: before.projectId, taskId: before.taskId,
			runId: "adjust", sceneId: "new-version", attempt: 1, targets: ["food"] });
		advance(cp, { type: "plan", segmentId: "food", detail: { target } });
		const { beforePictures, afterPictures, changed } = adjustmentDiff(before, after);
		expect(changed.map(row => row.id)).toEqual(visual ? ["food"] : []);
		advance(cp, { type: "submit", beforePictures, afterPictures, baseline: version.revision, patch: after });
		expect(cp.core.phase).toBe(visual ? "reflecting" : "ready");
		expect(cp.core.reflect?.result).toBe(visual ? undefined : "skipped");
		expect(after.segments[1]).toEqual(before.segments[1]);
	}
});

test("同一描述有两条时返回各自的真实元素和时码，缺鱼时不会定位到别的食材", () => {
	const version = fixture();
	const matches = locateSemanticPictureEdit({
		version,
		kind: "replace",
		query: "剪螃蟹",
	});
	expect(matches.map(({ timeline }) => timeline.startSec)).toEqual([4, 7]);
	expect(
		locateSemanticPictureEdit({
			version,
			kind: "replace",
			query: "剪蟹",
			atSec: 5,
		})[0],
	).toMatchObject({ elementId: "element-crab", description: "剪开蟹壳" });
	expect(
		locateSemanticPictureEdit({ version, kind: "replace", query: "剪鱼" }),
	).toEqual([]);
	expect(
		locateSemanticPictureEdit({ version, kind: "fill", query: "剪蟹" }),
	).toEqual([]);
});

test("同窗换片只替换目标来源，未授权写入的方案可重复计算", () => {
	const version = fixture();
	const before = structuredClone(version);
	const target = locateSemanticPictureEdit({
		version,
		kind: "replace",
		elementId: "element-crab",
	})[0];
	const selection = answer({ version, target, duration: 2 });
	const proposed = planSemanticPictureEdit({
		version,
		target,
		selection,
		requestedSeconds: 2,
	});
	expect(proposed.changes).toEqual({
		segmentId: "food",
		pictureIds: ["crab"],
		elementId: "element-crab",
	});
	expect(proposed.arrangement.revision).toBe(2);
	expect(proposed.arrangement.segments[0].criteriaRevision).toBeGreaterThan(
		version.number,
	);
	expect(proposed.arrangement.segments[0].selection.criteriaRevision).toBe(
		selection.criteriaRevision,
	);
	expect(proposed.arrangement.segments[0].pictures).toEqual(
		version.arrangement.segments[0].pictures,
	);
	expect(proposed.arrangement.segments[0].subtitles).toEqual(
		version.arrangement.segments[0].subtitles,
	);
	expect(proposed.arrangement.segments[0].selection.pictures[0]).toEqual(
		version.arrangement.segments[0].selection.pictures[0],
	);
	expect(
		proposed.arrangement.segments[0].selection.pictures[1].source.sourceName,
	).toBe("candidate.MP4");
	expect(proposed.arrangement.segments[1]).toBe(
		version.arrangement.segments[1],
	);
	expect(version).toEqual(before);
	expect(planSemanticPictureEdit({ version, target, selection })).toEqual(
		proposed,
	);
});

test("原窗超长、过期片段及同一旧区间均不给出写入方案", () => {
	const version = fixture();
	const target = locateSemanticPictureEdit({
		version,
		kind: "replace",
		elementId: "element-crab",
	})[0];
	const longer = answer({ version, target, duration: 3 });
	expect(() =>
		planSemanticPictureEdit({ version, target, selection: longer }),
	).toThrow("核验候选为 3 秒，原窗口为 2 秒");
	expect(() =>
		planSemanticPictureEdit({
			version,
			target,
			selection: longer,
			requestedSeconds: 1.5,
		}),
	).toThrow("指定时长为 1.5 秒");
	const repeated = answer({ version, target, duration: 2, id: "crab" });
	expect(() =>
		planSemanticPictureEdit({ version, target, selection: repeated }),
	).toThrow("不同的已核对区间");
	expect(() =>
		semanticPictureEditSearch({
			version: { ...version, revision: "manual" },
			target,
		}),
	).toThrow("发生变化");
	const shortened = answer({ version, target, duration: 1.5 });
	const edited = planSemanticPictureEdit({
		version,
		target,
		selection: shortened,
		requestedSeconds: 1.5,
	});
	expect(edited.arrangement.segments[0].pictures[1].timeline).toEqual({
		startSec: 4,
		endSec: 5.5,
	});
	expect(edited.arrangement.segments[1].timeline.startSec).toBe(7);
});

test("超窗后只按复用原起点的准确范围使用段内空位", () => {
	const version = fixture();
	const target = locateSemanticPictureEdit({
		version,
		kind: "replace",
		elementId: "element-crab",
	})[0];
	const selection = answer({ version, target, duration: 3 });
	let proposal: unknown;
	try {
		planSemanticPictureEdit({
			version,
			target,
			selection,
			requestedSeconds: 3,
		});
	} catch (error) {
		if (!(error instanceof SemanticPictureEditError)) throw error;
		proposal = error.expansion;
	}
	expect(proposal).toEqual({
		picture: selection.pictures[0],
		before: { startSec: 4, endSec: 6 },
		after: { startSec: 4, endSec: 7 },
	});
	const result = planSemanticPictureEdit({
		version,
		target,
		selection,
		expandedEndSec: 7,
	});
	expect(result.arrangement.segments[0].pictures[1].timeline).toEqual({
		startSec: 4,
		endSec: 7,
	});
	expect(result.arrangement.segments[0].subtitles).toEqual(
		version.arrangement.segments[0].subtitles,
	);
	expect(result.arrangement.segments[1]).toBe(version.arrangement.segments[1]);
	expect(() =>
		planSemanticPictureEdit({
			version,
			target,
			selection,
			expandedEndSec: 6.5,
		}),
	).toThrow();
	const tooLong = answer({ version, target, duration: 4 });
	expect(() =>
		planSemanticPictureEdit({
			version,
			target,
			selection: tooLong,
			expandedEndSec: 8,
		}),
	).toThrow();
});

test("补鱼只在本段空窗写入，放不下和读帧失败都保留原版缺项", () => {
	const version = fixture();
	const target = locateSemanticPictureEdit({
		version,
		kind: "fill",
		query: "剪鱼",
	})[0];
	expect(semanticPictureEditSearch({ version, target })).toMatchObject({
		window: { startSec: 0, endSec: 2 },
		segment: { targets: [{ id: "fish" }] },
	});
	const failed = answer({ version, target, duration: 2 });
	failed.coverage = [
		{
			targetId: "fish",
			status: "blocked",
			code: "FRAMES_NOT_FOUND",
			detail: "鱼原片取帧失败",
		},
	];
	failed.pictures = [];
	expect(() =>
		planSemanticPictureEdit({ version, target, selection: failed }),
	).toThrow("鱼原片取帧失败");
	const output = planSemanticPictureEdit({
		version,
		target,
		selection: answer({ version, target, duration: 2, id: "fish-new" }),
	});
	const draft = output.arrangement.segments[0];
	expect(draft.pictures.map(({ timeline }) => timeline.startSec)).toEqual([
		0, 2, 4,
	]);
	expect(draft.selection.coverage[1]).toEqual({
		targetId: "fish",
		status: "covered",
		pictureIds: output.changes.pictureIds,
	});
	expect(draft.subtitles).toBe(version.arrangement.segments[0].subtitles);
	expect(version.arrangement.segments[0].selection.coverage[1].status).toBe(
		"missing",
	);
	expect(() =>
		planSemanticPictureEdit({
			version,
			target,
			selection: answer({ version, target, duration: 3 }),
		}),
	).toThrow("原窗最长空位为 2 秒");
});

test("旧版来源和当前写入目标独立校验，只替换引用位置", () => {
	const current = fixture();
	const source = {
		...fixture(),
		number: 1,
		sceneId: "historic",
		revision: "historic-rev",
	};
	const target = locateSemanticPictureEdit({
		version: current,
		kind: "replace",
		elementId: "element-crab",
	})[0];
	const sourceTarget = locateSemanticPictureEdit({
		version: source,
		kind: "replace",
		elementId: "element-another-crab",
	})[0];
	if (target.kind !== "replace" || sourceTarget.kind !== "replace")
		throw Error("验收夹具需要明确的当前与历史片段");
	const selection = historicalPictureSelection({
		current,
		target,
		source,
		sourceTarget,
	});
	expect(selection).toMatchObject({
		taskId: "task",
		segmentId: "food",
		pictures: [
			{ targetIds: ["crab"], source: { sourceName: "another-crab.MP4" } },
		],
	});
	const result = planSemanticPictureEdit({
		version: current,
		target,
		selection,
	});
	expect(result.changes).toMatchObject({ elementId: "element-crab" });
	expect(result.arrangement.segments[1]).toBe(current.arrangement.segments[1]);
	expect(() =>
		historicalPictureSelection({
			current,
			target,
			source: {
				...source,
				arrangement: { ...source.arrangement, taskId: "other" },
			},
			sourceTarget,
		}),
	).toThrow("项目、任务或商品规格不一致");
});

test("AC33-09：撤销换片仅还原该次修改，保留后续字幕文字；同一画面再次换片时等待取舍", () => {
	const version = fixture();
	const [target] = locateSemanticPictureEdit({ version, kind: "replace", elementId: "element-chicken" });
	const after = planSemanticPictureEdit({ version, target, selection: answer({ version, target, duration: 2 }) }).arrangement;
	const current = structuredClone(after);
	current.revision++;
	current.copy.revision++;
	current.copy.text = current.copy.text.replace("厨剪", "剪刀");
	current.segments[0].text = current.segments[0].text.replace("厨剪", "剪刀");
	for (const s of current.segments) s.selection.copyRevision = current.copy.revision;
	const result = undoSemanticArrangement({ before: version.arrangement, after, current, copyRevision: 11 });
	expect(result.segments[0].selection.pictures).toEqual(version.arrangement.segments[0].selection.pictures);
	expect(result.segments[0].text).toBe(current.segments[0].text);
	expect(result.copy).toEqual(current.copy);
	expect(result.revision).toBe(current.revision + 1);
	current.segments[0].selection.pictures[0].source.sourceName = "第三次调整的原片";
	expect(() => undoSemanticArrangement({ before: version.arrangement, after, current, copyRevision: 11 })).toThrow("后续编辑");
});

test("按次撤销保留跳过段的采用稿原文和字幕偏移", () => {
	const version = fixture();
	const source = version.arrangement.segments;
	version.arrangement.sourceSegments = source;
	version.arrangement.segments = [source[1]];
	version.segmentElements = [version.segmentElements[1]];
	const [target] = locateSemanticPictureEdit({ version, kind: "replace", elementId: "element-another-crab" });
	const after = planSemanticPictureEdit({ version, target, selection: answer({ version, target, duration: 2 }) }).arrangement;
	const result = undoSemanticArrangement({ before: version.arrangement, after, current: after, copyRevision: 5 });
	expect(result.copy.text).toBe(version.arrangement.copy.text);
	expect(result.segments[0].range).toEqual(source[1].range);
	expect(result.segments[0].selection.pictures).toEqual(source[1].selection.pictures);
});

test("a whole segment keeps captions and adjacent rows and can restore a historical multi-picture placement", () => {
	const baseline = fixture().arrangement;
	const row = baseline.segments[0];
	const requirement = replacementRequirement(row, "显示切开的鸡身", 2);
	const full = picture({id:"new-cut",targetIds:[requirement.targets[0].id],duration:7});
	const selection: SegmentSelection = {...row.selection,criteriaRevision:2,pictures:[full],
		coverage:[{targetId:requirement.targets[0].id,status:"covered",pictureIds:[full.id]}]};
	const changed = replaceProjectSegment(baseline, requirement, selection);
	expect(changed.segments[0].pictures.map(p=>p.pictureId)).toEqual(["new-cut"]);
	expect(changed.segments[0].subtitles).toEqual(row.subtitles);
	expect(changed.segments[0].timeline).toEqual(row.timeline);
	expect(changed.segments[1]).toEqual(baseline.segments[1]);
	const restored=historicalProjectSegment(changed,row.id,baseline,row.id);
	expect(restored.segments[0].pictures).toEqual(row.pictures);
	expect(restored.segments[0].selection.pictures).toEqual(row.selection.pictures);
	expect(restored.segments[1]).toEqual(baseline.segments[1]);
	expect(()=>replaceProjectSegment(baseline,requirement,{...selection,pictures:[picture({id:"new-cut",targetIds:[requirement.targets[0].id],duration:3})]})).toThrow(/时长/);
});

test("reuse original segment five for self-sharpening, with separate operation footage in segment five", () => {
	const template = fixture().arrangement;
	const lines = ["开场", "产品介绍", "剪食材", "最聪明的是它还做了自磨刃设计", "每次开合一直都很顺畅"];
	let offset = 0;
	let startSec = 0;
	const segments = lines.map((text, index): ArrangedSegment => {
		const duration = index === 4 ? 4.5 : index === 3 ? 3.5 : 2;
		const id = "segment-" + (index + 1);
		const timeline = { startSec, endSec:startSec + duration, basis:"estimated" as const };
		const range = { start:offset, end:offset + text.length };
		const targetId = "visual-" + id;
		const footage = picture({ id:"original-" + id, targetIds:[targetId], duration });
		startSec += duration;
		offset = range.end;
		return { ...template.segments[1], id, text, range, timeline, subtitles:[{range,timeline}],
			targets:[{id:targetId,description:text,level:"must",tags:[]}], pictures:[{pictureId:footage.id,timeline}],
			selection:{ ...template.segments[1].selection, segmentId:id, pictures:[footage],
				coverage:[{targetId,status:"covered",pictureIds:[footage.id]}] } };
	});
	const baseline = { ...template, copy:{ ...template.copy, text:lines.join("") }, segments, durationSec:startSec };
	const fourth = segments[3], fifth = segments[4];
	const requirement = replacementRequirement(fifth, "用操作演示证明开合顺畅", 2);
	const demonstration = picture({id:"operation-demo",targetIds:[requirement.targets[0].id],duration:4.5});
	const updated = replaceProjectSegment(baseline, requirement, { ...fifth.selection, criteriaRevision:2, pictures:[demonstration],
		coverage:[{targetId:requirement.targets[0].id,status:"covered",pictureIds:[demonstration.id]}] });
	expect(() => reuseProjectSegment(baseline, fourth.id, baseline, fifth.id)).toThrow(/重用了同一原片/);
	const result = reuseProjectSegment(updated, fourth.id, baseline, fifth.id);
	expect(result.segments[3].selection.pictures[0].source).toMatchObject({sourceName:"original-segment-5.MP4",sourceIn:6,sourceOut:9.5});
	expect(result.segments[3].subtitles).toEqual(fourth.subtitles);
	expect(result.segments[4].selection.pictures).toEqual([demonstration]);
	expect(result.segments.slice(0,3)).toEqual(segments.slice(0,3));
});
