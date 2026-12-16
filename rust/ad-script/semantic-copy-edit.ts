import { visualNeedRanges } from "./semantic-copy";
import {
	countSubtitleCharacters,
	validCopyRange,
	validateSegmentSelection,
	validateSemanticArrangement,
	validateSemanticSegments,
	type ArrangedSegment,
	type CopyRange,
	type PictureTarget,
	type SegmentSelection,
	type SemanticArrangement,
	type SemanticCopy,
	type SemanticSegment,
	type TargetCoverage,
	type TimelineWindow,
} from "./semantic-cut";
import {
	SemanticTimelineError,
	validateSemanticReady,
	type SemanticCaptionPlan,
} from "./semantic-timeline";

export type CopyReviewBaseline = Pick<SemanticArrangement, "copy" | "sourceSegments"> & {
	segments: (SemanticSegment & { timeline?: Pick<ArrangedSegment["timeline"], "basis"> })[];
};

export interface SemanticCopyRevision {
	sourceSegments?: SemanticSegment[];
	copy: SemanticCopy;
	segments: SemanticSegment[];
	affectedSegmentIds: string[];
	changedTextSegmentIds: string[];
}

function requireEditedRange({
	baseline,
	range,
}: {
	baseline: CopyReviewBaseline;
	range: CopyRange;
}) {
	if (!validCopyRange(baseline.copy.text, range))
		throw new Error("请选择当前采用稿中的准确修改范围。");
	const segment = baseline.segments.find(
		(item) => item.range.start <= range.start && item.range.end >= range.end,
	);
	if (!segment)
		throw new Error("修改跨越已有文案段，请分别指定各段的改动范围。");
	if (segment.timeline?.basis === "audio-aligned")
		throw new Error(
			"这段已与配音对齐。请先提供改后可靠的配音时码，再更新文案和字幕。",
		);
	return segment;
}

function assertRetained(copy: SemanticCopy) {
	let end = 0;
	for (const text of copy.retain) {
		const start = copy.text.indexOf(text, end);
		if (start < 0)
			throw new Error("修改会删除原先锁定的保留句，请先确认并解除该保留要求。");
		end = start + text.length;
	}
}

export function applySemanticCopyReplacement({
	baseline,
	range,
	replacement,
	copyRevision,
}: {
	baseline: CopyReviewBaseline;
	range: CopyRange;
	replacement: string;
	copyRevision: number;
}): SemanticCopy {
	requireEditedRange({ baseline, range });
	const { copy } = baseline;
	const text =
		copy.text.slice(0, range.start) + replacement + copy.text.slice(range.end);
	const delta = replacement.length - (range.end - range.start);
	const positions = visualNeedRanges(copy);
	const visualNeeds = (copy.visualNeeds ?? []).flatMap((need, index) => {
		const position = positions[index];
		if (position.end <= range.start) return [{ ...need, range: position }];
		if (position.start >= range.end)
			return [
				{
					...need,
					range: { start: position.start + delta, end: position.end + delta },
				},
			];
		// Exact replacement may retain the cited text within a larger edited region.
		const only = replacement.indexOf(need.line);
		return position.start >= range.start &&
			position.end <= range.end &&
			only >= 0 &&
			replacement.indexOf(need.line, only + 1) < 0
			? [
					{
						...need,
						range: {
							start: range.start + only,
							end: range.start + only + need.line.length,
						},
					},
				]
			: [];
	});
	const revised = { ...copy, revision: copyRevision, text, visualNeeds };
	assertRetained(revised);
	return revised;
}

export function scopeSemanticCopyEdit({
	baseline,
	copy,
	range,
}: {
	baseline: CopyReviewBaseline;
	copy: SemanticCopy;
	range: CopyRange;
}) {
	const edited = requireEditedRange({ baseline, range });
	const prior = baseline.copy;
	if (
		copy.skuId !== prior.skuId ||
		!Number.isSafeInteger(copy.revision) ||
		copy.revision <= prior.revision ||
		copy.text.length > 20_000
	)
		throw new Error("改稿前后的商品规格或采用稿修订不匹配。");
	const delta = copy.text.length - prior.text.length;
	const suffixStart = range.end + delta;
	if (
		suffixStart < range.start ||
		copy.text.slice(0, range.start) !== prior.text.slice(0, range.start) ||
		copy.text.slice(suffixStart) !== prior.text.slice(range.end)
	)
		throw new Error("改稿超出了本次授权的原文范围。");
	if (copy.text === prior.text) throw new Error("修改后的文案与原文相同。");
	assertRetained(copy);
	const review = new Set([edited.id]);
	for (const segment of baseline.segments) {
		if (segment.contextSegmentIds?.some((id) => review.has(id)))
			review.add(segment.id);
	}
	const shifted = baseline.segments.flatMap((segment) => {
		const nextRange =
			segment.id === edited.id
				? { start: segment.range.start, end: segment.range.end + delta }
				: segment.range.start >= edited.range.end
					? {
							start: segment.range.start + delta,
							end: segment.range.end + delta,
						}
					: segment.range;
		const text = copy.text.slice(nextRange.start, nextRange.end);
		if (segment.id === edited.id && !text.trim()) {
			if (text.length)
				throw new Error(
					"删除整段时，请同时选中该段空白和换行，避免留下孤立的字幕。",
				);
			return [];
		}
		return [
			{
				id: segment.id,
				range: nextRange,
				text,
				meaning: segment.meaning,
				criteriaRevision: segment.criteriaRevision,
				targets: segment.targets,
				contextSegmentIds: segment.contextSegmentIds,
			},
		];
	});
	if (!shifted.length) throw new Error("改稿后至少需要保留一段文案。");
	return { editedId: edited.id, shifted, reviewSegmentIds: [...review] };
}

function targetKey({
	target,
	copy,
}: {
	target: PictureTarget;
	copy: SemanticCopy;
}) {
	return JSON.stringify([
		target.description,
		target.level,
		target.tags,
		target.visualNeedIndices?.map((i) => {
			const need = copy.visualNeeds?.[i];
			return need && [need.line, need.requirement];
		}) ?? [],
	]);
}

/** A retained requirement keeps its old identity even if N3 returns a different ordinal. */
function keepTargetIds({
	before,
	after,
	prior,
	next,
}: {
	before: SemanticSegment;
	after: SemanticSegment;
	prior: SemanticCopy;
	next: SemanticCopy;
}) {
	const keys = new Map<string, PictureTarget[]>();
	for (const target of before.targets) {
		const key = targetKey({ target, copy: prior });
		keys.set(key, [...(keys.get(key) ?? []), target]);
	}
	return after.targets.map((target, index) => {
		const match = keys.get(targetKey({ target, copy: next }))?.shift();
		return {
			...target,
			id: match?.id ?? `${before.id}:r${next.revision}:${index + 1}`,
		};
	});
}

export function finalizeSemanticCopyRevision({
	baseline,
	copy,
	range,
	segments,
	criteriaRevision,
}: {
	baseline: CopyReviewBaseline;
	copy: SemanticCopy;
	range: CopyRange;
	segments: SemanticSegment[];
	criteriaRevision: number;
}): SemanticCopyRevision {
	if (
		!Number.isSafeInteger(criteriaRevision) ||
		criteriaRevision <=
			Math.max(...baseline.segments.map((segment) => segment.criteriaRevision))
	)
		throw new Error("查片条件修订已过期。");
	const scope = scopeSemanticCopyEdit({ baseline, copy, range });
	const old = new Map(
		baseline.segments.map((segment) => [segment.id, segment]),
	);
	const newSegments = new Map(segments.map((segment) => [segment.id, segment]));
	validateSemanticSegments(copy, segments);
	if (
		segments.length !== scope.shifted.length ||
		scope.shifted.some(
			(item, index) =>
				item.id !== segments[index].id ||
				item.range.start !== segments[index].range.start ||
				item.range.end !== segments[index].range.end,
		)
	)
		throw new Error(
			"模型改变了现有时间窗对应的文案段边界，请核对本次修改范围。",
		);
	const affected = new Set<string>();
	const changedText: string[] = [];
	const rebuilt = scope.shifted.map((row) => {
		const before = old.get(row.id)!;
		const after = newSegments.get(row.id)!;
		const targets = keepTargetIds({
			before,
			after,
			prior: baseline.copy,
			next: copy,
		});
		const changed =
			before.text !== after.text ||
			before.meaning !== after.meaning ||
			JSON.stringify(before.contextSegmentIds ?? []) !==
				JSON.stringify(after.contextSegmentIds ?? []) ||
			JSON.stringify(before.targets.map(({ id }) => id)) !==
				JSON.stringify(targets.map(({ id }) => id));
		if (!scope.reviewSegmentIds.includes(row.id) && changed)
			throw new Error(`模型调整了本次改稿范围之外的文案段 ${row.id}。`);
		if (changed) affected.add(row.id);
		if (before.text !== after.text) changedText.push(row.id);
		return {
			...after,
			targets,
			criteriaRevision: changed ? criteriaRevision : before.criteriaRevision,
			...(before.estimatedSeconds === undefined
				? {}
				: { estimatedSeconds: before.estimatedSeconds }),
		};
	});
	if (!newSegments.has(scope.editedId)) affected.add(scope.editedId);
	validateSemanticSegments(copy, rebuilt);
	return {
		copy,
		segments: rebuilt,
		affectedSegmentIds: [...affected],
		changedTextSegmentIds: changedText,
	};
}

export interface SemanticCopyEditPlan extends SemanticCopyRevision {
	preservedSelections: SegmentSelection[];
	searchSegments: SemanticSegment[];
}

export function semanticCopyPictureKey({
	segmentId,
	pictureId,
}: {
	segmentId: string;
	pictureId: string;
}) {
	return JSON.stringify([segmentId, pictureId]);
}

/** Reuse only previously covered targets whose complete source ranges pass the current probe. */
export function planSemanticCopyEdit({
	baseline,
	revision,
	verifiedPictures,
}: {
	baseline: SemanticArrangement;
	revision: SemanticCopyRevision;
	verifiedPictures: ReadonlySet<string>;
}): SemanticCopyEditPlan {
	const affected = new Set(revision.affectedSegmentIds);
	const before = new Map(
		baseline.segments.map((segment) => [segment.id, segment]),
	);
	const searchSegments: SemanticSegment[] = [];
	const preservedSelections = revision.segments.map((segment) => {
		const previous = before.get(segment.id)!;
		const preserved: SegmentSelection = {
			...previous.selection,
			copyRevision: revision.copy.revision,
			criteriaRevision: segment.criteriaRevision,
		};
		if (!affected.has(segment.id)) return preserved;
		const covered = new Map(
			previous.selection.coverage.flatMap((item) =>
				item.status === "covered" &&
				item.pictureIds.every((pictureId) =>
					verifiedPictures.has(
						semanticCopyPictureKey({ segmentId: segment.id, pictureId }),
					),
				)
					? [[item.targetId, item] as const]
					: [],
			),
		);
		preserved.coverage = segment.targets.map(
			({ id }) =>
				covered.get(id) ?? { targetId: id, status: "pending" as const },
		);
		const retained = new Set(
			preserved.coverage
				.filter((item) => item.status === "covered")
				.map(({ targetId }) => targetId),
		);
		preserved.pictures = previous.selection.pictures.flatMap((picture) => {
			const targetIds = picture.targetIds.filter((id) => retained.has(id));
			return targetIds.length ? [{ ...picture, targetIds }] : [];
		});
		delete preserved.pictureOffsets;
		const unsolved = segment.targets.filter(({ id }) => !retained.has(id));
		if (unsolved.length) searchSegments.push({ ...segment, targets: unsolved });
		validateSegmentSelection(
			preserved,
			{ ...baseline, copy: revision.copy },
			segment,
		);
		return preserved;
	});
	return { ...revision, preservedSelections, searchSegments };
}

export function completeSemanticCopyEdit({
	baseline,
	plan,
	results,
}: {
	baseline: SemanticArrangement;
	plan: SemanticCopyEditPlan;
	results: SegmentSelection[];
}): SegmentSelection[] {
	const search = new Map(plan.searchSegments.map((row) => [row.id, row]));
	const byId = new Map(results.map((row) => [row.segmentId, row]));
	if (results.length !== search.size || byId.size !== search.size)
		throw new Error("缺少本次局部改稿的查片结果。");
	const context = { ...baseline, copy: plan.copy };
	return plan.preservedSelections.map((preserved) => {
		const scope = search.get(preserved.segmentId);
		if (!scope) return preserved;
		const update = byId.get(preserved.segmentId);
		if (!update) throw new Error(`文案段 ${scope.id} 缺少实时查片回执。`);
		validateSegmentSelection(update, context, scope);
		const rename = (pictureId: string) =>
			`copy-${plan.copy.revision}:${pictureId}`;
		const replacements = new Map(
			update.coverage.map((item): [string, TargetCoverage] => [
				item.targetId,
				"pictureIds" in item
					? { ...item, pictureIds: item.pictureIds.map(rename) }
					: item,
			]),
		);
		return {
			...preserved,
			...(update.protocol === "v3.6.2" && { protocol: update.protocol, mode: update.mode,
				skuId: update.skuId, outputWindowSec: undefined }),
			publishRevision: update.publishRevision ?? preserved.publishRevision,
			coverage: preserved.coverage.map(
				(item) => replacements.get(item.targetId) ?? item,
			),
			pictures: [
				...preserved.pictures.map(picture => update.protocol === "v3.6.2" && picture.sourceDurationSec === undefined
					? { ...picture, retainedLegacyProof: true as const } : picture),
				...update.pictures.map((picture) => ({
					...picture,
					id: rename(picture.id),
				})),
			],
		};
	});
}

function placePictures({
	previous,
	selection,
}: {
	previous: ArrangedSegment;
	selection: SegmentSelection;
}) {
	const byId = new Map(
		selection.pictures.map((picture) => [picture.id, picture]),
	);
	const placed = previous.pictures.filter(({ pictureId }) =>
		byId.has(pictureId),
	);
	const existing = new Set(placed.map(({ pictureId }) => pictureId));
	for (const picture of selection.pictures) {
		if (existing.has(picture.id)) continue;
		const duration = picture.source.sourceOut - picture.source.sourceIn;
		let from = previous.timeline.startSec;
		const window = placed.findIndex(({ timeline }) => {
			if (from + duration <= timeline.startSec + 1e-8) return true;
			from = timeline.endSec;
			return false;
		});
		const to =
			window < 0 ? previous.timeline.endSec : placed[window].timeline.startSec;
		if (from + duration > to + 1e-8)
			throw new SemanticTimelineError(
				"WINDOW_CONFLICT",
				`文案段 ${previous.id} 的原窗没有可放入 ${duration.toFixed(3)} 秒候选的空位。继续放入会影响已排画面或后续内容。`,
				picture.targetIds,
			);
		placed.splice(window < 0 ? placed.length : window, 0, {
			pictureId: picture.id,
			timeline: { startSec: from, endSec: Math.min(from + duration, to) },
		});
	}
	return {
		placed,
		ordered: placed.map(({ pictureId }) => byId.get(pictureId)!),
	};
}

function editSubtitles({
	previous,
	segment,
	caption,
	copy,
}: {
	previous: ArrangedSegment;
	segment: SemanticSegment;
	caption?: SemanticCaptionPlan;
	copy: SemanticCopy;
}) {
	if (previous.text === segment.text) {
		const delta = segment.range.start - previous.range.start;
		return previous.subtitles.map((card) => ({
			...card, range: { start: card.range.start + delta, end: card.range.end + delta },
		}));
	}
	if (!caption || caption.segmentId !== segment.id || !caption.ranges.length)
		throw new Error(`缺少改后文案段 ${segment.id} 的字幕分卡。`);
	let seconds = previous.timeline.startSec;
	return caption.ranges.map((range) => {
		const endSec =
			seconds +
			countSubtitleCharacters(copy.text.slice(range.start, range.end)) / 6;
		if (endSec > previous.timeline.endSec + 1e-8)
			throw new SemanticTimelineError(
				"WINDOW_CONFLICT",
				`改后文案段 ${segment.id} 的字幕超出原时间窗，请确认改稿长度或调整影响范围。`,
			);
		const timeline: TimelineWindow = {
			startSec: seconds,
			endSec: Math.min(endSec, previous.timeline.endSec),
		};
		seconds = timeline.endSec;
		return { range, timeline };
	});
}

export function assembleSemanticCopyEdit({
	baseline,
	edit,
	selections,
	captions,
}: {
	baseline: SemanticArrangement;
	edit: SemanticCopyRevision;
	selections: SegmentSelection[];
	captions: SemanticCaptionPlan[];
}): SemanticArrangement {
	const context = {
		...baseline,
		...edit,
		sourceSegments: edit.sourceSegments,
		selections,
		revision: baseline.revision + 1,
	};
	validateSemanticReady(context);
	const before = new Map(
		baseline.segments.map((segment) => [segment.id, segment]),
	);
	const byCaption = new Map(
		captions.map((caption) => [caption.segmentId, caption]),
	);
	const segments = edit.segments.map((segment, index): ArrangedSegment => {
		const previous = before.get(segment.id)!;
		const selection = selections[index];
		const { placed, ordered } = placePictures({ previous, selection });
		return {
			...segment,
			timeline: previous.timeline,
			subtitles: editSubtitles({
				previous,
				segment,
				caption: byCaption.get(segment.id),
				copy: edit.copy,
			}),
			pictures: placed,
			selection: {
				...selection,
				pictures: ordered,
				pictureOffsets: placed.map(({ pictureId, timeline }) => ({
					pictureId,
					startSec: timeline.startSec - previous.timeline.startSec,
				})),
			},
		};
	});
	const arrangement = {
		...baseline,
		copy: edit.copy,
		segments,
		...(edit.sourceSegments && { sourceSegments: edit.sourceSegments }),
		revision: baseline.revision + 1,
	};
	validateSemanticArrangement(arrangement);
	return arrangement;
}
