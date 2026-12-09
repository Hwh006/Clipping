import {
	validateSegmentSelection, validateSemanticArrangement, validateDistinctSemanticSources,
	type ArrangedSegment, type SegmentSelection, type SemanticArrangement, type SemanticSegment,
} from "./semantic-cut";
import { frameFitsPlacement, frameMatchesSourceWindow, framePlaybackRole, playbackTick, samePlaybackInterval } from "./semantic-window.mjs";

/** The saved media receipt proves a positive footage requirement; other predicates require their own evidence. */
export function canVerifyFootageCondition(message: string) {
	const clauses = [...message.matchAll(/(?:如果|假如|要是|若是?|只要|只有|仅当|\bif\b)\s*([^,，。;；\n]*?)(?=[,，。;；\n]|就|则|才|\bthen\b|$)/giu)];
	if (clauses.length !== 1) return false;
	if (/[，,]\s*(?:而且|并且|同时|还要|且|and\b)|(?:满足|符合|确认).{0,8}(?:条件|之后)|的话[，,]/iu.test(message.slice(clauses[0].index + clauses[0][0].length))) return false;
	const condition = clauses[0][1];
	if (/比较|对比|[版稿]本|[Vv]\s*\d|改[过动]|变[更化]|没(?:有|能|找到|查到|搜到)|未(?:能|找到|查到|搜到)|找不到|不足|缺少|不合|除[了非]|仅|并且|同时|而且|还要|且|\b(?:and|only|not|without|version)\b/iu.test(condition)) return false;
	return /(?:找[到出]|查到|检索到|搜到|查证到|有(?:合适|足够|可用|符合)|available|find).*(?:素材|画面|镜头|片段|原片|视频|footage|clip)/iu.test(condition);
}

/** Replace the picture requirement of the complete text segment; keep its identity and subtitle ranges. */
export function replacementRequirement(row: ArrangedSegment, visual: string, criteriaRevision: number): SemanticSegment {
	if (!visual.trim() || criteriaRevision <= row.criteriaRevision) throw new Error("新画面要求或条件修订缺失。");
	return {
		id: row.id, text: row.text, range: row.range, meaning: row.meaning,
		contextSegmentIds: row.contextSegmentIds, estimatedSeconds: row.estimatedSeconds, criteriaRevision,
		targets: [{ id: row.targets[0].id, level: "must", description: visual.trim(), tags: [] }],
	};
}

export function replaceProjectSegment(baseline: SemanticArrangement, requirement: SemanticSegment, selection: SegmentSelection,
	historical?: ArrangedSegment): SemanticArrangement {
	const row = baseline.segments.find(item => item.id === requirement.id);
	if (!row || !row.pictures.length || row.text !== requirement.text)
		throw new Error("当前版本没有匹配的已入轨画面组。");
	validateSegmentSelection(selection, baseline, requirement);
	if (!selection.pictures.length || (!historical && selection.coverage.some(item => item.status !== "covered")))
		throw new Error("选片回执尚未证实整段所需画面。");
	let cursor = row.timeline.startSec;
	const pictures = selection.pictures.map((picture, index) => {
		if (!historical && row.selection.pictures.some(old => samePlaybackInterval(old.source, picture.source)))
			throw new Error("候选仍包含原画面，尚未取得整段替换所需素材。");
		if (selection.pictures.slice(0, index).some(prior => samePlaybackInterval(prior.source, picture.source)))
			throw new Error("候选重复使用同一原片区间。");
		const relativeStart = historical
			? historical.pictures[index].timeline.startSec - historical.timeline.startSec
			: selection.pictureOffsets?.[index]?.startSec;
		const startSec = relativeStart === undefined ? cursor : row.timeline.startSec + relativeStart;
		const sourceEnd = startSec + (picture.source.sourceOut - picture.source.sourceIn);
		const endSec = Math.abs(sourceEnd - row.timeline.endSec) < 0.000001 ? row.timeline.endSec : sourceEnd;
		if (picture.evidence.some(frame => !frameFitsPlacement(frame, picture.source, startSec, endSec)))
			throw new Error(`原片 ${picture.source.sourceName} 的证据帧在成片时码取整后超出可播放区间，请调整源时码或改用区间内实帧。`);
		if (playbackTick(startSec) < playbackTick(cursor) || playbackTick(endSec) > playbackTick(row.timeline.endSec) ||
			(!historical && playbackTick(startSec) !== playbackTick(cursor)))
			throw new Error("采用区间与原段落时间窗不符，请重新核对选片。");
		cursor = endSec;
		return { pictureId: picture.id, timeline: { startSec, endSec } };
	});
	if (!historical && playbackTick(cursor) !== playbackTick(row.timeline.endSec))
		throw new Error("已核验素材无法完整覆盖原段落时长。");
	const updated = { ...row, ...requirement, selection, pictures };
	const arrangement = { ...baseline, revision: baseline.revision + 1,
		segments: baseline.segments.map(item => item.id === row.id ? updated : item),
		sourceSegments: baseline.sourceSegments?.map(item => item.id === row.id ? requirement : item),
	};
	validateSemanticArrangement(arrangement);
	validateDistinctSemanticSources(arrangement.segments.map(item => item.selection));
	return arrangement;
}

export function historicalProjectSegment(baseline: SemanticArrangement, targetId: string, source: SemanticArrangement, sourceId: string) {
	const row = baseline.segments.find(item => item.id === targetId);
	const reference = source.segments.find(item => item.id === sourceId);
	if (!row || !reference || baseline.projectId !== source.projectId || baseline.taskId !== source.taskId ||
		baseline.copy.skuId !== source.copy.skuId || row.id !== reference.id || row.text !== reference.text ||
		playbackTick(row.timeline.endSec - row.timeline.startSec) !== playbackTick(reference.timeline.endSec - reference.timeline.startSec))
		throw new Error("历史段落的文稿、归属或时长不能与当前段对应。");
	const requirement: SemanticSegment = {
		id: row.id, text: row.text, range: row.range, meaning: row.meaning,
		contextSegmentIds: row.contextSegmentIds, estimatedSeconds: row.estimatedSeconds,
		targets: reference.targets, criteriaRevision: row.criteriaRevision + 1,
	};
	const selection = { ...reference.selection, copyRevision: baseline.copy.revision, criteriaRevision: requirement.criteriaRevision };
	return replaceProjectSegment(baseline, requirement, selection, reference);
}

/** Place explicitly requested existing footage in another caption window at its original speed. */
export function reuseProjectSegment(baseline: SemanticArrangement, targetId: string, source: SemanticArrangement, sourceId: string) {
	const target = baseline.segments.find(item => item.id === targetId);
	const original = source.segments.find(item => item.id === sourceId);
	if (!target || !original || targetId === sourceId || baseline.projectId !== source.projectId || baseline.taskId !== source.taskId ||
		baseline.copy.skuId !== source.copy.skuId || !original.selection.publishRevision)
		throw new Error("来源段与目标段必须属于同一项目、任务和商品规格。");
	const requirement = replacementRequirement(target, "沿用已核对的「" + original.text.trim() + "」画面", target.criteriaRevision + 1);
	const targetIds = requirement.targets.map(({ id }) => id);
	const duration = playbackTick(target.timeline.endSec) - playbackTick(target.timeline.startSec);
	let used = 0;
	const pictures: SegmentSelection["pictures"] = [];
	for (const placement of original.pictures) {
		if (used === duration) break;
		const picture = original.selection.pictures.find(({ id }) => id === placement.pictureId);
		if (!picture || playbackTick(placement.timeline.startSec) - playbackTick(original.timeline.startSec) !== used) break;
		const available = playbackTick(placement.timeline.endSec) - playbackTick(placement.timeline.startSec);
		const length = Math.min(available, duration - used);
		const range = length === available ? picture.source : { ...picture.source,
			sourceOut: Math.min(picture.source.sourceOut, picture.source.sourceIn + length / 120_000) };
		const evidence = length === available ? picture.evidence : picture.evidence.flatMap<(typeof picture.evidence)[number]>(frame => {
			if (picture.sourceDurationSec === undefined) return frameMatchesSourceWindow(frame, range) ? [frame] : [];
			const playbackRole = framePlaybackRole(frame, range, picture.sourceDurationSec);
			return playbackRole === "playback" || playbackRole === "reference" ? [{ ...frame, playbackRole }] : [];
		});
		pictures.push({ ...picture, source:range, evidence, targetIds });
		used += length;
	}
	if (used !== duration) throw new Error("来源段的连续画面不足以覆盖目标段，无法在保持原速和字幕时窗的情况下直接移用。");
	return replaceProjectSegment(baseline, requirement, {
		projectId: baseline.projectId, taskId: baseline.taskId, copyRevision: baseline.copy.revision,
		segmentId: target.id, criteriaRevision: requirement.criteriaRevision, publishRevision: original.selection.publishRevision,
		mode: "adjust", pictures,
		coverage: targetIds.map(targetId => ({ targetId, status:"covered", pictureIds:pictures.map(({ id }) => id) })),
	});
}
