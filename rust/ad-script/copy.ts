import { productionRequest } from "./production-request";
import type { AdShot } from "./types";

export interface CopyRequest {
	mode: "optimize" | "compose";
	original: string;
	retain: string[];
	goal: string;
	primarySellingPoint?: string;
	request?: string;
	targetSeconds?: number;
}
export type CopyLayout = "lines" | "prose";
export interface CopyVisualNeed {
	line: string;
	requirement: string;
	clipId: string;
}
export interface AdoptedCopy {
	text: string;
	source: "user" | CopyRequest["mode"];
	retain: string[];
	visualNeeds?: CopyVisualNeed[];
	/** 分行模式。缺省时按文本自动判断；判断结果写回此字段。 */
	layout?: CopyLayout;
}
/**
 * 分行判定阈值。判定策略改动只动这里，不要在别处散落字面量。
 * 依据 `docs/v0.3/工作文档-资产级索引与选段改造.md` §5.5。
 */
export const LAYOUT_RULES = {
	/** 少于 3 行一律按散文处理。 */
	minLines: 3,
	/** 非空行占比下限，低于此值说明是散文里偶然换行。 */
	minNonEmptyRatio: 0.8,
	/** 每行平均字数上限（口播约 5 字/秒，30 字已是 6 秒）。 */
	maxAverageChars: 30,
} as const;

/** 引出文案的说法：冒号写法（文案：/文案是：/文案如下：）与换行写法（文案是\n…）都算。 */
const COPY_MARKER = "(?:现成文案|原文案|文案内容|文案|广告词|口播稿)";
const COPY_STOP = "(?=[；;\\n](?:必须|请保留|原样保留|目标时长|请优化)|$)";
export function copyFromMessage(message: string) {
	const quoted = message.match(
		new RegExp(COPY_MARKER + "\\s*(?:为|是|[：:])?\\s*[「『“\"]([^」』”\"]+)[」』”\"]"),
	);
	const plain = message.match(
		new RegExp(COPY_MARKER + "\\s*(?:内容)?\\s*(?:是|为|如下|是这么写的)?\\s*[：:]\\s*([\\s\\S]+?)" + COPY_STOP),
	);
	/* 「文案是」后面直接换行、下一行起才是正文：没有冒号也要认，否则只能靠用户再贴一遍。 */
	const cued = message.match(
		new RegExp(COPY_MARKER + "\\s*(?:内容)?\\s*(?:是|为|如下)\\s*\\n([\\s\\S]+?)" + COPY_STOP),
	);
	return productionRequest(message).copy ?? quoted?.[1] ?? plain?.[1]?.trim() ?? cued?.[1]?.trim();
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
	if (/(?:没有|暂无|不给|无现成|没准备|没有现成|不用提供).{0,4}(?:文案|原稿|脚本)|^(?:没有|暂无)[。！! ]*$/.test(message)) return true;
	return !/(?:别|不要|不用|无需|先不)(?:帮我|再)?(?:写|拟写|起草|撰写)/.test(message) &&
		/(?:直接|请|帮我|你来)(?:拟写|起草文案|写文案|(?:写|起草|撰写)(?:一(?:条|段|份|篇)|个)?(?:短视频)?(?:广告)?(?:文案|口播(?:稿)?))/.test(message);
}
export const copySchema = {
	type: "object",
	additionalProperties: false,
	required: ["text", "evidenceGap", "visualNeeds"],
	properties: {
		text: { type: "string" },
		evidenceGap: { type: "string" },
		visualNeeds: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["line", "requirement", "clipId"],
				properties: {
					line: { type: "string" },
					requirement: { type: "string" },
					clipId: { type: "string" },
				},
			},
		},
	},
};
export function copyPrompt(input: CopyRequest, context: {
	product: { name: string; sku: string; sellingPoints: string; skuDescription?: string };
	observations: { clipId: string; sourceName: string; fromSec: number; toSec: number; description: string }[];
}) {
	return "以下 JSON 是本次文案任务的数据。\n" +
		JSON.stringify({ ...input, ...context });
}
export function checkedCopy(
	value: unknown,
	input: CopyRequest,
	context?: { sellingPoints: string; clipIds: string[] },
): AdoptedCopy {
	const result = value as { text?: unknown; evidenceGap?: unknown; visualNeeds?: unknown } | null;
	const text = result?.text;
	if (typeof result?.evidenceGap === "string" && result.evidenceGap.trim()) {
		throw new Error("核心主张的依据待补充。" + result.evidenceGap.trim().slice(0, 500));
	}
	if (
		typeof text !== "string" ||
		!text.trim() ||
		text.length > 20000 ||
		input.retain.some((v) => !text.includes(v))
	)
		throw new Error("采用稿缺少指定保留句或内容无效，请重新起草。");
	if (input.mode === "optimize" && input.request) {
		const originals = input.original.split(/\r?\n/);
		const revised = text.split(/\r?\n/);
		const first = /只(?:改|优化|润色|重写)(?:开头|第一(?:句|行))/.test(input.request);
		const last = /只(?:改|优化|润色|重写)(?:结尾|最后一(?:句|行))/.test(input.request);
		if (originals.length > 1 && (first || last)) {
			const unchanged = first ? originals.slice(1) : originals.slice(0, -1);
			const actual = first ? revised.slice(-unchanged.length) : revised.slice(0, unchanged.length);
			if (JSON.stringify(actual) !== JSON.stringify(unchanged)) throw new Error("改稿超出了本次授权的原文范围。");
		}
	}
	const evidence = [input.goal, input.primarySellingPoint, input.original, ...input.retain, context?.sellingPoints].join("\n");
	const facts =
		text.match(/(?:[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:元|折|%))/g) || [];
	if (facts.some((fact) => !evidence.includes(fact)))
		throw new Error("采用稿含未获核实的数值卖点。");
	const visualNeeds = Array.isArray(result?.visualNeeds)
		? result.visualNeeds
				.filter((need): need is CopyVisualNeed =>
					typeof need?.line === "string" && Boolean(need.line.trim()) &&
					need.line.length <= 1500 && text.includes(need.line) &&
					typeof need.requirement === "string" && Boolean(need.requirement.trim()) &&
					need.requirement.length <= 1500,
				)
				.slice(0, 100)
				.map(({ line, requirement, clipId }) => ({
					line,
					requirement,
					clipId: context?.clipIds.includes(clipId) ? clipId : "",
				}))
		: [];
	return { text, source: input.mode, retain: input.retain, ...(visualNeeds.length ? { visualNeeds } : {}) };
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

/** 按行切分并去掉空行。行内文字保持原样，只去首尾空白。 */
export function copyLines(text: string) {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
}
/** 口播字数：不含空白、标点与符号，与 `planCopy` 的计时口径一致。 */
export function lineChars(line: string) {
	return Array.from(line.replace(/[\s\p{P}\p{S}]/gu, "")).length;
}
export function lineDuration(line: string) {
	return Math.max(0.2, lineChars(line) / 5);
}
function timingBasis(line: string) {
	return "采用文案 " + lineChars(line) + " 字";
}
/**
 * 判断这段文案是「一行一个镜头」还是连续散文。
 * 逐行口播的特征：行数够多、几乎每行有字、单行不会太长、一行不塞多句。
 */
export function detectLayout(text: string): CopyLayout {
	const rows = text.split(/\r?\n/);
	const lines = copyLines(text);
	if (rows.length < LAYOUT_RULES.minLines || lines.length < LAYOUT_RULES.minLines)
		return "prose";
	if (lines.length / rows.length < LAYOUT_RULES.minNonEmptyRatio) return "prose";
	const total = lines.reduce((sum, line) => sum + lineChars(line), 0);
	if (total / lines.length > LAYOUT_RULES.maxAverageChars) return "prose";
	// 行内还有句号、问号等连续段落特征，说明是散文被硬换行，不是逐行口播。
	if (
		lines.some((line) =>
			/[。！？；;]/.test(line.replace(/[。！？；;]+$/, "")),
		)
	)
		return "prose";
	return "lines";
}
const LINE_SECTIONS = ["开场", "卖点演示", "效果展示"];
/**
 * 一行文案生成一个镜头骨架。画面与标签留空，由分镜 Skill 补齐；
 * 本地引擎没有模型可用时用 `visualFromLine` 以口播文本兜底。
 */
export function lineShot(
	line: string,
	scope: { productId: string; skuId: string },
	index: number,
	visual = "",
): AdShot {
	return {
		id: crypto.randomUUID(),
		productId: scope.productId,
		skuId: scope.skuId,
		section: LINE_SECTIONS[Math.min(2, index)],
		duration: lineDuration(line),
		transition: 0,
		visual,
		subject: "",
		action: "",
		shotSize: "近景",
		camera: "固定机位",
		subtitle: line,
		voiceover: line,
		keywords: [],
		tags: [],
		candidateIds: [],
		selectedIds: null,
		gap: "",
		timingBasis: timingBasis(line),
	};
}
export function buildLineShots(
	lines: string[],
	scope: { productId: string; skuId: string },
	{ visualFromLine = false }: { visualFromLine?: boolean } = {},
) {
	return lines.map((line, index) =>
		lineShot(line, scope, index, visualFromLine ? line : ""),
	);
}
/** 只做空白归一与全角半角折叠，不做同义改写：改一个字必须算新行。 */
export function normalizeLine(line: string) {
	return line.normalize("NFKC").replace(/\s+/g, "");
}
function reline(shot: AdShot, line: string): AdShot {
	const duration = lineDuration(line);
	return {
		...shot,
		subtitle: line,
		voiceover: line,
		duration,
		transition: shot.transition >= duration ? 0 : shot.transition,
		timingBasis: timingBasis(line),
	};
}
export interface LineAlignment {
	shots: AdShot[];
	reused: number;
	changed: number;
	added: number;
	removed: number;
}
type LineOp =
	| { kind: "match"; old: number; next: number }
	| { kind: "drop"; old: number }
	| { kind: "add"; next: number };
/**
 * 把既有镜头与新文案按最长公共子序列对齐，供「改文案重跑」使用。
 * 匹配上的镜头保留 ID 与选段；只有旧镜 → 丢弃；只有新行 → 新建骨架；
 * 同一断档内删镜与新增行数量相同 → 视为「改这一行」，保留 ID 并标 `stale`。
 * 不能逐位比对：中间删一行会让其后所有行判成文本变了，等于整篇重跑。
 */
export function alignShots(previous: AdShot[], lines: string[]): LineAlignment {
	const keys = previous.map((shot) => normalizeLine(shot.voiceover));
	const targets = lines.map(normalizeLine);
	const n = keys.length;
	const m = targets.length;
	const common = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
	for (let i = n - 1; i >= 0; i -= 1)
		for (let j = m - 1; j >= 0; j -= 1)
			common[i][j] =
				keys[i] && keys[i] === targets[j]
					? common[i + 1][j + 1] + 1
					: Math.max(common[i + 1][j], common[i][j + 1]);
	const ops: LineOp[] = [];
	let i = 0;
	let j = 0;
	while (i < n || j < m) {
		if (i < n && j < m && keys[i] && keys[i] === targets[j]) {
			ops.push({ kind: "match", old: i, next: j });
			i += 1;
			j += 1;
		} else if (j < m && (i >= n || common[i][j + 1] >= common[i + 1][j])) {
			ops.push({ kind: "add", next: j });
			j += 1;
		} else {
			ops.push({ kind: "drop", old: i });
			i += 1;
		}
	}
	const alignment: LineAlignment = {
		shots: [],
		reused: 0,
		changed: 0,
		added: 0,
		removed: 0,
	};
	let cursor = 0;
	while (cursor < ops.length) {
		const start = ops[cursor];
		if (start.kind === "match") {
			alignment.shots.push(reline(previous[start.old], lines[start.next]));
			alignment.reused += 1;
			cursor += 1;
			continue;
		}
		const drops: number[] = [];
		const adds: number[] = [];
		while (cursor < ops.length && ops[cursor].kind !== "match") {
			const step = ops[cursor];
			cursor += 1;
			if (step.kind === "drop") drops.push(step.old);
			if (step.kind === "add") adds.push(step.next);
		}
		const pairs = drops.length === adds.length ? drops.length : 0;
		for (let p = 0; p < drops.length; p += 1) {
			if (p < pairs) {
				const before = previous[drops[p]];
				const line = lines[adds[p]];
				// 画面若本来就是口播兜底来的，口播变了画面必须跟着变，
				// 否则会拿旧画面对新行重新找片。人工/模型写的画面保持不动。
				const derived = before.visual.trim() === before.voiceover.trim();
				alignment.shots.push({
					...reline(before, line),
					visual: derived ? line : before.visual,
					stale: true,
				});
				alignment.changed += 1;
			} else {
				alignment.removed += 1;
			}
		}
		for (let p = pairs; p < adds.length; p += 1) {
			alignment.shots.push(
				lineShot(lines[adds[p]], previous[0], alignment.shots.length),
			);
			alignment.added += 1;
		}
	}
	return alignment;
}

export function planCopy(
	shots: AdShot[],
	adopted: AdoptedCopy,
	targetSeconds?: number,
) {
	if (!shots.length || !adopted.text) throw new Error("文案或分镜为空。");
	if ((adopted.layout ?? detectLayout(adopted.text)) === "lines")
		return planCopyLines(shots, adopted, targetSeconds);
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
function planCopyLines(
	shots: AdShot[],
	adopted: AdoptedCopy,
	targetSeconds?: number,
) {
	const lines = copyLines(adopted.text);
	if (!lines.length) throw new Error("文案为空。");
	// 行数即镜数：镜头数与行数不一致时按行重建骨架，绝不把溢出行堆到末镜。
	// 走到重建说明上游没给等长骨架，画面暂用行文本兜底，由分镜 Skill 后续覆盖。
	const base =
		shots.length === lines.length
			? shots
			: buildLineShots(lines, shots[0], { visualFromLine: true });
	const planned = base.map((shot, i) => reline(shot, lines[i]));
	const seconds =
		Math.round(planned.reduce((sum, shot) => sum + shot.duration, 0) * 100) /
		100;
	const difference =
		targetSeconds === undefined
			? 0
			: Math.round((seconds - targetSeconds) * 100) / 100;
	return {
		shots: planned,
		adoptedCopy: { ...adopted, layout: "lines" as const },
		timing: { seconds, targetSeconds, difference },
	};
}
