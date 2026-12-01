import type { ChosenRange } from "./types";

export interface DurationConstraint { seconds: number; kind: "maximum" | "minimum" | "exact" }

export function readDurationConstraint(text: string): DurationConstraint | undefined {
	for (const clause of text.split(/[，,；;。\n]/)) {
		const deliverable = /(?:制作|生成|导出|输出|保存|做|剪|改)(?:一条|一支|一个|一版|成|为|条|支|版)?\s*(?:时长为|总长|共)?\s*(\d+(?:\.\d+)?)\s*(秒|分钟)\s*(?:的)?\s*(?:短版|长版|广告片|短片|成片|视频|版本)/u.exec(clause);
		if (deliverable && +deliverable[1] > 0) return {
			kind:"exact", seconds:+deliverable[1] * (deliverable[2] === "分钟" ? 60 : 1),
		};
		const match = /(?:成片(?:总)?时长|视频总时长|硬性时长|总时长|整条视频)(?:要求|限制|务必|必须|严格|控制|保持|为|在|是|[ ：:])*(不(?:能|得|可)?超过|最多|至多|不超|不长于|至少|不能少于|不少于|正好|恰好|等于|固定为)?\s*(\d+(?:\.\d+)?)\s*秒(以内|内|以上)?/.exec(clause);
		if (!match || +match[2] <= 0) continue;
		const [full, word, amount, suffix] = match;
		if (!word && !suffix && !/硬性|必须|严格|务必|限制/.test(full)) continue;
		const kind = suffix === "以上" || /至少|少于/.test(word ?? "") ? "minimum" :
			suffix === "内" || suffix === "以内" || /超|最多|至多|长于/.test(word ?? "") ? "maximum" : "exact";
		return { kind, seconds: +amount };
	}
}

/** Allocate only the unwritten part of an exact delivery. Keep earlier saved timings on resume. */
export function remainingOutputWindows(rows: {id: string; weight: number}[], startSec: number, totalSec: number) {
	const windows = new Map<string, {startSec: number; endSec: number}>();
	const remaining = totalSec - startSec;
	const totalWeight = rows.reduce((sum, row) => sum + row.weight, 0);
	if (remaining <= 0 || !Number.isFinite(totalWeight) || !totalWeight) return windows;
	let cursor = startSec, weight = 0;
	for (const [index, row] of rows.entries()) {
		weight += row.weight;
		const endSec = index === rows.length - 1 ? totalSec : Math.round((startSec + remaining * weight / totalWeight) * 1000) / 1000;
		if (endSec <= cursor) return new Map<string, {startSec: number; endSec: number}>();
		windows.set(row.id, { startSec: cursor, endSec });
		cursor = endSec;
	}
	return windows;
}

export function durationConflict(rows: ReadonlyArray<{ duration: number }>, rule?: DurationConstraint) {
	if (!rule) return;
	const total = rows.reduce((sum, row) => sum + row.duration, 0);
	const diff = total - rule.seconds;
	if ((rule.kind !== "minimum" && diff > 0.00001) || (rule.kind !== "maximum" && diff < -0.00001))
		return "按已选区间和缺片占位，成片为 " + Number(total.toFixed(3)) + " 秒，要求" +
			({ maximum: "至多", minimum: "至少", exact: "恰好" }[rule.kind]) + rule.seconds +
			" 秒。请调整总时长要求，或明确指定可缩短的镜头、原片保留时码和接受省略的阶段。";
}

export function authorizedTrim(text: string) {
	if (!/(?:接受|同意|允许|授权|确认)(?:[^。；\n]{0,60})(?:省略|略去|舍弃|去掉|裁掉|删去)/.test(text) ||
		/(?:不|尚未|还没|未)(?:能|可)?(?:接受|同意|允许|授权|确认)|假如|如果|是否/.test(text)) return;
	const shot = /第\s*([一二三四五六七八九十\d]+)\s*镜/.exec(text)?.[1];
	const omitted = /(?:省略|略去|舍弃|去掉|裁掉|删去)(?:原片的|该镜的|其中的)?\s*[「“"]?([^」”"，,。；;\n]{1,100})/.exec(text)?.[1]?.trim();
	const range = /(?:保留|采用|裁至|裁到)(?:原片|源片|原片时码|区间|片段|从|[：:\s])*?(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-–—到至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/i.exec(text);
	return { shot, omitted, range: range ? [Number(range[1]), Number(range[2])] as const : undefined };
}

export function trimRange(selected: ChosenRange, interval: readonly [number, number]) {
	const [sourceIn, sourceOut] = interval;
	if (!Number.isFinite(sourceIn) || !Number.isFinite(sourceOut) || sourceIn < selected.sourceIn || sourceOut > selected.sourceOut ||
		sourceOut <= sourceIn || (sourceIn === selected.sourceIn && sourceOut === selected.sourceOut))
		throw Error("请指定原已选片段内、确实缩短的连续保留区间。");
	return { ...selected, sourceIn, sourceOut };
}
