import { productionRequest } from "./production-request";
import { musicVolumeRequest, type MusicVolumeRequest } from "./music-volume";

export type SemanticLocation = {
	query?: string;
	atSec?: number;
	segmentNumber?: number;
};

export type SemanticUndoFilter = "picture" | "copy" | "subtitle" | "restore" | "music_volume";

export type SemanticEditRequest =
	| MusicVolumeRequest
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
	| { kind: "undo"; ordinal: number | "last"; filter?: SemanticUndoFilter; operationId?: string; preview: boolean }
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
		/(?:那|这|该|一|某)段|片段|片尾|结尾|(?:只|仅)(?:恢复|还原|改|换|用).{0,12}(?:字幕|镜头|画面|文案)/u.test(action) ||
		(!/(?:整版|整个版本|整[条部]成?片|整片|全片|所有轨道)/u.test(action) &&
		/(?:恢复|还原|改回|换回)(?:成片的?|视频的?|当前的?)?(?:字幕|镜头|画面|文案|配音|原稿)|(?:字幕|文案|镜头|画面|配音|原稿)(?:都|先|请)?(?:恢复|还原|改回|换回)/u.test(action));
}

/** The Agent supplies the snapshot refs. Reject a whole-snapshot write when the instruction
 * names a narrower edit or identifies a different source version. */
export function versionRestoreConflict(instruction: string, sourceVersion: number, currentVersion: number,
	options: { mode?: "apply" | "propose" | "preview"; confirming?: boolean; message?: string; delegated?: boolean } = {}) {
	const clean = (message: string) => productionRequest(message).instruction.replace(quote, "…");
	const text = clean(instruction);
	const whole = options.message ? clean(options.message) : text;
	const stated = semanticEditRequest(text);
	const action = text.split(/(?:的话[，,]?|[，,]\s*(?:就|才|则|那么)|(?:如果|只有|假如|要是|仅当)[^，,。；;]*?(?:就|才|则))/u).at(-1) ?? text;
	const field = "(?:字幕|文案|原稿|配音|旁白|音[轨频]|画面|镜头|转场|背景|画布|帧率|时长|剪点|其[余他它]|剩余|第.{1,3}段)";
	const keep = "(?:保留|保持|维持|不要(?:改|动|换)|别(?:改|动|换)|不(?:改|动|变|换)|照旧|不碰)";
	if (new RegExp(keep + "(?:(?:当前|现在|现有|这版|原来)的?|原样|全部|所有|住|其他|其余|的|\\s)*" + field + "|" +
		field + "[^，,。；;？！?!\\n]{0,9}" + keep, "u").test(whole))
		return "用户限定了须保留的内容。整版恢复会应用历史快照，请使用与委托一致的局部操作。";
	if (hasPartialRestoreTarget(action) || (stated && stated.kind !== "restore"))
		return "本步骤限定了局部对象，请按对应段落和字段操作。";
	const mode = options.mode ?? "apply";
	const preview = /预览|模拟|(?:只|仅|先)(?:想|给我|让我|要|请)?(?:看|展示|给|出|列|讨论)[^。；;\n]{0,30}(?:方案|效果|影响)|(?:等|待)我(?:先)?确认/u.test(whole);
	const restore = /恢复|还原|退回|回退|回滚|回到|切回|换回|改回|变回|采用|沿用|套用|照搬|(?:按(?:照)?|照着|以|用)[^，,。；;\n]{0,18}(?:[VvＶｖ]\s*\d+|(?:上一?个?|那一?|历史|旧)版|快照)/u;
	const prohibition = /不要|先别|别|请勿|禁止|暂不|无需|不用|不想|不希望|不打算|不许|不必|不同意|不允许|没(?:有)?(?:授权|允许|让|要求)|取消|停止/u;
	const denied = whole.split(/[，,。；;\n]/u).some(clause => {
		const negative = prohibition.exec(clause);
		if (!negative) return false;
		const blockedAction = clause.slice(negative.index);
		return restore.test(blockedAction) || /确认|同意|批准|执行|应用|保存|写入/u.test(blockedAction);
	});
	if ((mode === "apply" && preview) || (denied && !(preview && mode !== "apply")))
		return "本轮没有授权写入整版。仅查看方案时使用 preview，待确认的方案使用 propose。";
	const readOnly = /[？?]|[吗呢]$|是否|能否|该不该|要不要|会不会|可不可以|怎么|怎样|如何|为什么|为何|什么|哪些|有何|告诉我|想知道|回顾|复述|(?:上次|以前|之前|曾经)[^，,。；;]{0,12}恢复(?:过|了|到)|^(?:请|请帮我|帮我|先|只|仅)*(?:查看|查询|比较|对比|解释|说明|介绍|检查|核对|看看|看一下)/u;
	const confirms = /^(?:我|是的|现在|请|就|直接)*(?:可以|确认|同意|批准|执行|应用|照办|按.{0,8}方案(?:执行|恢复|来|做))(?:执行|应用|恢复|整版|该|这个|上次的|方案|吧|了|操作|保存|\s)*$/u;
	const clauses = action.split(/[，,。；;！!\n]|(?:然后|接着|之后再|再把|再将)/u);
	const grantsRestore = clauses.some(part => {
		const clause = part.trim().replace(/^(?:能(?:不能)?|可(?:不可以|以))帮我(.+?)(?:吗|呢)?[？?]?$/u, "请帮我$1");
		return !readOnly.test(clause) && (restore.test(clause) || (options.confirming && confirms.test(clause)));
	});
	if (!grantsRestore && !(preview && mode !== "apply") && (!options.delegated || readOnly.test(action.trim())))
		return "当前原话没有明确委托整版恢复。可继续查询版本，或在用户要求查看影响时提供预览。";
	const versions = [...new Set([...action.matchAll(/[VvＶｖ]\s*(\d+)/gu)].map(match => Number(match[1])))];
	if ((stated?.kind === "restore" && stated.sourceVersion !== sourceVersion) ||
		(versions.length === 1 && versions[0] !== sourceVersion) ||
		(!versions.length && /上一(?:个)?版/u.test(action) && sourceVersion !== currentVersion - 1))
		return "整版恢复所用的历史快照与用户指定的来源版本不符。";
}

function undoRequest(ordinal: number | "last", label: string, preview: boolean): Extract<SemanticEditRequest, {kind:"undo"}> | undefined {
	let filter: SemanticUndoFilter | undefined;
	if (label === "换片" || label === "补片") filter = "picture";
	else if (label === "改字幕") filter = "subtitle";
	else if (/^(?:调整)?(?:背景音乐|配乐|BGM)(?:音量)?(?:调整)?$/iu.test(label)) filter = "music_volume";
	else if (label === "改稿") filter = "copy";
	else if (/^(?:(?:整版|版本)(?:恢复|还原|回滚|回退)|(?:恢复|还原|回滚|回退)(?:整版|版本))(?:操作)?$/u.test(label)) filter = "restore";
	else if (!["", "修改", "调整", "操作"].includes(label)) return;
	return { kind:"undo", ordinal, ...(filter && {filter}), preview };
}

export function semanticEditRequest(
	message: string,
): SemanticEditRequest | undefined {
	const source = message.trim().replace(/[。！!]+$/u, "");
	const volume = musicVolumeRequest(source);
	if (volume) return volume;
	const previous = /^(?:请)?(?:不要|撤销|撤回|回退)(?:刚才|上)(?:的)?(?:那|这|一)?次(?:的)?(.+)$/u.exec(source);
	const lastEdit = previous && undoRequest("last", previous[1], false);
	if (lastEdit) return lastEdit;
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
	const undo = /^(?:撤销|撤回|撤消|回退)(?:这(?:个|条)视频的)?(?:第\s*([1-9]\d*|[一二三四五六七八九十])\s*次|(上一次|上次|刚才|最近一次|最后一次))(?:的)?(.*)$/u.exec(text);
	const requestedUndo = undo && undoRequest(undo[2] ? "last" : number(undo[1]), undo[3], preview);
	if (requestedUndo) return requestedUndo;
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
