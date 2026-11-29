import { Folder } from "lucide-react";
import { useState, type ChangeEvent, type RefObject, type SetStateAction } from "react";
import {
	insertProjectMention,
	updateProjectMentionDraft,
	type ProjectMentionDraft,
} from "../../../../../../rust/ad-script/project-references";
import type { ProjectChoice } from "../../../../../../rust/ad-script/project-requests";

export function useProjectMentionDraft(textarea: RefObject<HTMLTextAreaElement | null>) {
	const [draft, setDraft] = useState<ProjectMentionDraft>({ text: "", projectReferences: [] });

	function setText(next: SetStateAction<string>) {
		setDraft((previous) => updateProjectMentionDraft(previous, typeof next === "function" ? next(previous.text) : next));
	}

	function onTextChange(event: ChangeEvent<HTMLTextAreaElement>) {
		const { value, selectionStart } = event.currentTarget;
		const native = event.nativeEvent;
		const insertedLength = native instanceof InputEvent && native.inputType === "insertText" && typeof native.data === "string"
			? native.data.length
			: undefined;
		setDraft((previous) => updateProjectMentionDraft(previous, value, { caret: selectionStart, insertedLength }));
	}

	function insertProjectReference(project: ProjectChoice) {
		const field = textarea.current;
		if (!field || field.disabled) return;
		const result = insertProjectMention(draft, project, field.selectionStart, field.selectionEnd);
		const caret = field.selectionStart + project.name.length + 1;
		setDraft(result);
		field.focus();
		requestAnimationFrame(() => {
			if (field.value === result.text && document.activeElement === field) field.setSelectionRange(caret, caret);
		});
	}

	return { ...draft, setText, onTextChange, insertProjectReference };
}

export function ProjectMentionOptions({ projects, search, onSelect }: {
	projects: readonly ProjectChoice[];
	search: string;
	onSelect: (project: ProjectChoice) => void;
}) {
	const needle = search.trim().toLowerCase();
	const matches = projects.filter(({ name }) => name.trim() && name.toLowerCase().includes(needle)).slice(0, 24);
	if (!matches.length) return <p>没有匹配的项目。</p>;
	return matches.map((project) => (
		<button
			key={project.id}
			type="button"
			title={project.name + " · " + project.id}
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => onSelect(project)}
		>
			<Folder size={13} />
			<span>项目 · {project.name}</span>
		</button>
	));
}
