export type SemanticLocation = {
	query?: string;
	atSec?: number;
	segmentNumber?: number;
};

export type SemanticEditRequest =
	| {
			kind: "replace" | "fill";
			target: SemanticLocation;
			preview: boolean;
			requestedSeconds?: number;
			visual?: string;
	  }
	| {
			kind: "reference";
			target: SemanticLocation;
			source: SemanticLocation;
			sourceVersion: number;
			preview: boolean;
	  }
	| { kind: "undo"; ordinal: number | "last"; filter?: "picture" | "copy" | "subtitle"; operationId?: string; preview: boolean }
	| { kind: "restore"; sourceVersion: number; preview: boolean }
	| { kind: "subtitle"; target: { segmentNumber: number } | { original: string }; replacement: string; preview: boolean }
	| { kind: "copy"; original: string; replacement: string; preview: boolean }
	| { kind: "sources"; target: SemanticLocation; sourceVersion?: number; selector?: "live" | "latest" };

const version = /[VvＶｖ]\s*(\d+)/u;
const quote = /[「『“‘"']([^」』”’"']+)[」』”’"']/gu;
const ordinal = [
	"零",
	"一",
	"二",
	"三",
	"四",
	"五",
	"六",
	"七",
	"八",
	"九",
	"十",
];

export function confirmsSemanticEdit(message: string) {
	return /^(?:请)?(?:确认执行(?:这个|该|刚才的)?(?:方案)?|应用(?:这个|该|刚才的|这版)?方案|确认换片|确认补片)[。！!\s]*$/u.test(
		message.trim(),
	);
}

function number(raw: string): number {
	if (raw === "两") return 2;
	return /\d/u.test(raw) ? Number(raw) : ordinal.indexOf(raw);
}

export function segmentLocation(raw: string): SemanticLocation {
	const time =
		/(?:成片|位置|时间点|第)?\s*(\d+(?:\.\d+)?)\s*(?:秒|s)(?:钟|处|那个)?/iu.exec(
			raw,
		);
	const segment = /第\s*([\d一二三四五六七八九十]+)\s*(?:个)?段/u.exec(raw);
	const atSec = time ? Number(time[1]) : undefined;
	const segmentNumber = segment
		? number(segment[1])
		: /开场|开头/u.test(raw)
			? 1
			: undefined;
	const query = raw
		.replace(time?.[0] ?? "", "")
		.replace(segment?.[0] ?? "", "")
		.replace(
			/^(?:把|将|请|当前|成片|开场|开头|缺失的|缺的|找到|的|处|那里|在)+/u,
			"",
		)
		.replace(
			/(?:这个|那个)?(?:那一段|这一段|那段|这段|的画面|画面|那条|这条|的片段|片段)$/u,
			"",
		)
		.replace(/^[「『“‘"'，,\s]+|[」』”’"'，,\s]+$/gu, "");
	return {
		...(query && query !== "的" ? { query } : {}),
		...(atSec === undefined ? {} : { atSec }),
		...(segmentNumber && segmentNumber > 0 ? { segmentNumber } : {}),
	};
}

function hasPartialRestoreTarget(action: string) {
	const { atSec, segmentNumber } = segmentLocation(action);
	return atSec !== undefined || segmentNumber !== undefined ||
		/(?:那|这|该|一|某)段|片段|片尾|结尾|(?:只|仅)(?:恢复|还原|改|换|用).{0,8}(?:字幕|镜头|画面|文案)/u.test(action);
}

/** The Agent supplies the snapshot refs. Reject a whole-snapshot write when the instruction
 * names a narrower edit or identifies a different source version. */
export function versionRestoreConflict(instruction: string, sourceVersion: number, currentVersion: number) {
	const text = instruction.replace(quote, "…");
	const stated = semanticEditRequest(text);
	const action = text.split(/(?:的话[，,]?|[，,]\s*(?:就|才|则|那么)|(?:如果|只有|假如|要是|仅当)[^，,。；;]*?(?:就|才|则))/u).at(-1) ?? text;
	if (hasPartialRestoreTarget(action) || (stated && stated.kind !== "restore"))
		return "本步骤限定了局部对象，请按对应段落和字段操作。";
	const versions = [...new Set([...action.matchAll(/[VvＶｖ]\s*(\d+)/gu)].map(match => Number(match[1])))];
	if ((stated?.kind === "restore" && stated.sourceVersion !== sourceVersion) ||
		(versions.length === 1 && versions[0] !== sourceVersion) ||
		(!versions.length && /上一(?:个)?版/u.test(action) && sourceVersion !== currentVersion - 1))
		return "整版恢复所用的历史快照与用户指定的来源版本不符。";
}

export function semanticEditRequest(
	message: string,
): SemanticEditRequest | undefined {
	const source = message.trim().replace(/[。！!]+$/u, "");
	const previous = /^(?:请)?(?:不要|撤销|撤回|回退)(?:刚才|上)(?:的)?(?:那|这|一)?次(?:的)?(换片|补片|改字幕|改稿|修改|调整)$/u.exec(source);
	if (previous) return { kind: "undo", ordinal: "last", preview: false,
		...(["换片", "补片"].includes(previous[1]) ? { filter: "picture" as const } :
			previous[1] === "改字幕" ? { filter: "subtitle" as const } :
			previous[1] === "改稿" ? { filter: "copy" as const } : {}) };
	if (
		!source ||
		source.includes("\n") ||
		/(?:假如|如果|示例|举例|引用文案|(?:不要|别|无需|不用|暂不)[^，,。；]{0,24}(?:改|换|补|恢复|回到))/u.test(
			source.replace(quote, "…"),
		)
	)
		return;
	const history = source.match(version);
	const sourceVersion = history ? Number(history[1]) : undefined;
	if (
		sourceVersion !== undefined &&
		(!Number.isSafeInteger(sourceVersion) || sourceVersion < 1)
	)
		return;
	const preview =
		/只看|先看|仅看|先给(?:我)?(?:一个|一下)?(?:换片|修改|调整)?方案|预览(?:方案|换片)|只做方案|不要写入/u.test(
			source.replace(quote, "…"),
		);
	const text = source
		.replace(/^(?:麻烦|请|帮我|先|现在)+/u, "")
		.replace(
			/^(?:只看|仅看|先看|预览)(?:一下)?\s*(?:换片方案|修改方案|换片|方案)?[：:，,\s]*/u,
			"",
		)
		.replace(/[，,\s]*(?:只看方案|先看方案|只做方案|不要写入)$/u, "");
	if (/^(?:怎么看|怎么|怎样|如何|能否|能不能|可不可以|为什么)/u.test(text))
		return;
	const sourceQuery = /^(?:查询|查看|查一下|查|看一下|告诉我|说一下)?\s*(?:这段|这里|当前|最新(?:版|版本)|第.{1,8}段|[VvＶｖ]\s*\d+).{0,40}(?:用了哪|用的哪|用的是哪|画面来源|原片(?:来源|时码)|用了什么原片|的原片(?:[？?。]|$))/u;
	if (sourceQuery.test(text)) {
		const before = text.split(/用了哪|用的哪|用的是哪|画面来源|原片(?:来源|时码)|用了什么原片|的原片/u)[0];
		const readTarget = before.replace(/^(?:查询|查看|查一下|查|看一下|告诉我|说一下)\s*/u, "");
		const view = /^(?:当前)?(?:工作时间线|工作轨道|实时轨道)\s*(?:中|里|的)?\s*/u;
		const latest = /^最新(?:版本|版)\s*(?:中|里|的)?\s*/u;
		const selector = sourceVersion !== undefined ? undefined
			: view.test(readTarget) ? "live"
				: latest.test(readTarget) ? "latest" : undefined;
		return {
			kind: "sources",
			target: segmentLocation(
				readTarget
					.replace(/^\s*[VvＶｖ]\s*\d+\s*(?:中|里|的)?\s*/u, "")
					.replace(view, "")
					.replace(latest, "")
					.trim(),
			),
			sourceVersion,
			...(selector && { selector }),
		};
	}
	if (/[？?]/u.test(text.replace(quote, "…"))) return;
	const undo = /^(?:撤销|撤回|撤消|回退)(?:这(?:个|条)视频的)?(?:第\s*([1-9]\d*|[一二三四五六七八九十])\s*次|(上一次|上次|刚才|最近一次|最后一次))(?:的)?(调整|修改|换片|补片|改字幕|改稿|操作)?$/u.exec(text);
	if (undo) return { kind: "undo", ordinal: undo[2] ? "last" : number(undo[1]), preview,
		...(["换片", "补片"].includes(undo[3]) ? { filter: "picture" as const } :
			undo[3] === "改字幕" ? { filter: "subtitle" as const } : undo[3] === "改稿" ? { filter: "copy" as const } : {}) };
	if (
		sourceVersion && !hasPartialRestoreTarget(text.replace(quote, "…")) &&
		/^(?:回到|恢复到?|还原到?|退回到?|回退到?|用).{0,12}[VvＶｖ]\s*\d+(?:\s*重新生成|的版本|版)?$/u.test(
			text,
		)
	)
		return { kind: "restore", sourceVersion, preview };
	const reference =
		/^(?:把|将)?(.+?)换(?:成|为)\s*[VvＶｖ]\s*\d+\s*(?:的)?(.+)$/u.exec(text);
	if (sourceVersion && reference)
		return {
			kind: "reference",
			target: segmentLocation(reference[1]),
			source: segmentLocation(reference[2]),
			sourceVersion,
			preview,
		};
	const subtitleSegment = /^(?:把|将)?(第\s*[\d一二三四五六七八九十]+\s*段)\s*的?字幕\s*(?:改成|改为|替换成|替换为|换成|换为)\s*(.+)$/u.exec(text);
	if (subtitleSegment) {
		const { segmentNumber } = segmentLocation(subtitleSegment[1]);
		const replacement = subtitleSegment[2].replace(/^[「『“‘"'](.*)[」』”’"']$/u, "$1");
		if (segmentNumber) return { kind: "subtitle", target: { segmentNumber }, replacement, preview };
	}
	const subtitleText = /^(?:把|将)?(?:(?:成片|视频|时间线)(?:中|里)?的?)?字幕(?:里|中的)?\s*[「『“‘"']([^」』”’"']+)[」』”’"']\s*(?:改成|改为|替换成|替换为|换成|换为)\s*[「『“‘"']([^」』”’"']*)[」』”’"']$/u.exec(text);
	if (subtitleText)
		return { kind: "subtitle", target: { original: subtitleText[1] }, replacement: subtitleText[2], preview };
	const copy =
		/^(?:把|将)?(?:(?:(?:成片|视频|时间线)(?:中|里)?的?)?文案(?:里|中的)?\s*)?[「『“‘"']([^」』”’"']+)[」』”’"']\s*(?:改成|改为|替换为|换成)\s*[「『“‘"']([^」』”’"']*)[」』”’"']$/u.exec(
			text,
		);
	if (copy)
		return { kind: "copy", original: copy[1], replacement: copy[2], preview };
	const remove =
		/^(?:从文案(?:中|里))?(?:删掉|删除|去掉)(?:文案(?:里的|中的)?\s*)?[「『“‘"']([^」』”’"']+)[」』”’"']$/u.exec(
			text,
		);
	if (remove)
		return { kind: "copy", original: remove[1], replacement: "", preview };
	const fill =
		/^(?:把|将)?(?:缺的|缺失的|待补的)?(.+?)补(?:回去|上|进去)$|^(?:补上|补回|补齐)(?:缺的|缺失的|待补的)?(.+)$/u.exec(
			text,
		);
	if (fill)
		return { kind: "fill", target: segmentLocation(fill[1] ?? fill[2]), preview };
	const shorter =
		/^(?:把|将)?(.+?)缩(?:短)?到\s*(\d+(?:\.\d+)?|[一二三四五六七八九十两])\s*秒$/u.exec(
			text,
		);
	if (shorter && number(shorter[2]) > 0)
		return {
			kind: "replace",
			target: segmentLocation(shorter[1]),
			requestedSeconds: number(shorter[2]),
			preview,
		};
	// Keep a numbered segment separate from the scene the user wants to see.
	const numberedReplacement = /^(?:把|将)?(第\s*[\d一二三四五六七八九十]+\s*段)(?:的)?(?:视频(?:内容|画面|片段)?|画面|镜头|片段)\s*(?:替换(?:为|成)|换(?:为|成)|改(?:为|成))\s*(?:用)?([^，,。；;！？?]+)$/u.exec(text);
	if (numberedReplacement && !version.test(numberedReplacement[2])) {
		const target = segmentLocation(numberedReplacement[1]);
		const visual = numberedReplacement[2].trim();
		if (target.segmentNumber && visual && visual.length <= 200) {
			return { kind: "replace", target, visual, preview };
		}
	}
	const replace =
		/^(?:把|将)?(.+?)换(?:掉|个画面|另一条|一条|一个画面)$|^(?:换掉|替换|给我换)(.+)$/u.exec(
			text,
		);
	if (replace)
		return {
			kind: "replace",
			target: segmentLocation(replace[1] ?? replace[2]),
			preview,
		};
	if (preview && /换片方案/u.test(source))
		return { kind: "replace", target: {}, preview: true };
}
