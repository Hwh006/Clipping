export interface ProjectMemoryRef {
	id: string;
	revision: number;
}

export interface ProjectMemorySource {
	chatId: string;
	messageId: string;
	originalText: string;
}

export interface ProjectMemoryRevision {
	revision: number;
	content: string;
	scope: string;
	status: "effective" | "inactive";
	source: ProjectMemorySource;
	recordedAt: number;
}

export interface ProjectMemory {
	id: string;
	projectId: string;
	recordType: "project_requirement";
	revisions: ProjectMemoryRevision[];
}

export type ProjectMemoryChange =
	| { action: "add"; content: string; scope: string }
	| { action: "update"; id: string; revision: number; content: string; scope: string }
	| { action: "deactivate"; id: string; revision: number };

export function currentProjectMemory(record: ProjectMemory) {
	const { revisions, ...identity } = record;
	return { ...identity, ...revisions[revisions.length - 1] };
}

export function changeProjectMemory({ projectId, records, change, source, id, recordedAt }: {
	projectId: string;
	records: ProjectMemory[];
	change: ProjectMemoryChange;
	source: ProjectMemorySource;
	id: string;
	recordedAt: number;
}): { record: ProjectMemory; changed: boolean } | { code: "not_found" | "revision_changed" | "invalid_content" } {
	const scoped = records.filter(record => record.projectId === projectId);
	const record = change.action === "add" ? undefined : scoped.find(item => item.id === change.id);
	if (change.action !== "add" && !record) return { code: "not_found" };
	const current = record && currentProjectMemory(record);
	const content = change.action === "deactivate" ? current!.content : change.content.trim();
	const scope = change.action === "deactivate" ? current!.scope : change.scope.trim();
	const status = change.action === "deactivate" ? "inactive" : "effective";
	if (!content || !scope) return { code: "invalid_content" };
	if (change.action === "add") {
		const duplicate = scoped.find(item =>
			item.revisions[0].source.chatId === source.chatId && item.revisions[0].source.messageId === source.messageId &&
			item.revisions[0].content === content && item.revisions[0].scope === scope);
		if (duplicate) return { record: duplicate, changed: false };
	}
	if (current && record && change.action !== "add") {
		if (current.revision === change.revision + 1 && current.source.chatId === source.chatId &&
			current.source.messageId === source.messageId && current.content === content && current.scope === scope &&
			current.status === status) return { record, changed: false };
		if (current.revision !== change.revision || current.status !== "effective") return { code: "revision_changed" };
	}
	const revision: ProjectMemoryRevision = { revision: (current?.revision ?? 0) + 1, content, scope, status, source, recordedAt };
	return {
		record: {
			id: record?.id ?? id, projectId, recordType: "project_requirement",
			revisions: [...(record?.revisions ?? []), revision],
		},
		changed: true,
	};
}
