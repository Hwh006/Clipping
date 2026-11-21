import type { AdShot } from "./types";

export interface CopyRequest {
	mode: "optimize" | "compose";
	original: string;
	retain: string[];
	goal: string;
	targetSeconds?: number;
}
export interface AdoptedCopy {
	text: string;
	source: "user" | CopyRequest["mode"];
	retain: string[];
}

export function copyFromMessage(message: string) {
	const quoted = message.match(
		/(?:现成文案|原文案|文案|广告词|口播稿)\s*(?:为|是|[：:])?\s*[「『“"]([^」』”"]+)[」』”"]/,
	);
	const plain = message.match(
		/(?:现成文案|原文案|文案|广告词|口播稿)\s*[：:]\s*([\s\S]+?)(?=[；;\n](?:必须|请保留|原样保留|目标时长|请优化)|$)/,
	);
	return quoted?.[1] ?? plain?.[1]?.trim();
}
export function retainedLines(message: string) {
	return [
		...message.matchAll(
			/(?:必须|请)?(?:原样|逐字)?保留(?:原句|句子|这句)?\s*[：:]?\s*[「『“"]([^」』”"]+)[」』”"]/g,
		),
	].map((m) => m[1]);
}
export function asksCopyOptimization(message: string) {
	return (
		!/(?:不要|无需|不用|禁止)\s*(?:优化|润色|改写|精简)/.test(message) &&
		/(?:优化|润色|改写|精简)(?:一下)?(?:文案|原文|这段|口播)|(?:文案|原文)(?:请|需要)?(?:优化|润色|改写|精简)/.test(
			message,
		)
	);
}
export function declinedCopy(message: string) {
	return /(?:没有|暂无|不给|无现成|没准备|没有现成|不用提供)(?:.{0,4})(?:文案|原稿|脚本)|(?:直接|请|帮我|你来)(?:拟写|起草文案|写文案)|^(?:没有|暂无)[。！! ]*$/.test(
		message,
	);
}
export const copySchema = {
	type: "object",
	additionalProperties: false,
	required: ["text"],
	properties: { text: { type: "string" } },
};
export function copyPrompt(input: CopyRequest, observations: string[]) {
	return (
		"按以下 JSON 的主旨及已知事实" +
		(input.mode === "optimize"
			? "精简原文并合并重复卖点"
			: "拟一份可采用的广告文案") +
		"。具体的演示对象、动作和结果须来自用户原文或本次试查的可见记录。记录为空时只写已给定的卖点。保留句逐字保留，约每秒五个中文字，不得添加未给定的价格、品牌或功效。返回 text。\n" +
		JSON.stringify({ ...input, observations })
	);
}
export function checkedCopy(value: unknown, input: CopyRequest): AdoptedCopy {
	const text = (value as { text?: unknown } | null)?.text;
	if (
		typeof text !== "string" ||
		!text.trim() ||
		text.length > 20000 ||
		input.retain.some((v) => !text.includes(v))
	)
		throw new Error("采用稿缺少指定保留句或内容无效，请重新起草。");
	const evidence = [input.goal, input.original, ...input.retain].join("\n");
	const facts =
		text.match(/(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:元|折|%))/g) || [];
	if (facts.some((fact) => !evidence.includes(fact)))
		throw new Error("采用稿含未获核实的数值卖点。");
	return { text, source: input.mode, retain: input.retain };
}
export function copyLocal(input: CopyRequest) {
	const source = input.mode === "optimize" ? input.original : input.goal;
	const clauses = source.match(/[^。！？；;\n]+[。！？；;\n]?/g) ?? [];
	const seen = new Set<string>();
	const text = clauses
		.filter((line) => {
			const key = line.replace(/[\s\p{P}]/gu, "");
			if (!key || seen.has(key)) return false;
			seen.add(key);
			return true;
		})
		.join("");
	return checkedCopy(
		{
			text: [text, ...input.retain.filter((line) => !text.includes(line))].join(
				"\n",
			),
		},
		input,
	);
}

export function planCopy(
	shots: AdShot[],
	adopted: AdoptedCopy,
	targetSeconds?: number,
) {
	if (!shots.length || !adopted.text) throw new Error("文案或分镜为空。");
	// Keep punctuation and whitespace so concatenating the assigned lines reproduces the adopted manuscript.
	const clauses = adopted.text.match(
		/[^。！？；;\n]*[。！？；;\n]+|[^。！？；;\n]+$/g,
	) ?? [adopted.text];
	const lines = shots.map(() => "");
	clauses.forEach((line, i) => {
		lines[Math.min(i, lines.length - 1)] += line;
	});
	const planned = shots.map((shot, i) => {
		const line = lines[i];
		if (!line)
			return {
				...shot,
				voiceover: "",
				timingBasis: "画面：" + (shot.action || shot.visual),
			};
		const count = Array.from(line.replace(/[\s\p{P}\p{S}]/gu, "")).length;
		return {
			...shot,
			voiceover: line,
			transition: 0,
			duration: Math.max(0.2, count / 5),
			timingBasis: "采用文案 " + count + " 字",
		};
	});
	const seconds =
		Math.round(planned.reduce((sum, shot) => sum + shot.duration, 0) * 100) /
		100;
	const difference =
		targetSeconds === undefined
			? 0
			: Math.round((seconds - targetSeconds) * 100) / 100;
	return {
		shots: planned,
		adoptedCopy: adopted,
		timing: { seconds, targetSeconds, difference },
	};
}
