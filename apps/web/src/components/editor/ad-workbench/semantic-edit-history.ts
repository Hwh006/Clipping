import { semanticSubtitleText } from "../../../../../../rust/ad-script/semantic-cut";
import { semanticEditRequest, type SemanticUndoFilter } from "../../../../../../rust/ad-script/semantic-edit-request";
import { readLatestSemanticVersion, readSemanticVersion, type SavedSemanticVersion } from "./semantic-ledger";

export type SemanticEditRecord = {
	ordinal: number;
	kind: NonNullable<SavedSemanticVersion["edit"]>["request"]["kind"];
	before: { version: number; sceneId: string; revision: string };
	after: { version: number; sceneId: string; revision: string };
	range?: NonNullable<SavedSemanticVersion["edit"]>["range"];
	summary?: string;
	operationId: string;
	version: number;
	baselineVersion: number;
	sceneId: string;
	revision: string;
	instruction: string;
	target?: NonNullable<SavedSemanticVersion["edit"]>["target"];
	undoneBy?: string;
};

export function historyEditKind(edit: Pick<NonNullable<SavedSemanticVersion["edit"]>, "request" | "instruction" | "projectStep">) {
	const { request } = edit;
	if (request.kind !== "copy" || edit.projectStep) return request.kind;
	// Older clients submitted an explicit caption substitution through the copy tool.
	const legacy = semanticEditRequest(edit.instruction);
	return legacy?.kind === "subtitle" && "original" in legacy.target &&
		legacy.target.original === request.original && legacy.replacement === request.replacement ? "subtitle" : "copy";
}

export async function readSemanticEdits(scope: { projectId: string; taskId: string }) {
	const latest = await readLatestSemanticVersion(scope);
	const records: SemanticEditRecord[] = [];
	if (!latest) return records;
	const versions = await Promise.all(Array.from({ length: latest.number - 1 }, (_, i) =>
		i + 2 === latest.number ? latest : readSemanticVersion({ ...scope, number: i + 2 })));
	for (const version of versions) {
		if (!version || version.arrangement.projectId !== scope.projectId || version.arrangement.taskId !== scope.taskId)
			throw new Error("任务的历史保存记录不完整，无法确定调整次序。");
		const edit = version.edit;
		if (!edit) continue;
		if (edit.request.kind === "undo") {
			const { operationId } = edit.request;
			const original = records.find((row) => row.operationId === operationId);
			if (original) original.undoneBy = version.operationId;
			continue;
		}
		records.push({ ordinal: records.length + 1, kind: historyEditKind(edit), range: edit.range, summary: edit.summary,
			before: {version: edit.baselineVersion, sceneId: edit.baselineSceneId, revision: edit.baselineRevision},
			after: {version: version.number, sceneId: version.sceneId, revision: version.revision}, operationId: version.operationId, version: version.number,
			baselineVersion: edit.baselineVersion, revision: version.revision, sceneId: version.sceneId,
			instruction: edit.instruction, target: edit.target });
	}
	return records;
}

export function selectSemanticEdit(records: SemanticEditRecord[], ordinal: number | "last", filter?: SemanticUndoFilter) {
	const matches = (row: SemanticEditRecord) => {
		if (!filter) return true;
		if (filter === "picture") return ["fill", "replace", "reference"].includes(row.kind);
		return row.kind === filter;
	};
	return ordinal === "last" ? records.findLast((item) => !item.undoneBy && matches(item)) : records.find((item) => item.ordinal === ordinal && matches(item));
}

type SavedElement = SavedSemanticVersion["segmentElements"][number];
type ChangedField =
	| { kind: "picture"; segmentId: string } & Pick<SavedElement["pictures"][number], "source" | "timeline">
	| { kind: "subtitle"; segmentId: string; text: string } & Pick<SavedElement["subtitles"][number], "range" | "timeline">;

function editFields(version: SavedSemanticVersion) {
	const fields = new Map<string, ChangedField>();
	for (const { segmentId, pictures, subtitles } of version.segmentElements) {
		for (const { elementId, source, timeline } of pictures)
			fields.set(elementId, { kind: "picture", segmentId, source, timeline });
		for (const card of subtitles) {
			const { elementId, range, timeline } = card;
			const text = semanticSubtitleText(version.arrangement.copy, card);
			fields.set(elementId, { kind: "subtitle", segmentId, text, range, timeline });
		}
	}
	return fields;
}

/** Changes refer to the two persisted versions of the operation, including an undo. */
export async function readSemanticEditChanges(
	scope: { projectId: string; taskId: string },
	record: Pick<SemanticEditRecord, "operationId" | "version" | "baselineVersion">,
) {
	const [before, after] = await Promise.all([record.baselineVersion, record.version].map((number) =>
		readSemanticVersion({ ...scope, number })));
	if (!before || !after || after.operationId !== record.operationId || after.edit?.baselineSceneId !== before.sceneId ||
		after.edit.baselineRevision !== before.revision || after.edit.baselineVersion !== before.number)
		throw new Error("该调整的前后版本回执不完整，无法核对影响范围。");
	const previous = editFields(before), current = editFields(after);
	const changes = [...new Set([...previous.keys(), ...current.keys()])].flatMap((elementId) => {
		const oldValue = previous.get(elementId) ?? null, newValue = current.get(elementId) ?? null;
		return JSON.stringify(oldValue) === JSON.stringify(newValue) ? [] : [{ elementId, before: oldValue, after: newValue }];
	});
	return {
		...record,
		before: { version: before.number, sceneId: before.sceneId, revision: before.revision },
		after: { version: after.number, sceneId: after.sceneId, revision: after.revision },
		changes,
	};
}
