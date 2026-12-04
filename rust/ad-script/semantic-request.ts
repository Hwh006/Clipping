import { asksCopyOptimization } from "./copy";
import { productionRequest } from "./production-request";

const narrationSource =
	"(?:(?:时间线(?:上|里)?|项目(?:中|里)?|当前|选中|现有|已有|原有|原来|这条)的?)*(?:配音|口播音轨)";
const useNarration = new RegExp(
	`(?:沿用|保留|使用|复用|用)${narrationSource}|(?:已|现)有(?:一条|一段)?(?:配音|口播音轨)`,
	"u",
);
const skipNarration = new RegExp(
	`(?:不要|别|无需)(?:沿用|保留|使用|复用|用)?${narrationSource}|(?:没有|无|不(?:沿用|保留|使用|复用|用))${narrationSource}`,
	"u",
);

export function requestsExistingNarration(instruction: string) {
	const text = instruction.replace(
		/「[^」]*」|“[^”]*”|『[^』]*』|"[^"\n]*"/gu,
		"…",
	);
	return !skipNarration.test(text) && useNarration.test(text);
}

/** Only surrounding user instructions can authorize generation, never the manuscript itself. */
export function requestsSemanticCutInstruction(instruction: string, sourceMessage?: string): boolean {
	if (sourceMessage !== undefined && !requestsSemanticCutInstruction(productionRequest(sourceMessage).instruction)) return false;
	const text = instruction
		.replace(/「[^」]*」|“[^”]*”|『[^』]*』|‘[^’]*’|"[^"\n]*"/gu, "…")
		.trim();
	if (
		/怎么|怎样|如何|为什么|能否|能不能|可不可以|如果|假如|(?:不要|不用|无需|暂不|(?<!分)别)(?:生成|制作|剪|做|保存|写入|入轨)|只(?:看方案|预览)|[？?]/u.test(
			text,
		) ||
		/^(?:请|帮我|先|麻烦)*(?:解释|讨论|举例|示范|只看|只想了解)/u.test(text)
	)
		return false;
	const fromCopy = /(?:用|按|按照|根据|基于|采用).{0,22}(?:文案|采用稿|原稿|口播稿).{0,24}(?:生成|制作|剪|做).{0,14}(?:短?视频|初剪|粗剪|成片|广告片|宣传片)/u;
	const shortCut = /^(?:请|帮我|麻烦|现在|直接|就)*(?:用|按|按照|根据).{0,16}(?:文案|采用稿|原稿|口播稿)(?:来)?(?:剪|做)一下(?:吧)?[。！!]?$/u;
	const video = /^(?:那就|请|帮我|麻烦|我想|我要|现在|直接|开始|继续|再|另)*(?:生成|制作|剪辑|剪|做)(?:(?:一条|一个|一支|个|条|新的?|\d+秒的?))*?(?:广告视频|广告片|广告|短视频|视频|初剪|粗剪|成片|宣传片)(?=$|[\s，,。；;！!])/u;
	const productVideo = /^(?:那就|请|帮我|麻烦|我想|我要|现在|直接|开始|继续|再|另)*(?:生成|制作|拍摄|剪辑|拍|剪|做)(?:一条|一个|一支|个|条)?[^，,。；;！!\n]{2,48}的(?:广告视频|广告片|广告|短视频|视频|宣传片)(?=$|[\s，,。；;！!])/u;
	if (fromCopy.test(text) || shortCut.test(text) || video.test(text) || productVideo.test(text)) return true;
	// A scoped rewrite can insert the project and manuscript between the original verb and object.
	// Require both a direct instruction in the source and an explicit make-and-save clause for this child.
	return Boolean(sourceMessage &&
		/(?:^|[，,。；;])\s*(?:请)?直接[^，,。；;？?]{0,40}(?:制作|生成|剪辑)[^，,。；;？?]{0,15}(?:视频|成片)(?:并|并且)(?:分别)?保存[。！!]?$/u.test(text));
}

export function semanticCutRequest(message: string) {
	const parsed = productionRequest(message);
	if (parsed.copy !== undefined)
		return {
			...parsed,
			generate: requestsSemanticCutInstruction(parsed.instruction),
		};
	const lastBreak = message.lastIndexOf("\n");
	const tail = message.slice(lastBreak + 1);
	if (lastBreak >= 0 && requestsSemanticCutInstruction(tail)) {
		return {
			instruction: tail,
			copy: message.slice(0, message[lastBreak - 1] === "\r" ? lastBreak - 1 : lastBreak),
			generate: true,
		};
	}
	return {
		...parsed,
		generate: requestsSemanticCutInstruction(parsed.instruction),
	};
}

export function preserveSuppliedManuscript(executionText: string, source: string) {
	const { copy } = semanticCutRequest(source);
	if (copy === undefined) return executionText;
	const parsed = semanticCutRequest(executionText);
	if (parsed.copy === copy) return executionText;
	return parsed.instruction.trimEnd() + "\n【附带脚本原文 · 本轮提交】\n" + copy;
}

/** Drafting alone never authorizes the video generation stage. */
export function semanticDraftIntent(instruction: string) {
	const words = instruction.replace(/[「『“][^」』”]*[」』”]/gu, "…");
	if (/^(?:如果|怎么|如何|能不能|是否)/u.test(words) ||
		/(?:别|不要|不用|无需|先不)\s*(?:帮我)?(?:写|拟写|起草|撰写|优化)/u.test(words))
		return;
	const delegated = asksCopyOptimization(words) ||
		/(?:写|拟写|起草|撰写|拟)(?:一(?:条|段|份|篇)|个)?[^，,。；;\n]{0,18}(?:文案|口播(?:稿)?)/u.test(words);
	if (!delegated) return;
	const cuts = words.split(/[，,。；;]|再|然后|接着|并且?/u).some((clause) => requestsSemanticCutInstruction(clause));
	return cuts || /(?:并|再|然后|接着)(?:直接|继续)?(?:就)?(?:剪|生成|制作)(?:出来|成片|视频|广告)?[。！!]?$/u.test(words)
		? "draft-and-cut" : "draft-only";
}
