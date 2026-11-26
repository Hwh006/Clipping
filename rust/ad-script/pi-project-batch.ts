import { namedProjects } from "./conversation";
import { productionIntent, recognizedIntent, type RecognizedIntent } from "./intent-recognition";
import type { ProjectChoice } from "./project-requests";
import { productionRequest } from "./production-request";

export interface PiProjectTask {
	projectId: string;
	projectName: string;
	ordinal: number;
	intent: "fallback" | "script_generate";
	/** A contiguous slice of the user's message. */
	message: string;
}

type Batch = { kind: "batch"; tasks: PiProjectTask[] } | { kind: "clarify"; text: string };

const connector = /^(?:[\s，,。；;！!？?：:]|请|麻烦|先|再|然后|接着|随后|最后|另外|顺便|并且?|和|及|依次|分别|按(?:照)?顺序(?:处理|执行)?)*$/u;
const dependency = /等(?:待)?[^，。；;\n]{0,30}(?:做完|完成|生成|保存|成功|选定|确认)|(?:做完|完成|生成|保存|导出|成功|选定|确认)(?:后|以后|之后)|如果|假如|同上|(?:上一项|前一项|前一个项目)(?:的|结果)|(?:沿用|复用|采用|根据|照着|基于)[^，。；;\n]{0,20}(?:另一|上一个|前一个|上一项|前一项)|同时|一起/u;
const copyMarker = /(?:现成文案|原文案|文案内容|文案|广告词|口播稿)\s*(?:(?:是|为|如下|是这么写的)?\s*[：:]|(?:如下|是|为)[ \t]*\r?\n)\s*/u;
const quotedCopy = /^(?:「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*")/u;
const attachmentMarker = /(?:^|\n)【附带脚本原文 · [^\n】]+】\r?\n/u;
const quote = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"|‘[^’]*’/gu;
const readRequest = /查(?:询|看|找)?|看一下|看看|核对|读取|了解|用了哪|用的是哪|原片(?:来源|时码)|什么素材|什么版本|当前版本|(?:能否|可以|能不能)导出/u;
const nestedAction = /(?:顺便|另外|再|并且?|然后|接着)\s*(?:帮我|请|在[^，。；;\n]{1,20})?(?:改|换|删|恢复|生成|制作|做|剪|写入|保存|导出)/u;
const writeRequest = /(?:^|项目(?:里|中|内)?|工程(?:里|中|内)?)\s*(?:(?:请|再|先|帮我|直接)\s*)*(?:修改|调整|替换|删掉|删除|恢复|新增|写入|保存|制作|生成|导出)/u;
const makeVideo = /(?:剪辑|制作|生成|做|剪).{0,48}(?:广告|视频|初剪|粗剪|成片|宣传片)|(?:做|剪|生成|出)(?:一|这|那|新)版/u;

function mentions(instruction: string, projects: ProjectChoice[]) {
	const candidates = namedProjects(instruction, projects);
	const escape = (name: string) => name.trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*");
	const matches = projects.flatMap((project) => {
		if (!project.name.trim()) return [];
		const name = escape(project.name);
		const trailing = "(?![A-Za-z0-9_])";
		const explicit = /(?:项目|工程)/u.test(project.name)
			? name + trailing
			: `(?:(?:项目|工程)\\s*${name}${trailing}|${name}\\s*(?:项目|工程))`;
		const leading = `(?:^|[,，、;；]|(?:查(?:询|看|找)?|核对|读取|查看|在|给|为|对|把|将|从)\\s*)[「『“"]?(${name})[」』”"]?(?=\\s*(?:的|里|中|内|查询|查找|查看|读取|生成|制作|剪辑|对照))`;
		const named = new RegExp(`(?:${explicit}|${leading})`, "gu");
		const hits = [...instruction.matchAll(named)];
		return hits.map((hit) => ({ project, start: hit.index, end: hit.index + hit[0].length, exact: /(?:项目|工程)/u.test(project.name) }));
	});
	// Exact catalog labels take precedence over an alias for the same occurrence.
	const scoped = matches.filter((hit) => !matches.some((other) => other.project.id !== hit.project.id &&
		other.start <= hit.start && other.end >= hit.end &&
		(other.start < hit.start || other.end > hit.end || (other.exact && !hit.exact))));
	const selected = scoped.length ? scoped.map(({ project }) => project) : candidates;
	return [...new Map(selected.map((project) => [project.id, project])).values()];
}

function explicitCopy(text: string) {
	const marker = copyMarker.exec(text);
	if (!marker) return undefined;
	const quoted = quotedCopy.exec(text.slice(marker.index + marker[0].length));
	return quoted ? { end: marker.index + marker[0].length + quoted[0].length } : undefined;
}

function attachUnclaimedCopy({ message, start, end, next, intent, last }: {
	message: string; start: number; end: number; next: number; intent: RecognizedIntent["intent"]; last: boolean;
}) {
	const claimed = message.slice(start, end);
	const gap = message.slice(end, next);
	if (connector.test(gap)) {
		if (last && /^[\s，,。；;！!？?]*$/u.test(gap) &&
			productionRequest(claimed).copy !== undefined && !explicitCopy(claimed)) return next;
		return end;
	}
	if (intent !== "script_generate" || productionRequest(claimed).copy !== undefined) return;
	// A quoted manuscript can belong to a preceding task only if its closing
	// delimiter is followed entirely by the connector to the next recognized task.
	if (!/^[\s，,；;。]*(?:(?:现成文案|原文案|文案内容|文案|广告词|口播稿)|【附带脚本原文 · )/u.test(gap)) return;
	const copy = explicitCopy(gap);
	if (copy && connector.test(gap.slice(copy.end))) return end + copy.end;
	if (last && !copy && productionRequest(message.slice(start, next)).copy !== undefined) return next;
}

export function planPiProjectBatch({ message, intents, projects }: {
	message: string;
	intents: readonly RecognizedIntent[];
	projects: ProjectChoice[];
}): Batch | undefined {
	if (intents.length < 2) return;
	// Creating a target and then operating on its returned ID is a separate host flow.
	if (intents[0]?.intent === "project_create") return;
	const entries = intents.map(({ intent, user_request }) => {
		const literal = user_request.trim();
		const start = literal ? message.indexOf(literal) : -1;
		const instruction = productionRequest(literal).instruction;
		return {
			intent, literal, start, end: start + literal.length,
			unique: start >= 0 && message.indexOf(literal, start + 1) < 0,
			instruction, choices: mentions(instruction, projects),
		};
	});
	const tagged = entries.filter(({ choices, instruction }) => choices.length || /(?:项目|工程)/u.test(instruction.replace(quote, "")));
	if (tagged.length < 2) return;

	const clarify = (text: string): Batch => ({ kind: "clarify", text });
	const rewrite = "请按顺序分别写出项目名和要做的事。每项制作的文案请单独用引号标出。";
	const sorted = entries.toSorted((a, b) => a.start - b.start);
	if (sorted.some((entry, index) => !entry.unique || (index > 0 && sorted[index - 1].end > entry.start)) ||
		!connector.test(message.slice(0, sorted[0].start))) return clarify(rewrite);
	if (sorted.some(({ intent }) => intent !== "fallback" && intent !== "script_generate"))
		return clarify("请分开提交项目切换、修改等操作，或分别写出要查询和制作的项目请求。");
	if (sorted.some(({ instruction }) => dependency.test(instruction.replace(quote, ""))))
		return clarify("请确认各项目可以独立处理，并分别写出每个项目所需的输入和操作。");

	const tasks: PiProjectTask[] = [];
	for (const [index, entry] of sorted.entries()) {
		if (entry.choices.length !== 1) return clarify(entry.choices.length
			? `第 ${index + 1} 项对应多个项目，请指定唯一项目。`
			: `请指出第 ${index + 1} 项对应哪个已有项目。`);
		const [project] = entry.choices;
		const last = index === sorted.length - 1;
		const next = sorted[index + 1]?.start ?? message.length;
		const end = attachUnclaimedCopy({ message, start: entry.start, end: entry.end, next, intent: entry.intent, last });
		if (end === undefined) return clarify(rewrite);
		const raw = message.slice(entry.start, end);
		const parsed = productionRequest(raw);
		if (parsed.ambiguousBody !== undefined ||
			(parsed.copy !== undefined && (!last && (!explicitCopy(raw) || attachmentMarker.test(raw)))) ||
			(parsed.copy !== undefined && entry.intent !== "script_generate")) return clarify(rewrite);
		const instruction = parsed.instruction.replace(quote, "");
		if (entry.intent === "fallback") {
			if (!readRequest.test(instruction) || nestedAction.test(instruction) || writeRequest.test(instruction))
				return clarify(`请明确第 ${index + 1} 项要查询的项目数据及范围。`);
		} else if (entry.intent === "script_generate") {
			if (!makeVideo.test(instruction) || !productionIntent(raw, recognizedIntent("script_generate", raw)))
				return clarify(`请确认第 ${index + 1} 项是否要实际制作视频。`);
		} else return clarify(rewrite);
		tasks.push({ projectId: project.id, projectName: project.name, ordinal: index + 1, intent: entry.intent, message: raw });
	}
	if (new Set(tasks.map(({ projectId }) => projectId)).size < 2) return;
	return { kind: "batch", tasks };
}
