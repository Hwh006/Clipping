import type { SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { executionRows, projectVersionRef, sameProjectSource, selectionMatches, type ExecutionField } from "../../../../../../rust/ad-script/project-facts";
import { readSemanticRun, readSemanticVersion, readSemanticVersionRun, type SavedSemanticVersion, type SemanticRun } from "./semantic-ledger";
import { readSemanticEdits } from "./semantic-edit-history";

type Element = SavedSemanticVersion["segmentElements"][number]["pictures"][number];
type Sources = {
	run: (version: SavedSemanticVersion) => Promise<SemanticRun | undefined>;
	version: typeof readSemanticVersion;
	edits: typeof readSemanticEdits;
};

function adjustmentSelection(trace: unknown): SegmentSelection | undefined {
	if (!trace || typeof trace !== "object" || !("selection" in trace)) return;
	const s = trace.selection as Partial<SegmentSelection> | null;
	return s && Array.isArray(s.pictures) && Array.isArray(s.coverage) ? s as SegmentSelection : undefined;
}

/** Follow only known publication and edit edges. The edit merger may have kept the old segment's search list. */
export async function pictureExecution(
	version: SavedSemanticVersion, segmentId: string, placed: Element, field: ExecutionField, targetId?: string,
	sources: Sources = { run: readSemanticVersionRun, version: readSemanticVersion, edits: readSemanticEdits },
) {
	const scope = { projectId: version.arrangement.projectId, taskId: version.arrangement.taskId };
	let entry = version;
	let id = segmentId;
	let actual = placed;
	const base = { pictureId: placed.pictureId, elementId: placed.elementId };
	while (entry) {
		const segment = entry.arrangement.segments.find(row => row.id === id);
		if (!segment) break;
		let run = await sources.run(entry);
		const edit = entry.edit;
		if (run && edit?.proposalId && !run.selectionTraces?.[id]) {
			const proposal = await readSemanticRun({ ...scope, operationId: edit.proposalId });
			if (proposal?.taskId === scope.taskId && proposal.chatId === run.chatId && proposal.edit?.request.preview &&
				proposal.edit.baselineRevision === edit.baselineRevision && proposal.edit.target?.segmentId === edit.target?.segmentId)
				run = proposal;
		}
		const trace = run?.selectionTraces?.[id];
		const direct = adjustmentSelection(trace);
		const candidates = edit ? [direct, ...(run?.selections ?? [])] : [segment.selection, ...(run?.selections ?? [])];
		for (const selection of candidates) {
			if (!selection || !selectionMatches(selection, entry, id) || selection.criteriaRevision !== segment.criteriaRevision) continue;
			const sameSource = selection.pictures?.filter(p => sameProjectSource(p.source, actual.source)) ?? [];
			const byId = sameSource.filter(p => p.id === actual.pictureId);
			const picture = byId.length === 1 ? byId[0] : sameSource.length === 1 ? sameSource[0] : undefined;
			if (!picture || (targetId && !picture.targetIds.includes(targetId))) continue;
			const rows = executionRows(field, selection, picture, targetId);
			if (!rows.length) continue;
			const origin = { ref: projectVersionRef(entry, id), operationId: run?.operationId ?? entry.operationId,
				criteriaRevision: selection.criteriaRevision, publishRevision: selection.publishRevision };
			return rows.map(row => ({ ...base, origin, record: row,
				...(field === "decisions" && { targets: segment.targets.filter(t => picture.targetIds.includes(t.id) && (!targetId || t.id === targetId))
					.map(({ id, description, level }) => ({ id, description, level })) }),
			}));
		}
		if (!edit) break;
		let parent = edit.baselineVersion;
		let sourceElementId: string | undefined;
		const affectsElement = edit.target?.segmentId === id && (!edit.target.elementId || edit.target.elementId === actual.elementId);
		if (edit.request.kind === "restore" || edit.request.kind === "reference" && affectsElement) {
			parent = edit.request.sourceVersion;
			if (edit.request.kind === "reference") sourceElementId = edit.sourceElementId;
		} else if (edit.request.kind === "undo") {
			const original = (await sources.edits(scope)).find(row => row.operationId === (edit.request.kind === "undo" && edit.request.operationId));
			if (!original) break;
			// Undoing a whole restore takes every picture from the pre-restore snapshot.
			if (original.kind === "restore" && original.version !== edit.baselineVersion) break;
			if (original.kind === "restore" || (original.target?.segmentId === id && (!original.target.elementId || original.target.elementId === actual.elementId)))
				parent = original.baselineVersion;
		} else if (affectsElement && ["replace", "fill"].includes(edit.request.kind)) {
			// A new choice needs its own trace, even when the published element reuses the previous ID.
			if (edit.request.kind === "replace" || direct?.pictures.some(p => sameProjectSource(p.source, actual.source))) break;
		}
		if (!Number.isSafeInteger(parent) || parent < 1 || parent >= entry.number) break;
		const previous = await sources.version({ ...scope, number: parent });
		if (!previous || previous.arrangement.projectId !== scope.projectId || previous.arrangement.taskId !== scope.taskId ||
			previous.snapshot.scene.id !== previous.sceneId || previous.number !== parent) break;
		const matches = previous.segmentElements.flatMap(row => row.pictures
			.filter(p => (sourceElementId ? p.elementId === sourceElementId : row.segmentId === id) && sameProjectSource(p.source, actual.source))
			.map(p => ({ id: row.segmentId, p })));
		const withSameId = matches.filter(match => match.p.pictureId === actual.pictureId);
		const origin = withSameId.length === 1 ? withSameId[0] : matches.length === 1 ? matches[0] : undefined;
		if (!origin) break;
		entry = previous;
		id = origin.id;
		actual = origin.p;
	}
	return [{ ...base, missing: field, detail: "已保存入轨区间；缺少能关联该画面与所问执行记录的来源。" }];
}
