import {
	asksForExplanation,
	fixedChatPlan,
	mentionedShot,
	requestsNewStoryboard,
	requestText,
	statedFocus,
} from "./chat";
import type { IntentRecognition, RecognizedIntent } from "./intent-recognition";
import type { PiSemanticEditPlan } from "./pi-edit";
import { productionRequest, requestsSeparateVideo } from "./production-request";
import { parseProjectRequests, type ProjectChoice } from "./project-requests";

export type Intent =
	/** 起草一份新分镜，或整篇重写 */
	| "script_generate"
	/** 在现有分镜上定点修改 */
	| "script_adjust"
	/** 新建项目（有副作用，建完要切过去） */
	| "project_create"
	/** 把本对话的作用对象切到另一个已有项目（不改内容） */
	| "project_switch"
	/** 兜底：解释、问答、查素材、导出引导、闲聊 */
	| "fallback";
/**
 * 意图读出来时随身带的东西。意图只回答「这是哪一类事」，维度回答「落在谁身上、缺什么、
 * 剩下什么还没做」—— 少了这一层，下游只能重新拿原文再猜一遍。
 */
export interface IntentFacts {
	/** project_create：要建的名字；取不到就是 undefined，需要追问一次 */
	projectName?: string;
	/** project_switch：命中的已有项目；多于一个时让用户选 */
	projects?: ProjectChoice[];
	/** 同一句里除项目操作之外剩下的需求，如「创建一个15秒的视频」 */
	rest?: string;
}
export interface IntentReading {
	intent: Intent;
	facts: IntentFacts;
}
/** 一个意图的固定维度：怎么认出来、缺什么要追问、命中之后谁接着做、有没有副作用。 */
export interface IntentDimension {
	id: Intent;
	label: string;
	purpose: string;
	/** 判定依据：哪个识别器负责、关键条件是什么 */
	recognizer: string;
	/** 必填维度：缺了就挂 waitingSlot 追问 */
	required: string[];
	/** 可选维度：有就用，没有不拦 */
	optional: string[];
	/** 下游承接：命中之后由谁接着执行 */
	handler: string;
	effect: "read" | "write";
	/** 是否把同句剩余需求交给下一个意图继续做 */
	carriesRest: boolean;
}
export interface SlotChoice {
	id: string;
	label: string;
}
export interface WaitingSlot {
	field:
		| "intent"
		| "detail"
		| "historyShot"
		| "semanticTarget"
		| "multiProject"
		| "storyboard"
		| "projectName"
		| "project"
		| "shot"
		| "sku"
		| "product"
		| "focus"
		| "copy";
	request: string;
	shotChoiceBase?: { taskId: string; revision: number };
	historyChoice?: { taskId: string; revision: number; version: number; source: string; target: string; side: "source" | "target" };
	semanticChoice?: { taskId: string; revision: string; version: number; side: "source" | "target" | "copy"; targetElementId?: string; piEdit?: PiSemanticEditPlan };
	modelField?: string;
	choices?: SlotChoice[];
	intentChoices?: RecognizedIntent[];
	intentRecognition?: IntentRecognition;
}
/** 请求新建项目的动词与「项目」这个名词，两处共用，改一处即可。裸「建」「开」要求后面跟「个」，
 * 否则「公开项目」「建议项目」这类词会被当成新建请求。 */
const NEW_PROJECT_VERB =
	"(?:新建|创建|新开|建(?=个|一个)|开(?=个|一个)|做(?=(?:一个|个)(?:全新的?|新的?)?项目))";
/**
 * 动词和「项目」之间允许夹一段修饰：「新建一个**叫项目2的**项目」。之前要求两词紧挨着，
 * 这种最常见的口语写法就漏了，落到模型手里只会回一句「我无法在对话里新建项目」。
 * 夹层不许跨句（逗号、句号一律截断），最长 16 字，够放名字和「广告/视频」这类限定。
 */
const NEW_PROJECT_GAP = "[^，。；！？\\n]{0,16}?";
const NEW_PROJECT_NOUN = "(?:一个|个)?(?:全新的?|新的?)?" + NEW_PROJECT_GAP + "项目";
export function anotherAdvertisement(message: string) {
	message = productionRequest(message).instruction;
	const request = requestText(message);
	if (asksForExplanation(request) || /(?:不要|不用|别|无需|如何|怎么)(?:再)?(?:新建|创建)/.test(request))
		return false;
	/* requestText 把引号里的字换成占位点，「新建「项目2」」到了这里只剩「新建…」，所以引号写法要看原文。 */
	if (/(?:新建|创建|新开)\s*[「“"《][^」”"》]{1,40}[」”"》]/.test(message)) return true;
	return new RegExp(
		NEW_PROJECT_VERB + NEW_PROJECT_NOUN +
			"|(?:新建|创建|新开)\\s*[「“\\u0022《]" +
			"|(?:另(?:外)?(?:再)?(?:做|写|剪|起草|制作|新建)?(?:一条|一个|一支|一份)|再(?:做|写|剪|起草|制作)(?:一条|一个|一支)|新(?:的)?(?:一条)?广告项目).{0,24}(?:广告|项目|脚本|分镜)",
	).test(request);
}
/** 「并切换」「然后把」这类尾巴不是名字，是下一句动作。 */
const NAME_STOP = /^(?:并|然后|之后|再|把|用|切换|切到|点到|直接|马上|帮我|吧|吗|呢|了|的|[，。；、])/;
const NAME_CALL = /^(?:叫做|叫|名为|命名为|取名为)\s*/;
/**
 * 项目名的四种写法：显式命名（项目名叫 A）、动词后引号（新建「A」）、动词后带称呼（新建项目叫 A），
 * 以及名字直接跟在动词后面（新建项目A、创建项目：A）。最后一种最常见的写法以前取不到名字，
 * 于是「新建项目2」只会被反问一句项目名 —— 这一支就是补它。
 */
export function nameForNewProject(text: string, bare = false) {
	const given = text.match(
		/(?:项目名(?!字)(?:称)?|名称|名字|项目叫|项目取名|命名|取名)(?:叫|为|是|用|[：:])?\s*[「“"《]?([^，。；\n」”"》]{1,80})/,
	);
	if (given) return given[1].trim();
	const quoted = text.match(/(?:新建|创建|新开)\s*[「“"《]([^」”"》]{1,40})[」”"》]/);
	if (quoted) return quoted[1].trim();
	/* 「新建一个叫项目2的项目」：名字夹在动词和「项目」中间，尾随支会先撞上「项目2」里的「项目」，
	   所以这一支必须排在 trailing 前面。 */
	const named = text.match(
		/(?:叫做|叫|名为|名叫|命名为|取名为)\s*[「“"《]?([^，。；\n」”"》]{1,40}?)[」”"》]?\s*的?\s*(?:广告|视频|剪辑)?项目/,
	);
	if (named) {
		const candidate = named[1].trim();
		if (candidate && !NAME_STOP.test(candidate)) return candidate;
	}
	const trailing = text.match(
		new RegExp(NEW_PROJECT_VERB + NEW_PROJECT_NOUN + "\\s*([：:，,、]?)\\s*([^，。；、！？\\n「」“”\\u0022《》]{0,40})"),
	);
	if (trailing) {
		const raw = trailing[2].trim().replace(/^[「“"《]|[」”"》]$/g, "").trim();
		if (raw && raw.length <= 40 && !NAME_STOP.test(raw)) {
			const called = raw.replace(NAME_CALL, "").trim();
			if (called !== raw && called) return called;
			return raw.startsWith("项目") ? raw : "项目" + raw;
		}
	}
	if (bare && !/[？?\n]/.test(text) && text.trim().length <= 80)
		return text
			.trim()
			.replace(/^(?:叫|就叫|取名为)\s*/, "")
			.replace(/^[「“"《]|[」”"》。]$/g, "");
}
/**
 * 把一句话读成「意图 + 维度」。意图只有五类，维度回答三件事：落在哪个项目上、缺什么要追问、
 * 同一句里还剩什么要做。`classifyConversation` 是它的薄封装，只取意图。
 */
export function readIntent(
	message: string,
	projects: ProjectChoice[] = [],
): IntentReading {
	if (asksForExplanation(message)) return { intent: "fallback", facts: {} };
	const { instruction } = productionRequest(message);
	if (anotherAdvertisement(instruction) || requestsSeparateVideo(instruction))
		return {
			intent: "project_create",
			facts: {
				projectName: nameForNewProject(instruction),
				rest: restAfterProject(message, []),
			},
		};
	message = instruction;
	const switching = switchProject(message, projects);
	if (switching.length)
		return {
			intent: "project_switch",
			facts: {
				projects: switching,
				rest: restAfterProject(message, switching.map((p) => p.name)),
			},
		};
	const fixed = fixedChatPlan(message);
	if (fixed && fixed.action !== "amend") return { intent: "fallback", facts: {} };
	if (/(?:临时|仅这次|这次).{0,18}(?:SKU|规格|款)/i.test(message))
		return { intent: "script_adjust", facts: {} };
	if (
		requestsNewStoryboard(message) ||
		/(?:整(?:篇|份|稿|条)|全文|全部|整条广告).{0,12}(?:重写|重做|改写|重起草)|(?:重写|重新起草|重起草|重新写).{0,8}(?:整|全|广告|分镜|脚本)|重起草/.test(
			message,
		)
	)
		return { intent: "script_generate", facts: {} };
	if (
		fixed?.action === "amend" ||
		/(?:改成|改为|修改|替换|换成|重做|调整|删掉|删除|重排|移到|增加一镜|添加一镜)/.test(
			message,
		)
	)
		return { intent: "script_adjust", facts: {} };
	return { intent: "fallback", facts: {} };
}
export function classifyConversation(
	message: string,
	projects: ProjectChoice[] = [],
): Intent {
	return readIntent(message, projects).intent;
}
/**
 * 项目操作之后剩下的需求。丢掉提到项目的那些分句；一句里没有别的分句时，
 * 只有本身带广告/视频/脚本字样才把原句交回去（「再做一个广告」整句就是需求，
 * 而「新建项目2」交回去只会被当成需求瞎起草）。
 */
function restAfterProject(message: string, names: string[]): string | undefined {
	const { instruction, copy, ambiguousBody } = productionRequest(message);
	const clauses = instruction.split(/[，,。；;\n]+/).map((part) => part.trim()).filter(Boolean);
	const kept = clauses.filter((clause) => !names.some((name) => clause.includes(name)) &&
		!anotherAdvertisement(clause) && !/^(?:项目名(?:称)?|名字|名称|命名)(?:为|是|叫|[：:])/.test(clause));
	const video = requestsSeparateVideo(instruction) || /(?:再|另|起草|剪|生成|制作|做|撰写).{0,20}(?:广告|脚本|分镜|视频|短片)/.test(instruction);
	const action = kept.join("，") || (video ? instruction.trim() : "");
	const material = copy !== undefined ? "文案：" + copy : ambiguousBody;
	return [action, material].filter(Boolean).join("\n") || undefined;
}
/** 切换项目的引导词：「切换到项目2」「打开项目2」「在项目2下继续」。 */
const PROJECT_SWITCH_LEAD =
	"(?:切换?到|切到|打开|进入|改用|换成|换到|转到|使用|用|在|针对)";
/** 去掉项目名和「切换/打开」这类引导词后，还剩什么。只剩空串才算是单纯切项目。 */
function leftoverAfterProject(message: string, names: string[]) {
	let rest = message;
	for (const name of names) rest = rest.split(name).join(" ");
	return rest
		.replace(/[「」“”『』"'《》]/g, "")
		.replace(/^(?:请|帮我|麻烦|我们|咱们|直接|先|那就|就|把|将)+/g, "")
		.replace(new RegExp("^(?:" + PROJECT_SWITCH_LEAD + ")"), "")
		.replace(/(?:这个|那个)?(?:项目|工程)/g, "")
		.replace(/(?:吧|了|下|里|中|上|继续|接着|然后|看看|看一下)+$/g, "")
		.replace(/[\s，,。；;！!？?、]+/g, "");
}
/**
 * 单纯的项目切换：句子里认出了已有项目，且去掉项目名和引导词后没有别的动作。
 * 「项目2的分镜改一下」「用项目2来剪这条」都还有实质动作，不算切换 —— 它们的意图是改稿，
 * 项目名只是限定语。
 */
export function switchProject(
	message: string,
	projects: ProjectChoice[],
): ProjectChoice[] {
	const targets = namedProjects(message, projects);
	if (!targets.length) return [];
	return leftoverAfterProject(
		message,
		targets.map((project) => project.name),
	)
		? []
		: targets;
}
export function namedProjects(message: string, projects: ProjectChoice[]) {
	if (parseProjectRequests(message, projects)) return [];
	const header = message.split(/改成|改为|换成|设为|文案[：:]|字幕[：:]/, 1)[0];
	const candidates = projects.filter(({ name }) => {
		if (!name.trim()) return false;
		if (
			header.includes("「" + name + "」") ||
			header.includes("项目" + name) ||
			header.includes(name + "项目")
		)
			return true;
		const index = header.indexOf(name);
		if (index < 0) return false;
		const before = header.slice(0, index);
		const after = header.slice(index + name.length);
		if (
			/^(?:\s*(?:请|把|将|对|为|在|帮我|给|项目|工程))*\s*$/.test(before) &&
			/^(?:\s|的|项目|工程|第|起草|修改|查询|重写|生成)/.test(after)
		)
			return true;
		/* 「打开项目2」「切换到项目2」：引导词在名字前面，名字后面可以什么都没有。 */
		return (
			new RegExp("^(?:请|帮我|麻烦|我们|咱们)?\\s*" + PROJECT_SWITCH_LEAD + "\\s*$").test(
				before,
			) && /^(?:\s|的|下|里|中|上|继续|，|,|。|[」”"]|$)/.test(after)
		);
	});
	const longest = Math.max(0, ...candidates.map((p) => p.name.length));
	return candidates.filter((p) => p.name.length === longest);
}
export function resumesSlot(
	slot: WaitingSlot,
	message: string,
): SlotChoice | true | undefined {
	const text = message.trim();
	const ordinal = text.match(
		/^(?:选择?|用)?第?\s*(\d+)\s*(?:个|项|镜)?[。！!]?$/,
	);
	const options = slot.choices ?? [];
	if (ordinal) return options[Number(ordinal[1]) - 1];
	const label = text
		.replace(/^(?:我选|选用|选择|使用|采用|就用|用|选)\s*/, "")
		.replace(/[。！!]$/, "");
	const exact = options.filter(
		(choice) => choice.label === label || choice.id === label,
	);
	if (exact.length === 1) return exact[0];
	if (
		classifyConversation(message) !== "fallback" ||
		fixedChatPlan(message) ||
		asksForExplanation(message) ||
		/(?:新任务|帮我|查询|找.*素材)/.test(message)
	)
		return;
	if (slot.field === "projectName" && nameForNewProject(text, true))
		return true;
	if (slot.field === "focus" && statedFocus(text)) return true;
	if (
		(slot.field === "copy" || slot.field === "detail") &&
		text &&
		!text.endsWith("？")
	)
		return true;
}
export function quotedShotTargets(
	message: string,
	shots: { id: string; subtitle: string }[],
) {
	if (mentionedShot(message)) return [];
	const old = message.match(
		/(?:字幕(?:是|为)?\s*[「“"]([^」”"]+)[」”"]|[「“"]([^」”"]+)[」”"]\s*(?:的)?(?:那|这)?(?:个|一)?镜)/,
	);
	return old
		? shots.flatMap((shot, i) =>
				shot.subtitle === (old[1] ?? old[2])
					? [{ id: shot.id, label: "第 " + (i + 1) + " 镜" }]
					: [],
			)
		: [];
}

/**
 * 五个意图的维度表。放在这里而不是散在调用点，是为了让「这个意图缺什么、谁接着做、
 * 有没有副作用」有一个可查的单一来源；判定函数改了，这张表要跟着改。
 */
export const intentDimensions: IntentDimension[] = [
	{
		id: "project_create",
		label: "新建项目",
		purpose: "按给出的名字建一个项目，建成后把它设为当前项目",
		recognizer:
			"anotherAdvertisement()：新建/创建/新开/建/开/做 + 16 字内（不跨句）+「项目」",
		required: ["projectName"],
		optional: ["rest", "product", "sku", "focus"],
		handler: "project_create 工具 → open 标签页 + 路由切到新项目；rest 非空时接着起草",
		effect: "write",
		carriesRest: true,
	},
	{
		id: "project_switch",
		label: "切换项目",
		purpose: "把本对话的作用对象切到另一个已有项目，不修改任何内容",
		recognizer:
			"switchProject()：切换/切到/打开/进入/改用/换成/用/在 + 已有项目名，且去掉项目名与引导词后没有别的动作",
		required: ["project"],
		optional: ["rest"],
		handler: "namedProjects → 改 chat.selectedProjectId 与绑定；多个候选时挂 project 槽位追问",
		effect: "read",
		carriesRest: true,
	},
	{
		id: "script_generate",
		label: "视频制作 / 整条重做",
		purpose: "按需求或采用稿开始或续接 V3.2 文案直剪",
		recognizer: "requestsNewStoryboard()、整篇/全部重写类说法（新建项目已归 project_create）",
		required: [],
		optional: ["product", "sku", "focus", "copy", "detail"],
		handler: "核对采用稿、商品和规格，再进入文案分段及查片编排",
		effect: "write",
		carriesRest: false,
	},
	{
		id: "script_adjust",
		label: "局部修改",
		purpose: "在现有分镜上改镜头、字幕、顺序或选段",
		recognizer:
			"fixedChatPlan().action === 'amend'，或改装动词（改成/替换/删除/重排/加一镜/临时换 SKU）",
		required: ["storyboard"],
		optional: ["shot", "sku", "product"],
		handler: "storyboard_amend → timeline_replace_shot / timeline_reorder / timeline_update_subtitle",
		effect: "write",
		carriesRest: false,
	},
	{
		id: "fallback",
		label: "兜底",
		purpose: "解释、问答、查素材、导出引导、闲聊；不写内容",
		recognizer: "以上四类都不命中",
		required: [],
		optional: ["detail", "storyboard", "shot", "project"],
		handler: "fixedChatPlan 的 answer/find/review/export_* 分支，或只读工具回合（5 个只读工具）",
		effect: "read",
		carriesRest: false,
	},
];
export function intentDimension(id: Intent) {
	return intentDimensions.find((dimension) => dimension.id === id)!;
}
