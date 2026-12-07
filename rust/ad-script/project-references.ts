import { productionRequest } from "./production-request";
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

export const scopedProjectAction = "(?:[\\s，,:：]|的|里|内|中|第|先|再|把|将|调整|改|换|替换|删|查|找|恢复|新建|重|剪|做|生成|制作|看|用|$)";
export const projectLead = /^(?:(?:仅限|只限|只|仅|请|麻烦|帮我|改完|完成后|然后|先|再|继续|恢复|修改|调整|改|对|为|给|把|将|用|在|打开|切换到|查询|查看|查)\s*)*/u;
const explicitProjectLead = new RegExp(projectLead.source +
	"(?:@(?:项目|工程)|(?:项目|工程)\\s*(?:[A-Za-z0-9_-]+|[「『“\"][^」』”\"]+[」』”\"]|[^\\s，,。；;：:]+?)(?=" + scopedProjectAction + "))", "u");
export function hasExplicitProjectLead(instruction: string) {
	return explicitProjectLead.test(instruction) &&
		!/^(?:(?:在|用|对|把|将|请|帮我)\s*)*(?:项目|工程)(?:里|内|中|第|的|改名|重命名)/u.test(instruction);
}

const quotedText = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|《[^》]*》|"[^"\n]*"|'[^'\n]*'/gu;

/** One candidate group per explicit mention. Match overlapping labels locally
 * so an unrelated, longer project name cannot discard another named project. */
export function projectNameMentions(message: string, projects: readonly ProjectChoice[]): ProjectChoice[][] {
	const text = productionRequest(message).instruction;
	const quotes = [...text.matchAll(quotedText)];
	const hits = projects.flatMap(project => {
		const label = project.name.trim();
		if (!label) return [];
		const matches: { project: ProjectChoice; start: number; end: number }[] = [];
		for (let start = text.indexOf(label); start !== -1; start = text.indexOf(label, start + label.length)) {
			const end = start + label.length;
			const literal = quotes.find(q => start >= q.index! && end <= q.index! + q[0].length);
			if (literal && literal[0].slice(1, -1) !== label) continue;
			const before = text.slice(0, literal?.index ?? start);
			const after = text.slice(literal ? literal.index! + literal[0].length : end);
			if ((/^[a-z\d_]/iu.test(label) && /[a-z\d_]$/iu.test(before)) ||
				(/[a-z\d_]$/iu.test(label) && /^[a-z\d_]/iu.test(after))) continue;
			if (before.endsWith("@")) continue;
			const boundary = !!literal || /^(?:$|[\s，,；;。？?！!、]|的|里|内|中|下|上|和|与|及|对照|比较|用|做|制作|查|看|改|继续|生成|处理|执行|第)/u.test(after);
			const qualified = boundary && /(?:项目|工程)\s*$/u.test(before) || /^\s*(?:项目|工程)/u.test(after);
			const navigation = /(?:切换到?|切到|打开|进入|换到|转到)\s*$/u.test(before);
			const continuation = /(?:继续|接着|恢复|回到)\s*$/u.test(before);
			const subject = /^(?:(?:请|帮我|先|把|将|对|为|给|用|在|针对)\s*)*$/u.test(before) ||
				/(?:查(?:询|看|找)?|核对|读取|在|针对|比较|对比|和|及|与|、)\s*$/u.test(before);
			if (qualified || (navigation || continuation) && boundary || (!literal && (boundary && /项目|工程/u.test(label) ||
				subject && /^\s*(?:的|里|中|下|内|第|起草|修改|制作|剪辑|查询|重写|生成|和|与|、)/u.test(after)))) {
				matches.push({project, start, end});
			}
		}
		return matches;
	}).sort((a,b) => a.start - b.start || b.end - a.end);
	const groups: {start: number; end: number; projects: ProjectChoice[]}[] = [];
	for (const hit of hits) {
		const last = groups.at(-1);
		if (last && hit.start < last.end) {
			if (hit.start === last.start && hit.end === last.end) last.projects.push(hit.project);
		} else groups.push({start:hit.start, end:hit.end, projects:[hit.project]});
	}
	return groups.map(group => group.projects);
}

export function projectConversationScope(message: string, selected: string, projects: readonly ProjectChoice[], trusted: readonly ProjectReference[], discussed?: string) {
	let text = message;
	for (const ref of [...trusted].sort((a,b) => b.start - a.start))
		text = text.slice(0, ref.start) + " ".repeat(ref.end - ref.start) + text.slice(ref.end);
	const groups = projectNameMentions(text, projects);
	const ids = new Set(trusted.map(ref => ref.projectId));
	const ambiguous = groups.filter(group => group.length > 1).flat();
	for (const group of groups) if (group.length === 1) ids.add(group[0].id);
	const instruction = productionRequest(text).instruction.replace(quotedText, "");
	if (selected && /(?:当前|本|这个)(?:项目|工程)/u.test(instruction)) ids.add(selected);
	const explicit = [...ids];
	const unknown = !ids.size && !ambiguous.length &&
		/(?:在|打开|进入|切换到|换到|转到)\s*(?:项目|工程)|(?:项目|工程)\s*[@「“『"]/u.test(text) &&
		hasExplicitProjectLead(productionRequest(text).instruction);
	const fallback = discussed && projects.some(project => project.id === discussed) ? discussed : selected;
	const projectId = unknown || ambiguous.length || ids.size > 1 ? "" : explicit[0] ?? fallback;
	return {projectId, explicit, ambiguous, ...(unknown && {unknown:true})};
}

/** A scope suggested by a tool call never extends the projects identified by the host. */
export function resolveReadProject(selected: string, readable: readonly string[], requested: unknown) {
	if (requested === undefined) return selected || undefined;
	return typeof requested === "string" && readable.includes(requested) ? requested : undefined;
}

/** Report the rejected call without rebinding it. A saved reference can only
 * be recovered by locating it again, never by rewriting its embedded IDs. */
export function projectReadScopeFailure({selected, readableProjects, ambiguousProjects, projects, requested, message, name, unknown}: {
	selected: string; readableProjects: readonly ProjectChoice[]; ambiguousProjects: readonly ProjectChoice[];
	projects: readonly ProjectChoice[]; requested: unknown; message: string; name: string; unknown?: boolean;
}) {
	const facts = {receivedProjectId:typeof requested === "string" ? requested : null, readableProjects};
	if (ambiguousProjects.length)
		return {status:"waiting" as const, value:{...facts, code:"ambiguous_project", ambiguousProjects,
			reason:"有多个工程符合用户指定的名称。请用户用 @ 选择具体项目。"}};
	if (!readableProjects.length || unknown)
		return {status:"waiting" as const, value:{...facts, code:"project_not_bound", reason:"尚未绑定用户要读的工程，请用户选定可访问的项目。"}};

	const instruction = productionRequest(message).instruction;
	// A corrective retry is appropriate only when all references to projects
	// in the instruction can be accounted for by the host's existing bindings.
	const authorized = new Set(readableProjects.flatMap(p => [p.id, p.name]).filter(Boolean));
	let unverified = instruction.replace(quotedText, q => authorized.has(q.slice(1, -1)) ? "\uFFFC" : "…");
	const otherRequested = typeof requested === "string" && !!requested.trim() && requested !== selected && unverified.includes(requested) &&
		!["current", "selected", "当前", "当前项目"].includes(requested);
	const knownOther = projects.some(p => !authorized.has(p.id) && (p.id === requested || !!p.name && unverified.includes(p.name)));
	for (const label of [...authorized].sort((a,b) => b.length - a.length)) unverified = unverified.replaceAll(label, "\uFFFC");
	unverified = unverified.replace(/(?:项目|工程)\s*\uFFFC|\uFFFC\s*(?:项目|工程)|(?:当前(?:打开的?)?|本|这个|选中的?)(?:工程|项目)/gu, "");
	if (knownOther || otherRequested || /项目|工程/u.test(unverified))
		return {status:"waiting" as const, value:{...facts, code:"project_out_of_scope", reason:"本轮尚未核实所要求的工程范围。请用户选定所指工程后再读。"}};
	const refRead = name === "project_read" || name === "project_compare";
	return {status:"retryable" as const, value:{...facts, code:"project_id_mismatch", selectedProjectId:selected || null,
		reason:refRead ? "所给引用与工程范围不符。请在已绑定项目重新定位，沿用回执的完整版本或段落引用。" :
			selected ? "projectId 与已绑定项目不符。读取本轮对象时可省略 projectId，或传 selectedProjectId。任务 ID、场景 ID 和制作记录 ID 各有独立字段。" :
				"本轮已明确多个项目。请按这一步的对象从 readableProjects 取相应项目的 id 分别读取。"}};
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
