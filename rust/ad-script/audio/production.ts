import type { alignNarrationCaptions } from "./alignment";
import type { SemanticCaptionPlan, SemanticTimelineInput } from "../semantic-timeline";
import { countSubtitleCharacters, type SemanticSegment } from "../semantic-cut";

type Placements = ReturnType<typeof alignNarrationCaptions>;
export type ProductionAudioAlignment = NonNullable<SemanticTimelineInput["audioAlignment"]>;

export function requestsNoNarration(text: string) {
	return /(?:无配音|没有配音|不加配音|不要配音|不用配音|无需配音|不使用配音|先不配音|只用原声|仅用原声|跳过配音)/u.test(text);
}

export function asksNarrationRetry(text: string) {
	return /(?:重试|再试|重新生成)(?:一下)?(?:配音|口播)?/u.test(text) && !/(?:别|不要|不用|无需|不想)(?:重试|再试)/u.test(text);
}

export function narrationCredentialNowConfigured(failure: { code?: string; reason: string } | undefined, configured: boolean) {
	return configured && !!failure && (failure.code === "NOT_CONFIGURED" ||
		(!failure.code && failure.reason.includes("请先在 AI 服务设置中配置百炼 API Key")));
}

export function asksNarrationPreference(text: string) {
	return /(?:音色|男(?:声|音)|女(?:声|音)|童声|方言|(?:温柔|沉稳|活泼|甜美|低沉|磁性|清亮|成熟|年轻|沙哑).{0,6}(?:声|配音|口播))/u.test(text) &&
		!/(?:默认音色|默认配音|照原音色)/u.test(text);
}

export function requestsSubtitleRegeneration(text: string) {
	const ask = text.replace(/「[^」]*」|“[^”]*”|"[^"\n]*"/gu, "…");
	if (/怎么|怎样|如何|能不能|是否|如果|[?？]|(?:不要|不用|暂不|先别)重新/u.test(ask)) return false;
	return /(?:根据|用|按照?|基于|以).{0,18}字幕.{0,20}(?:重新|再).{0,8}(?:生成|制作|剪).{0,9}(?:视频|成片|一条)/u.test(ask) ||
		/(?:重新|再).{0,8}(?:生成|制作|剪).{0,9}(?:视频|成片|一条).{0,20}(?:根据|用|按照?|基于|以).{0,18}字幕/u.test(ask);
}

export function regenerationPictureOrdinals(text: string, segmentCount: number): "all" | "ambiguous" | Set<number> {
	if (/(?:全部|所有|整条|整体).{0,8}(?:重新(?:生成|剪辑?|制作)|换|重做)|(?:画面|镜头|片段).{0,8}(?:全|都).{0,8}(?:换|重新(?:生成|剪辑?))|(?:重新(?:生成|制作|剪辑?)|替换|更换).{0,8}(?:全部|所有).{0,8}(?:画面|镜头|片段)/u.test(text)) return "all";
	const digits = "零一二三四五六七八九";
	const ordinal = (value: string) => {
		if (/^\d+$/u.test(value)) return Number(value);
		const chinese = value.replace(/两/gu, "二");
		if (!chinese.includes("十")) return digits.indexOf(chinese);
		const [tens, ones] = chinese.split("十");
		return (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0);
	};
	const ordinals = new Set<number>();
	for (const clause of text.split(/[，,。；;！!\n]/u)) {
		if (/(?:无需|不用|不要|不|别)(?:改|更改|替换|调整|换|重新剪辑?)|(?:原样|不变|沿用|保留)/u.test(clause) &&
			!/(?:只|仅)(?:改|调整|换|替换|重剪)/u.test(clause)) continue;
		if (!/(?:改|调整|替换|更换|换|重剪|重做).{0,16}(?:段|镜头|画面|开头|结尾)|(?:段|镜头|画面|开头|结尾).{0,16}(?:调整|更换|换|重剪|重做)/u.test(clause)) continue;
		const positions = [...clause.matchAll(/第\s*([\d零一二两三四五六七八九十]+)\s*(?:段|镜|个镜头)/gu)].map(match => ordinal(match[1]));
		if (/开头|首段|第一段|第一个镜头/u.test(clause)) positions.push(1);
		if (/最后一(?:段|镜|个镜头)|末段|结尾/u.test(clause)) positions.push(segmentCount);
		if (!positions.length || positions.some(position => position < 1 || position > segmentCount)) return "ambiguous";
		if (positions.length === 2 && /(?:到|至|—|~)/u.test(clause))
			for (let position = Math.min(...positions); position <= Math.max(...positions); position++) ordinals.add(position);
		else positions.forEach(position => ordinals.add(position));
	}
	return ordinals;
}

export function buildProductionAudioAlignment({ captions, segments, placements, durationSec, minimumSeconds }: {
	captions: SemanticCaptionPlan[];
	segments: SemanticSegment[];
	placements: Placements;
	durationSec: number;
	minimumSeconds: number;
}) {
	const byStart = new Map(placements.map(card => [card.range.start, card]));
	const grouped = captions.map(({ segmentId, ranges }) => {
		const cards = ranges.map(range => {
			const card = byStart.get(range.start);
			return card?.range.end === range.end ? card : { range, timing: "pending" as const, timeline: undefined };
		});
		const subtitles = cards.flatMap(({ range, timeline, timing }) =>
			timeline && timing !== "pending" && timeline.endSec - timeline.startSec >= minimumSeconds ? [{ range, timeline, timing }] : []);
		const placed = new Set(subtitles.map(card => card.range.start));
		return { segmentId, subtitles, pendingSubtitles: ranges.filter(range => !placed.has(range.start)) };
	});
	const alignment: ProductionAudioAlignment = [];
	const unplacedSegments: string[] = [];
	let anchor = 0;
	for (let index = 0; index < grouped.length;) {
		const row = grouped[index];
		if (row.subtitles.length) {
			const next = grouped[index + 1]?.subtitles[0]?.timeline.startSec;
			const endSec = index + 1 === grouped.length ? durationSec : next ?? row.subtitles.at(-1)!.timeline.endSec;
			alignment.push({ ...row, timeline: { startSec: anchor, endSec } });
			anchor = endSec;
			index++;
			continue;
		}
		const end = grouped.findIndex((candidate, later) => later > index && candidate.subtitles.length > 0);
		const nextIndex = end < 0 ? grouped.length : end;
		const nextStart = grouped[nextIndex]?.subtitles[0]?.timeline.startSec ?? durationSec;
		const weights = segments.slice(index, nextIndex).map(({ text }) => countSubtitleCharacters(text));
		const total = weights.reduce((sum, value) => sum + value, 0);
		const start = anchor;
		let weight = 0;
		for (let offset = 0; index + offset < nextIndex; offset++) {
			const pending = grouped[index + offset];
			weight += weights[offset];
			const endSec = start + (nextStart - start) * weight / total;
			if (endSec - anchor >= minimumSeconds)
				alignment.push({ ...pending, timeline: { startSec: anchor, endSec } });
			else unplacedSegments.push(pending.segmentId);
			anchor = endSec;
		}
		index = nextIndex;
	}
	return { alignment, unplacedSegments };
}
