import { expect, test } from "bun:test";
import { insertProjectMention, updateProjectMentionDraft, verifiedProjectReferences } from "./project-references";

test("selected adjacent project mentions preserve their catalog IDs and typed labels do not become references", () => {
	const a = { id: "id-a", name: "项目A" };
	const b = { id: "id-b", name: "项目B" };
	const first = insertProjectMention({ text: "调整123", projectReferences: [] }, a, 0, 0);
	const draft = insertProjectMention(first, b, first.text.length, first.text.length);
	const sent = updateProjectMentionDraft(draft, draft.text + "调整456 @项目A");

	expect(sent.text).toBe("@项目A调整123@项目B调整456 @项目A");
	expect(verifiedProjectReferences(sent.text, sent.projectReferences, [a, b])).toEqual([
		{ projectId: "id-a", projectName: "项目A", start: 0, end: 4 },
		{ projectId: "id-b", projectName: "项目B", start: 9, end: 13 },
	]);
	expect(verifiedProjectReferences(sent.text, sent.projectReferences, [b])).toEqual([sent.projectReferences[1]]);
});

test("editing the first of two identically named selections cannot move its project ID to the remaining mention", () => {
	const a = { id: "id-a", name: "项目A" };
	const b = { id: "id-b", name: "项目A" };
	const first = insertProjectMention({ text: "", projectReferences: [] }, a, 0, 0);
	const draft = insertProjectMention(first, b, first.text.length, first.text.length);
	const deletedFirst = updateProjectMentionDraft(draft, first.text, { caret: 0 });
	const edited = updateProjectMentionDraft(draft, "@项目B@项目A", { caret: 4, insertedLength: 1 });

	expect(deletedFirst.projectReferences).toEqual([{ projectId: "id-b", projectName: "项目A", start: 0, end: 4 }]);
	expect(edited.projectReferences).toEqual([draft.projectReferences[1]]);
});
