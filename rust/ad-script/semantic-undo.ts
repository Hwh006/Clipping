import type { ArrangedSegment, SemanticArrangement, SemanticSegment } from "./semantic-cut";
import { validateSemanticArrangement } from "./semantic-cut";
import { canonical } from "./tool-registry";

export class SemanticUndoConflict extends Error {
	constructor(path: string) {
		super(`后续编辑与本次调整重叠（${path}），请指定要保留的内容。当前时间线已保留。`);
	}
}

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** Take back only the original operation's delta. Proof, placements, targets and subtitles are indivisible records. */
function reverseDelta(before: unknown, after: unknown, current: unknown, path: string): unknown {
	if (equal(before, after)) return current;
	if (equal(after, current)) return before;
	if (Array.isArray(before) && Array.isArray(after) && Array.isArray(current)) {
		const keys: Record<string, string> = { sourceSegments: "id", segments: "id", targets: "id", coverage: "targetId", pictures: "pictureId" };
		const field = path.split(".").at(-1)!;
		const key = path.endsWith("selection.pictures") ? "id" : keys[field];
		if (!key) throw new SemanticUndoConflict(path);
		const map = (rows: unknown[]) => {
			const m = new Map<string, Row>();
			for (const row of rows) {
				if (!record(row) || typeof row[key] !== "string" || m.has(row[key])) throw new SemanticUndoConflict(path);
				m.set(row[key], row);
			}
			return m;
		};
		const prior = map(before), applied = map(after), live = map(current);
		for (const id of new Set([...prior.keys(), ...applied.keys()])) {
			const old = prior.get(id), next = applied.get(id), actual = live.get(id);
			if (equal(old, next)) continue;
			if (field !== "segments" && field !== "sourceSegments" && !equal(actual, next)) throw new SemanticUndoConflict(path + "." + id);
			const restored = reverseDelta(old, next, actual, path + "." + id);
			if (restored === undefined) live.delete(id);
			else live.set(id, restored as Row);
		}
		return [...live.values()];
	}
	if (record(before) && record(after) && record(current)) {
		const result = { ...current };
		for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
			const restored = reverseDelta(before[key], after[key], current[key], path + "." + key);
			if (restored === undefined) delete result[key];
			else result[key] = restored;
		}
		return result;
	}
	throw new SemanticUndoConflict(path);
}

function relative(segment: ArrangedSegment) {
	const row = structuredClone(segment);
	const offset = row.range.start;
	row.range = { start: 0, end: row.text.length };
	row.subtitles = row.subtitles.map((card) => ({
		...card, range: { start: card.range.start - offset, end: card.range.end - offset },
	}));
	row.criteriaRevision = row.selection.criteriaRevision = row.selection.copyRevision = 0;
	delete row.selection.pictureOffsets;
	return row;
}

export function undoSemanticArrangement({ before, after, current, copyRevision }: {
	before: SemanticArrangement;
	after: SemanticArrangement;
	current: SemanticArrangement;
	copyRevision: number;
}): SemanticArrangement {
	for (const version of [before, after]) {
		if (version.projectId !== current.projectId || version.taskId !== current.taskId || version.copy.skuId !== current.copy.skuId)
			throw new SemanticUndoConflict("项目、制作任务或商品规格");
	}
	const shape = (arr: SemanticArrangement) => ({
		...arr, sourceSegments: arr.sourceSegments?.map((s) => arr.segments.some(({id}) => id === s.id) ? {id: s.id} :
			{...s, range: {start: 0, end: s.text.length}}), revision: 0, copy: { ...arr.copy, text: "", revision: 0 }, segments: arr.segments.map(relative),
	});
	const restored = reverseDelta(shape(before), shape(after), shape(current), "时间线") as SemanticArrangement;
	const priorRows = new Map(current.segments.map((row) => [row.id, row]));
	const segments = restored.segments.sort((a, b) => a.timeline.startSec - b.timeline.startSec);
	const byId = new Map(segments.map((row) => [row.id, row]));
	const allRows = (restored.sourceSegments ?? segments).map((source) => byId.get(source.id) ?? source);
	let offset = 0;
	for (const source of allRows) {
		source.range = { start: offset, end: offset + source.text.length };
		offset = source.range.end;
	}
	for (const row of segments) {
		for (const subtitle of row.subtitles) {
			subtitle.range.start += row.range.start;
			subtitle.range.end += row.range.start;
		}
		row.pictures.sort((a, b) => a.timeline.startSec - b.timeline.startSec);
		const evidence = new Map(row.selection.pictures.map((p) => [p.id, p]));
		row.selection.pictures = row.pictures.map(({ pictureId }) => {
			const match = evidence.get(pictureId);
			if (!match) throw new SemanticUndoConflict(row.id + " 原片");
			return match;
		});
		const previous = priorRows.get(row.id);
		if (previous?.selection.pictureOffsets && equal(previous.pictures, row.pictures))
			row.selection.pictureOffsets = previous.selection.pictureOffsets;
		const changed = !previous || !equal(relative(previous).targets, row.targets) || previous.text !== row.text;
		row.criteriaRevision = row.selection.criteriaRevision = (previous?.criteriaRevision ?? 0) + Number(changed);
	}
	if (restored.sourceSegments) restored.sourceSegments = allRows.map((row): SemanticSegment => ({
		id: row.id, criteriaRevision: row.criteriaRevision, text: row.text, range: row.range, meaning: row.meaning, targets: row.targets,
		contextSegmentIds: row.contextSegmentIds, estimatedSeconds: row.estimatedSeconds,
	}));
	restored.copy.text = allRows.map((row) => row.text).join("");
	restored.copy.revision = equal({ ...restored.copy, revision: 0 }, { ...current.copy, revision: 0 }) ? current.copy.revision : copyRevision;
	for (const row of segments) row.selection.copyRevision = restored.copy.revision;
	restored.revision = current.revision + 1;
	validateSemanticArrangement(restored);
	return restored;
}
