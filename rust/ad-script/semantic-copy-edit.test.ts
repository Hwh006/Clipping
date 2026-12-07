import { expect, test } from "bun:test";
import {
	applySemanticCopyReplacement,
	assembleSemanticCopyEdit,
	completeSemanticCopyEdit,
	finalizeSemanticCopyRevision,
	planSemanticCopyEdit,
	scopeSemanticCopyEdit,
	semanticCopyPictureKey,
} from "./semantic-copy-edit";
import {
	SEMANTIC_CUT_FORMAT,
	validateSemanticArrangement,
	type SemanticArrangement,
} from "./semantic-cut";

function fixture(): SemanticArrangement {
	const data = [
		{
			id: "spring",
			text: "弹簧让开合更省力。",
			meaning: "解释弹簧助力",
			descriptions: ["开合结构"],
		},
		{
			id: "food",
			text: "这样剪鸡、剪鱼、剪蟹都方便。",
			meaning: "展示剪食材的用途",
			descriptions: ["剪鸡", "剪鱼", "剪蟹"],
		},
		{
			id: "end",
			text: "我们最后再把剪刀归位。",
			meaning: "展示剪刀归位",
			descriptions: ["归位"],
		},
	];
	const projectId = "project";
	const taskId = "task";
	const copy = {
		text: data.map(({ text }) => text).join(""),
		skuId: "sku",
		revision: 1,
		source: "user" as const,
		retain: [],
	};
	let offset = 0;
	const segments = data.map(({ id, text, meaning, descriptions }, row) => {
		const startSec = row * 5;
		const range = { start: offset, end: offset + text.length };
		offset = range.end;
		const targets = descriptions.map((description, index) => ({
			id: `${id}:target:${index}`,
			description,
			level: "support" as const,
			tags: [],
		}));
		const pictures = targets.map(({ id }, index) => {
			const assetId = `asset-${row}-${index}`;
			return {
				id: `picture-${index}`,
				targetIds: [id],
				description: descriptions[index],
				reason: "原片实帧可辨认",
				source: {
					skuId: copy.skuId,
					assetId,
					clipId: `clip-${index}`,
					sourceName: `source-${row}-${index}.mp4`,
					sourceFingerprint: `hash-${assetId}`,
					publishedRunId: "current",
					sourceIn: 1,
					sourceOut: 2,
				},
				evidence: [
					{
						id: 1,
						assetId,
						publishedRunId: "current",
						frameAtSec: 1.5,
						requestedAtSec: 1.5,
						frameRef: "ref",
					},
				],
			};
		});
		return {
			id,
			text,
			meaning,
			range,
			criteriaRevision: 1,
			targets,
			...(id === "food" && { contextSegmentIds: ["spring"] }),
			timeline: { startSec, endSec: startSec + 5, basis: "estimated" as const },
			subtitles: [{ range, timeline: { startSec, endSec: startSec + 2 } }],
			pictures: pictures.map(({ id: pictureId }, index) => ({
				pictureId,
				timeline: { startSec: startSec + index, endSec: startSec + index + 1 },
			})),
			selection: {
				projectId,
				taskId,
				copyRevision: 1,
				segmentId: id,
				criteriaRevision: 1,
				publishRevision: "snapshot",
				pictures,
				coverage: targets.map(({ id: targetId }, index) => ({
					targetId,
					status: "covered" as const,
					pictureIds: [pictures[index].id],
				})),
			},
		};
	});
	return {
		format: SEMANTIC_CUT_FORMAT,
		projectId,
		taskId,
		revision: 1,
		copy,
		segments,
	};
}

test("删去剪蟹只更新食材段，保留已复核的剪鸡剪鱼画面和其他段的实际时码", () => {
	const baseline = fixture();
	validateSemanticArrangement(baseline);
	const start = baseline.copy.text.indexOf("、剪蟹");
	const range = { start, end: start + "、剪蟹".length };
	const copy = applySemanticCopyReplacement({
		baseline,
		range,
		replacement: "",
		copyRevision: 2,
	});
	const scope = scopeSemanticCopyEdit({ baseline, copy, range });
	const segments = scope.shifted.map((segment) =>
		segment.id === "food"
			? {
					...segment,
					targets: segment.targets
						.slice(0, 2)
						.map((target, index) => ({ ...target, id: `new-${index}` })),
				}
			: segment,
	);
	const edit = finalizeSemanticCopyRevision({
		baseline,
		range,
		copy,
		segments,
		criteriaRevision: 2,
	});
	expect(edit.affectedSegmentIds).toEqual(["food"]);
	expect(edit.changedTextSegmentIds).toEqual(["food"]);
	const verifiedPictures = new Set(
		baseline.segments[1].pictures
			.slice(0, 2)
			.map(({ pictureId }) =>
				semanticCopyPictureKey({ segmentId: "food", pictureId }),
			),
	);
	const plan = planSemanticCopyEdit({
		baseline,
		revision: edit,
		verifiedPictures,
	});
	expect(plan.searchSegments).toEqual([]);
	const selections = completeSemanticCopyEdit({ baseline, plan, results: [] });
	const next = assembleSemanticCopyEdit({
		baseline,
		edit,
		selections,
		captions: [{ segmentId: "food", ranges: [edit.segments[1].range] }],
	});
	expect(next.copy.text).toBe(baseline.copy.text.replace("、剪蟹", ""));
	expect(next.segments[1].pictures).toEqual(
		baseline.segments[1].pictures.slice(0, 2),
	);
	expect(
		next.segments[1].selection.pictures.map(({ source }) => source),
	).toEqual(
		baseline.segments[1].selection.pictures
			.slice(0, 2)
			.map(({ source }) => source),
	);
	expect(next.segments[2].pictures).toEqual(baseline.segments[2].pictures);
	expect(next.segments[2].subtitles[0].timeline).toEqual(
		baseline.segments[2].subtitles[0].timeline,
	);
	expect(next.segments[2].subtitles[0].range.start).toBe(
		baseline.segments[2].subtitles[0].range.start - "、剪蟹".length,
	);
	const changedPublication = planSemanticCopyEdit({
		baseline,
		revision: edit,
		verifiedPictures: new Set([...verifiedPictures].slice(1)),
	});
	expect(
		changedPublication.searchSegments.map(({ id, targets }) => [
			id,
			targets.map(({ description }) => description),
		]),
	).toEqual([["food", ["剪鸡"]]]);
});

test("只重核实际受到指代变化的段，未变化的依赖段及无关段保留条件修订", () => {
	const baseline = fixture();
	const range = baseline.segments[0].range;
	const copy = applySemanticCopyReplacement({
		baseline,
		range,
		replacement: "剪刀的弹簧让开合更省力。",
		copyRevision: 2,
	});
	const scope = scopeSemanticCopyEdit({ baseline, copy, range });
	expect(scope.reviewSegmentIds).toEqual(["spring", "food"]);
	const sameMeaning = finalizeSemanticCopyRevision({
		baseline,
		range,
		copy,
		segments: scope.shifted,
		criteriaRevision: 2,
	});
	expect(sameMeaning.affectedSegmentIds).toEqual(["spring"]);
	expect(sameMeaning.segments[1].criteriaRevision).toBe(1);
	const changedCopy = applySemanticCopyReplacement({
		baseline,
		range,
		replacement: "软手柄让握持更稳当。",
		copyRevision: 2,
	});
	const changed = scopeSemanticCopyEdit({ baseline, copy: changedCopy, range });
	const shifted = changed.shifted.map((segment) =>
		segment.id !== "food"
			? segment
			: {
					...segment,
					meaning: "承接握持稳定再展示用途",
					targets: [
						{ ...segment.targets[0], description: "握稳手柄再剪鸡" },
						...segment.targets.slice(1),
					],
				},
	);
	const different = finalizeSemanticCopyRevision({
		baseline,
		range,
		copy: changedCopy,
		segments: shifted,
		criteriaRevision: 2,
	});
	expect(different.affectedSegmentIds).toEqual(["spring", "food"]);
	expect(different.changedTextSegmentIds).toEqual(["spring"]);
	expect(
		different.segments.map(({ criteriaRevision }) => criteriaRevision),
	).toEqual([2, 2, 1]);
	expect(() =>
		finalizeSemanticCopyRevision({
			baseline,
			range,
			copy: changedCopy,
			criteriaRevision: 2,
			segments: shifted.map((segment) =>
				segment.id === "end"
					? { ...segment, meaning: "擅自修改结尾" }
					: segment,
			),
		}),
	).toThrow("范围之外");
});

test("跨段、有配音和改稿越界要求可重新定位，整段删除不会顺移其他段", () => {
	const baseline = fixture();
	const range = baseline.segments[0].range;
	const copy = applySemanticCopyReplacement({
		baseline,
		range,
		replacement: "",
		copyRevision: 2,
	});
	const shifted = scopeSemanticCopyEdit({ baseline, copy, range }).shifted.map(
		(segment) => ({ ...segment, contextSegmentIds: [] }),
	);
	const edit = finalizeSemanticCopyRevision({
		baseline,
		range,
		copy,
		segments: shifted,
		criteriaRevision: 2,
	});
	const verifiedPictures = new Set(
		baseline.segments[1].pictures.map(({ pictureId }) =>
			semanticCopyPictureKey({ segmentId: "food", pictureId }),
		),
	);
	const plan = planSemanticCopyEdit({
		baseline,
		revision: edit,
		verifiedPictures,
	});
	const selections = completeSemanticCopyEdit({ baseline, plan, results: [] });
	const next = assembleSemanticCopyEdit({
		baseline,
		edit,
		selections,
		captions: [],
	});
	expect(
		next.segments.map(({ id, timeline }) => [id, timeline.startSec]),
	).toEqual([
		["food", 5],
		["end", 10],
	]);
	expect(() =>
		scopeSemanticCopyEdit({
			baseline,
			range: { start: 0, end: range.end + 1 },
			copy,
		}),
	).toThrow("跨越");
	baseline.segments[0].timeline.basis = "audio-aligned";
	expect(() => scopeSemanticCopyEdit({ baseline, range, copy })).toThrow(
		"配音",
	);
});

test("改成片字幕保留已跳过段的采用原文与在轨段的绝对文字范围", () => {
	const original = fixture();
	const sourceSegments = original.segments;
	const baseline = { ...original, sourceSegments, segments: sourceSegments.slice(1) };
	const range = { start: original.copy.text.indexOf("剪鸡"), end: original.copy.text.indexOf("剪鸡") + 2 };
	const copy = applySemanticCopyReplacement({ baseline, range, replacement: "切鸡", copyRevision: 2 });
	const revised = finalizeSemanticCopyRevision({
		baseline: original, copy, range, criteriaRevision: 2, segments: scopeSemanticCopyEdit({ baseline: original, copy, range }).shifted,
	});
	const edit = { ...revised, sourceSegments: revised.segments, segments: revised.segments.slice(1) };
	const verifiedPictures = new Set(baseline.segments.flatMap((s) => s.selection.pictures.map((p) =>
		semanticCopyPictureKey({ segmentId: s.id, pictureId: p.id }))));
	const selections = planSemanticCopyEdit({ baseline, revision: edit, verifiedPictures }).preservedSelections;
	const next = assembleSemanticCopyEdit({ baseline, edit, selections,
		captions: [{ segmentId: "food", ranges: [edit.segments[0].range] }] });
	expect(next.sourceSegments?.[0].text).toBe(sourceSegments[0].text);
	expect(next.segments.map((r) => r.id)).toEqual(["food", "end"]);
	expect(next.copy.text.slice(next.segments[0].range.start, next.segments[0].range.end)).toContain("切鸡");
	validateSemanticArrangement(next);
});
