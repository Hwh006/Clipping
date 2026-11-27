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
		records.push({ ordinal: records.length + 1, kind: edit.request.kind, range: edit.range, summary: edit.summary,
			before: {version: edit.baselineVersion, sceneId: edit.baselineSceneId, revision: edit.baselineRevision},
			after: {version: version.number, sceneId: version.sceneId, revision: version.revision}, operationId: version.operationId, version: version.number,
			baselineVersion: edit.baselineVersion, revision: version.revision, sceneId: version.sceneId,
			instruction: edit.instruction, target: edit.target });
	}
	return records;
}

export function selectSemanticEdit(records: SemanticEditRecord[], ordinal: number | "last", filter?: "picture" | "copy") {
	const matches = (row: SemanticEditRecord) => !filter || (filter === "picture" ? ["fill", "replace", "reference"].includes(row.kind) : row.kind === "copy");
	return ordinal === "last" ? records.findLast((item) => !item.undoneBy && matches(item)) : records.find((item) => item.ordinal === ordinal);
}
