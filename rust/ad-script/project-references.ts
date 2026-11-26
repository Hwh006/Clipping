import type { ProjectChoice } from "./project-requests";

export type ProjectReference = {
	projectId: string;
	projectName: string;
	/** UTF-16 offsets into the original Query, end exclusive. */
	start: number;
	end: number;
};

export type ProjectMentionDraft = { text: string; projectReferences: ProjectReference[] };

export function projectReferencesInText(query: string, references: readonly ProjectReference[]) {
	const matches = references.filter(({ projectId, projectName, start, end }) =>
		projectId && projectName && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
		start >= 0 && end > start && end <= query.length && query.slice(start, end) === "@" + projectName);
	return matches
		.filter((ref, index) => !matches.some((other, i) => i !== index && other.start < ref.end && other.end > ref.start))
		.sort((a, b) => a.start - b.start);
}

export function verifiedProjectReferences(query: string, references: readonly ProjectReference[], projects: readonly ProjectChoice[]) {
	const ids = new Set(projects.map(({ id }) => id));
	return projectReferencesInText(query, references).filter(({ projectId }) => ids.has(projectId));
}

function replaceDraft(draft: ProjectMentionDraft, start: number, end: number, replacement: string): ProjectMentionDraft {
	const shift = replacement.length - (end - start);
	return {
		text: draft.text.slice(0, start) + replacement + draft.text.slice(end),
		projectReferences: draft.projectReferences.flatMap((reference) => {
			if (reference.end <= start) return [reference];
			if (reference.start >= end)
				return [{ ...reference, start: reference.start + shift, end: reference.end + shift }];
			return [];
		}),
	};
}

export function insertProjectMention(draft: ProjectMentionDraft, project: ProjectChoice, start: number, end: number) {
	const label = "@" + project.name;
	const result = replaceDraft(draft, start, end, label);
	result.projectReferences.push({ projectId: project.id, projectName: project.name, start, end: start + label.length });
	result.projectReferences.sort((a, b) => a.start - b.start);
	return result;
}

export function updateProjectMentionDraft(draft: ProjectMentionDraft, text: string, edit?: { caret: number; insertedLength?: number }): ProjectMentionDraft {
	if (draft.text === text) return draft;
	let oldEnd = draft.text.length;
	let newEnd = text.length;
	let start = 0;
	if (!edit) {
		while (start < oldEnd && start < newEnd && draft.text[start] === text[start]) start++;
	}
	// The current caret anchors the suffix, including when two selected project labels are identical.
	while (oldEnd > start && newEnd > (edit?.caret ?? start) && draft.text[oldEnd - 1] === text[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	const prefixEnd = edit?.insertedLength === undefined ? newEnd : Math.min(newEnd, edit.caret - edit.insertedLength);
	while (start < oldEnd && start < prefixEnd && draft.text[start] === text[start]) start++;
	return replaceDraft(draft, start, oldEnd, text.slice(start, newEnd));
}
