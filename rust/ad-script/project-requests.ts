import { asksForExplanation, mentionedShot } from "./chat";

export interface ProjectChoice {
	id: string;
	name: string;
}

export interface ProjectSubtitleRequest {
	projectName: string;
	candidates: ProjectChoice[];
	shotNumber: number;
	subtitle: string;
}

export type ProjectRequestPlan =
	| { kind: "subtitles"; requests: ProjectSubtitleRequest[] }
	| { kind: "clarify"; text: string };

const quoted =
	/「[^」]*」|“[^”]*”|『[^』]*』|《[^》]*》|"[^"\n]*"|'[^'\n]*'|‘[^’]*’/g;
function maskQuotes(text: string) {
	// Keep UTF-16 offsets for slicing the original copy, including emoji.
	return text.replace(quoted, (literal) => "\uFFFC".repeat(literal.length));
}

const change =
	/改|修改|换|替换|设为|设成|调整|生成|起草|导出|剪辑|删除|创建|添加|重做|移到|移动|保存|播放|定位/;
const projectSyntax =
	/项目|工程|和|与|跟|及|、|分别|再|然后|接着|随后|并|同时|[,，;；。\n/]/;
export function mayContainProjectRequests(message: string): boolean {
	const visible = maskQuotes(message);
	return change.test(visible) && projectSyntax.test(visible);
}

const shot =
	/(?:第\s*(?:\d+|十[一二三四五六七八九]?|[一二三四五六七八九](?:十[一二三四五六七八九]?)?)\s*(?:个)?镜(?:头)?|镜头\s*\d+)/;
const targetAndEdit = new RegExp(
	shot.source +
		"\\s*(?:的)?\\s*字幕(?:文案|内容|文字)?\\s*(?:修改为|修改成|替换为|替换成|调整为|改成|改为|换成|换为|设为|设成)\\s*[：:]?\\s*",
);
const otherAction = new RegExp(
	shot.source + "|字幕|画面|口播|" + change.source,
);
const listSeparator = /^(?:以及|还有|和|跟|与|及|、|\/)/;
const listBreak = /以及|还有|和|跟|与|及|、|\//;
const clarify = (text: string): ProjectRequestPlan => ({
	kind: "clarify",
	text,
});

function normalize(name: string) {
	return name
		.trim()
		.replace(/\s+/g, " ")
		.replace(/\s*(项目|工程)\s*/g, "$1");
}

function projectAliases(projects: readonly ProjectChoice[]) {
	const exact = new Map<string, ProjectChoice[]>();
	const aliases = new Map<string, ProjectChoice[]>();
	for (const project of projects) {
		const name = normalize(project.name);
		if (!name) continue;
		exact.set(name, [...(exact.get(name) ?? []), project]);
		const stem = name.replace(/^(?:项目|工程)|(?:项目|工程)$/g, "").trim();
		if (!stem) continue;
		for (const alias of [
			stem,
			stem + "项目",
			stem + "工程",
			"项目" + stem,
			"工程" + stem,
		]) {
			const matches = aliases.get(alias) ?? [];
			if (!matches.some((candidate) => candidate.id === project.id))
				matches.push(project);
			aliases.set(alias, matches);
		}
	}
	// An exact project name takes precedence over an optional 项目/工程 suffix.
	return new Map([...aliases, ...exact]);
}

const subjectPrefix =
	/^(?:请|麻烦|帮我|给我|先|再|然后|接着|随后|最后|分别|依次|把|将|对|在|给|为)\s*/;
const subjectSuffix =
	/(?:\s*(?:分别|依次|都|各自|中|里|的|两个项目|两个工程))+$/;

function subjects(header: string, names: string[]) {
	let remaining = normalize(header);
	const labels: string[] = [];
	while (remaining) {
		const literal = remaining.match(
			/^(?:「([^」]+)」|“([^”]+)”|『([^』]+)』|《([^》]+)》|"([^"]+)")/,
		);
		const known = names.find((name) => {
			if (!remaining.startsWith(name)) return false;
			const tail = remaining.slice(name.length).trimStart();
			return !tail.replace(subjectSuffix, "") || listSeparator.test(tail);
		});
		// Match real names first. In names such as “对光” or “山里”, 对 and 里
		// belong to the project rather than to the surrounding instruction.
		if (!known && !literal && !labels.length) {
			const prefix = remaining.match(subjectPrefix);
			if (prefix) {
				remaining = remaining.slice(prefix[0].length).trimStart();
				continue;
			}
		}
		const separatorIndex = remaining.search(listBreak);
		const fallback = (
			separatorIndex < 0 ? remaining : remaining.slice(0, separatorIndex)
		)
			.replace(subjectSuffix, "")
			.trim();
		const label = literal?.slice(1).find(Boolean) ?? known ?? fallback;
		if (!label) return [];
		labels.push(label);
		remaining = remaining
			.slice(literal?.[0].length ?? label.length)
			.trimStart();
		if (literal)
			remaining = remaining.replace(/^(?:项目|工程)/, "").trimStart();
		if (!remaining.replace(subjectSuffix, "")) break;
		const separator = remaining.match(listSeparator);
		if (!separator) return [];
		remaining = remaining.slice(separator[0].length).trimStart();
		if (!remaining) return [];
	}
	return labels;
}

function clauses(message: string, visible: string) {
	const parts: string[] = [];
	let start = 0;
	// Only an unquoted separator can end replacement copy. Unpunctuated
	// "再把 …" also starts a clause when followed by another editing target.
	const separators =
		/[，,。；;\n]+|(?:然后|接着|随后|同时|并且|并|再)(?=(?:把|将|对|在)[^，,。；;\n]*?(?:第[\s\d一二三四五六七八九十]+镜|镜头\s*\d|项目|工程))/g;
	for (const boundary of visible.matchAll(separators)) {
		parts.push(message.slice(start, boundary.index).trim());
		start = boundary.index + boundary[0].length;
	}
	parts.push(message.slice(start).trim());
	return parts.filter(Boolean);
}

function replacement(raw: string): string | undefined {
	const value = raw.trim();
	if (!value) return;
	const literal = value.match(
		/^「([^」]*)」$|^“([^”]*)”$|^『([^』]*)』$|^"([^"]*)"$|^‘([^’]*)’$|^'([^']*)'$/,
	);
	if (literal) {
		const content = literal.slice(1).find((part) => part !== undefined);
		return content?.trim() ? content : undefined;
	}
	// A dangling quote or multiple quoted values do not identify one literal.
	if (/[「」“”『』"]/.test(value)) return;
	return value;
}

export function parseProjectRequests(
	message: string,
	projects: readonly ProjectChoice[],
): ProjectRequestPlan | null {
	if (!mayContainProjectRequests(message)) return null;
	const visible = maskQuotes(message);
	const matches = projectAliases(projects);
	const names = [...matches.keys()].sort((a, b) => b.length - a.length);
	const requests: ProjectSubtitleRequest[] = [];
	let mentions = 0;
	let editCount = 0;
	let incomplete = false;
	for (const clause of clauses(message, visible)) {
		const command = maskQuotes(clause);
		const edits = [...command.matchAll(new RegExp(targetAndEdit.source, "g"))];
		const edit = edits[0];
		editCount += edits.length;
		if (edits.length > 1) incomplete = true;
		const split = edit?.index ?? command.search(otherAction);
		if (split < 0) {
			incomplete = true;
			continue;
		}
		const labels = subjects(clause.slice(0, split), names);
		if (
			labels.some(
				(label) => !matches.has(normalize(label)) && change.test(label),
			)
		)
			incomplete = true;
		const namedTarget = labels.some(
			(label) => matches.has(normalize(label)) || /(?:项目|工程)/.test(label),
		);
		if (edit || namedTarget) mentions += labels.length;
		const shotNumber = edit && mentionedShot(edit[0]);
		const subtitle =
			edit && replacement(clause.slice(edit.index + edit[0].length));
		if (
			!labels.length ||
			!shotNumber ||
			!Number.isSafeInteger(shotNumber) ||
			!subtitle
		) {
			incomplete = true;
			continue;
		}
		for (const projectName of labels) {
			requests.push({
				projectName,
				candidates: matches.get(normalize(projectName)) ?? [],
				shotNumber,
				subtitle,
			});
		}
	}
	const beforeCopy = visible.split(/改成|改为|换成|换为|设为|替换为/, 1)[0];
	const implicitGroup = /(?:两个|多个|所有|全部|各个)(?:项目|工程)/.test(
		beforeCopy,
	);
	const namedGroup =
		/(?:项目|工程)[^，,。；;\n]*?(?:以及|和|与|及|、|跟)[^，,。；;\n]*?(?:项目|工程)/.test(
			beforeCopy,
		);
	const repeatedEdits = mentions > 0 && editCount > 1;
	if (mentions < 2 && !implicitGroup && !namedGroup && !repeatedEdits)
		return null;
	if (
		asksForExplanation(message) ||
		/^(?:(?:请|我想|帮我|麻烦|这次|这轮|暂时|先)\s*)*(?:不要|别|禁止|先别|不是|请勿|不必|无需|想知道|知道|请问|假如|假设|如何|怎么|了解|解释|讨论|只看|查询|查找|有没有|如果)/.test(
			visible.trim(),
		) ||
		/(?:先(?:给我|让我)?看|看看|先预览|先确认|只看|预览|不(?:要|用|必)?保存|保持原样|会怎么样|会怎样|(?:暂不|不要|先别|请勿|仅讨论|只讨论|不必|无需|别)(?:把|将|改|实际|直接|执行|保存|写|动|应用)|(?:举例|例如|比如|假设|如果|能否|能不能|可不可以|是否)|(?:吗|么|呢|[?？])\s*[。！!]?\s*$)/.test(
			visible,
		)
	)
		return clarify("请确认是否要实际保存各项目的修改，本条消息未写入。");
	if (
		incomplete ||
		requests.length < 2 ||
		(visible.includes("分别") &&
			/(?:改成|改为|换成|设为)[^，,。；;\n]*、/.test(visible))
	) {
		return clarify(
			"请分别写出项目名称、镜号和要保存的字幕。多项目的其他操作当前无法按此方式执行。",
		);
	}
	return { kind: "subtitles", requests };
}
