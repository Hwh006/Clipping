import { productionRequest } from "./production-request";

/** Only surrounding user instructions can authorize generation, never the manuscript itself. */
export function requestsSemanticCutInstruction(instruction: string): boolean {
	const text = instruction
		.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"\n]*"/gu, "…")
		.trim();
	if (
		/怎么|怎样|如何|为什么|能否|能不能|可不可以|如果|假如|(?:不要|不用|无需|暂不|别)(?:生成|制作|剪|做)|只看方案|[？?]/u.test(
			text,
		) ||
		/^(?:请|帮我|先|麻烦)*(?:解释|讨论|举例|示范|只看|只想了解)/u.test(text)
	)
		return false;
	return /(?:用|按|根据|基于|采用).{0,22}(?:文案|采用稿|原稿|口播稿).{0,24}(?:生成|制作|剪|做).{0,14}(?:短?视频|初剪|粗剪|成片)|(?:直接|开始|继续)(?:生成|制作|剪)(?:视频|初剪|粗剪|成片)/u.test(
		text,
	);
}

export function semanticCutRequest(message: string) {
	const parsed = productionRequest(message);
	if (parsed.copy !== undefined)
		return {
			...parsed,
			generate: requestsSemanticCutInstruction(parsed.instruction),
		};
	const lines = message.split(/\r?\n/);
	const tail = lines.at(-1) ?? "";
	if (lines.length > 2 && requestsSemanticCutInstruction(tail)) {
		return {
			instruction: tail,
			copy: lines.slice(0, -1).join(message.includes("\r\n") ? "\r\n" : "\n"),
			generate: true,
		};
	}
	return {
		...parsed,
		generate: requestsSemanticCutInstruction(parsed.instruction),
	};
}
