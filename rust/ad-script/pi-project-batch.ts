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

type Batch = { kind: "batch"; tasks: PiProjectTask[] };

const connector = /^(?:[\s，,。；;！!？?：:]|请|麻烦|先|再|然后|接着|随后|最后|另外|顺便|并且?|和|及|依次|分别|同时|一起|按(?:照)?顺序(?:处理|执行)?)*$/u;
const dependency = /等(?:待)?[^，。；;\n]{0,30}(?:做完|完成|生成|保存|成功|选定|确认)|(?:做完|完成|生成|保存|导出|成功|选定|确认)(?:后|以后|之后)|如果|假如|同上|(?:上一项|前一项|前一个项目)(?:的|结果)|(?:沿用|复用|采用|根据|照着|基于)[^，。；;\n]{0,20}(?:另一|上一个|前一个|上一项|前一项)/u;
const copyMarker = /(?:现成文案|原文案|文案内容|文案|广告词|口播稿)\s*(?:(?:是|为|如下|是这么写的)?\s*[：:]|(?:如下|是|为)[ \t]*\r?\n)\s*/u;
const quotedCopy = /^(?:「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*")/u;
const attachmentMarker = /(?:^|\n)【附带脚本原文 · [^\n】]+】\r?\n/u;
const quote = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"|‘[^’]*’/gu;
const nestedAction = /(?:顺便|另外|再|并且?|然后|接着)\s*(?:帮我|请|在[^，。；;\n]{1,20})?(?:改|换|删|恢复|生成|制作|做|剪|写入|保存|导出)/u;
const writeRequest = /(?:^|项目(?:里|中|内)?|工程(?:里|中|内)?)\s*(?:(?:请|再|先|帮我|直接)\s*)*(?:修改|调整|替换|删掉|删除|恢复|新增|写入|保存|制作|生成|导出)/u;
const makeVideo = /(?:剪辑|制作|生成|做|剪|出).{0,48}(?:广告|视频|初剪|粗剪|成片|宣传片)|(?:做|剪|生成|出)(?:一|这|那|新)版/u;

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
			instruction, choices: namedProjects(instruction, projects),
		};
	});
	const tagged = entries.filter(({ choices, instruction }) => choices.length || /(?:项目|工程)/u.test(instruction.replace(quote, "")));
	if (tagged.length < 2) return;

	// This fast path only dispatches independent operations with known targets.
	// The project agent receives the original request whenever the batch cannot represent it.
	const sorted = entries.toSorted((a, b) => a.start - b.start);
	if (sorted.some((entry, index) => !entry.unique || (index > 0 && sorted[index - 1].end > entry.start)) ||
		!connector.test(message.slice(0, sorted[0].start))) return;
	if (sorted.some(({ intent }) => intent !== "fallback" && intent !== "script_generate"))
		return;
	if (sorted.some(({ instruction }) => dependency.test(instruction.replace(quote, "")))) return;

	const tasks: PiProjectTask[] = [];
	for (const [index, entry] of sorted.entries()) {
		if (entry.choices.length !== 1) return;
		const [project] = entry.choices;
		const last = index === sorted.length - 1;
		const next = sorted[index + 1]?.start ?? message.length;
		const end = attachUnclaimedCopy({ message, start: entry.start, end: entry.end, next, intent: entry.intent, last });
		if (end === undefined) return;
		const raw = message.slice(entry.start, end);
		const parsed = productionRequest(raw);
		if (parsed.ambiguousBody !== undefined ||
			(parsed.copy !== undefined && (!last && (!explicitCopy(raw) || attachmentMarker.test(raw)))) ||
			(parsed.copy !== undefined && entry.intent !== "script_generate")) return;
		const instruction = parsed.instruction.replace(quote, "");
		if (entry.intent === "fallback") {
			if (nestedAction.test(instruction) || writeRequest.test(instruction)) return;
		} else if (entry.intent === "script_generate") {
			if (!makeVideo.test(instruction) || !productionIntent(raw, recognizedIntent("script_generate", raw))) return;
		} else return;
		tasks.push({ projectId: project.id, projectName: project.name, ordinal: index + 1, intent: entry.intent, message: raw });
	}
	if (new Set(tasks.map(({ projectId }) => projectId)).size < 2) return;
	return { kind: "batch", tasks };
}
