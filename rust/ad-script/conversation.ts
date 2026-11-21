import {
	asksForExplanation,
	fixedChatPlan,
	mentionedShot,
	requestsNewStoryboard,
	requestText,
	statedFocus,
} from "./chat";
import { parseProjectRequests, type ProjectChoice } from "./project-requests";

export type Intent = "script_generate" | "script_adjust" | "fallback";
export interface SlotChoice {
	id: string;
	label: string;
}
export interface WaitingSlot {
	field:
		| "detail"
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
	modelField?: string;
	choices?: SlotChoice[];
}
export function anotherAdvertisement(message: string) {
	const request = requestText(message);
	if (asksForExplanation(request) || /(?:不要|不用|别|无需|如何|怎么)(?:再)?(?:新建|创建)/.test(request))
		return false;
	return /(?:新建|创建)(?:一个|个)?(?:新的?)?(?:广告)?项目|(?:另(?:外)?(?:再)?(?:做|写|剪|起草|制作|新建)?(?:一条|一个|一支|一份)|再(?:做|写|剪|起草|制作)(?:一条|一个|一支)|新(?:的)?(?:一条)?广告项目).{0,24}(?:广告|项目|脚本|分镜)/.test(request);
}
export function nameForNewProject(text: string, bare = false) {
	const given = text.match(
		/(?:项目名(?:称)?|项目叫|项目取名|命名|取名)(?:叫|为|是|用|[：:])?\s*[「“"《]?([^，。；\n」”"》]{1,80})/,
	);
	if (given) return given[1].trim();
	if (bare && !/[？?\n]/.test(text) && text.trim().length <= 80)
		return text
			.trim()
			.replace(/^(?:叫|就叫|取名为)\s*/, "")
			.replace(/^[「“"《]|[」”"》。]$/g, "");
}
export function classifyConversation(message: string): Intent {
	if (asksForExplanation(message)) return "fallback";
	const fixed = fixedChatPlan(message);
	if (fixed && fixed.action !== "amend") return "fallback";
	if (/(?:临时|仅这次|这次).{0,18}(?:SKU|规格|款)/i.test(message))
		return "script_adjust";
	if (
		anotherAdvertisement(message) ||
		requestsNewStoryboard(message) ||
		/(?:整(?:篇|份|稿|条)|全文|全部|整条广告).{0,12}(?:重写|重做|改写|重起草)|(?:重写|重新起草|重起草|重新写).{0,8}(?:整|全|广告|分镜|脚本)|重起草/.test(
			message,
		)
	)
		return "script_generate";
	if (
		fixed?.action === "amend" ||
		/(?:改成|改为|修改|替换|换成|重做|调整|删掉|删除|重排|移到|增加一镜|添加一镜)/.test(
			message,
		)
	)
		return "script_adjust";
	return "fallback";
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
		return (
			/^(?:\s*(?:请|把|将|对|为|在|帮我|给|项目|工程))*\s*$/.test(
				header.slice(0, index),
			) &&
			/^(?:\s|的|项目|工程|第|起草|修改|查询|重写|生成)/.test(
				header.slice(index + name.length),
			)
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
