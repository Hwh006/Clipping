import { semanticEditRequest } from "./semantic-edit-request";
import type { CopyRange } from "./semantic-cut";

function quantity(raw: string) {
	if (/^\d/u.test(raw)) return Number(raw);
	const digits = "零一二三四五六七八九";
	const [tens, ones] = raw.replace("两", "二").split("十");
	return ones === undefined ? digits.indexOf(tens) :
		(tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0);
}

export function manuscriptDuration(request: string) {
	const match = /(\d+(?:\.\d+)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*秒/u.exec(request);
	return match ? quantity(match[1]) || undefined : undefined;
}

export function manuscriptRevision(request: string) {
	const number = request.match(/(?:稿件|文案|口播稿|原稿|草稿)\s*(?:第\s*)?[Vv]?\s*(\d+)(?:\s*版)?|第\s*(\d+)\s*版(?:稿件|文案|口播稿)/u);
	return number ? Number(number[1] ?? number[2]) : undefined;
}

export function namesManuscript(request: string) {
	return manuscriptRevision(request) !== undefined ||
		/(?:采用|选定|确认|用|按|把|将|根据).{0,22}(?:这段|这版|刚写|刚才|这篇|最新稿|上述|上面|前面|这份|此稿|上版|这条稿)/u.test(request);
}

export function manuscriptEditRange(original: string, message: string): { range: CopyRange; replacement?: string } {
	const quoted = semanticEditRequest(message);
	const literals = message.match(/[「“『"]([^」”』"]+)[」”』"]\s*(?:改成|改为|替换为|换成)\s*[「“『"]([^」”』"]*)[」”』"]/u);
	const quote = literals?.[1] ?? (quoted?.kind === "copy" ? quoted.original :
		message.match(/[「“『"]([^」”』"]+)[」”』"]/u)?.[1]);
	if (quote && (literals || !(message.match(/(?:改成|改为|替换为|换成)\s*[「“『"]/u) && quoted?.kind !== "copy"))) {
		const start = original.indexOf(quote);
		if (start < 0 || original.indexOf(quote, start + 1) >= 0)
			throw new Error("所指原句无法唯一定位，请给出包含上下文的完整原句。");
		return { range: { start, end: start + quote.length }, replacement: literals?.[2] ?? (quoted?.kind === "copy" ? quoted.replacement : undefined) };
	}
	const parts = Array.from(original.matchAll(/[^\r\n。！？!?]+[。！？!?]*/gu));
	const selector = message.match(/第\s*([一二三四五六七八九十]+|\d+)\s*(句|行|段)|开头|结尾|最后一(?:句|行|段)/u);
	if (selector) {
		const items = /行|段/u.test(selector[0]) ? Array.from(original.matchAll(/[^\r\n]+/gu)) : parts;
		const n = selector[1] ? quantity(selector[1]) :
			/结尾|最后/u.test(selector[0]) ? items.length : 1;
		const part = items[n - 1];
		if (!part) throw new Error("原稿中没有指定位置，请核对句号或行号。");
		const remove = /删(?:掉|除)(?:它|最后|第|这句)|(?:句|行|段|结尾|开头)(?:直接)?删(?:掉|除)/u.test(message) &&
			!/(?:不要|别|不必|不能|不可|无需|不用)[^，。；]{0,4}删/u.test(message);
		const replacement = remove ? "" : message.match(/(?:改成|改为|替换为|换成)\s*[「“『"]([^」”』"]*)[」”』"]/u)?.[1];
		return { range: { start: part.index!, end: part.index! + part[0].length }, replacement };
	}
	if (!/只|局部|这句|那句|这段|某段|第.{1,5}[句段行]|一处/u.test(message) && /全文|整[篇稿段]|把(?:刚才|上一版)的?口播(?:稿)?缩短|(?:润色|精简|改写|优化|修改|调整)(?:一下)?(?:这(?:份|篇|个))?(?:原稿|文案|口播稿)/u.test(message))
		return { range: { start: 0, end: original.length } };
	throw new Error("请引用要改的原句，或指定第几句、哪一行及修改要求。");
}
