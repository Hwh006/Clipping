import type { AdShot } from "./types";

export interface TagConflict { tag: string; reason: string }

const exclusiveColors = ["红", "黑", "白", "蓝", "绿", "黄", "银", "金", "粉", "灰", "紫"];
const colorPattern = new RegExp("(" + exclusiveColors.join("|") + ")(?:色|柄|款)", "g");

export function captionTagConflicts(shot: Pick<AdShot, "subtitle" | "tags">): TagConflict[] {
	const conflicts: TagConflict[] = [];
	const caption = shot.subtitle;
	const colors = [...new Set(Array.from(caption.matchAll(colorPattern), (m) => m[1]))];
	for (const tag of shot.tags) {
		const value = tag.split("/").at(-1)?.trim();
		if (!value) continue;
		const forbidden = Array.from(caption.matchAll(/(?:不要|不可|无需|避免|禁止|不需|不用)(?:再|展示|出现|拍摄|使用|拍到|拍|用)*([^、，。；;！!？?\n]+)/g), (m) => m[1].trim());
		const negativeTag = /^(?:没有|不含|无|不展示|避免|禁止)(.{2,})$/.exec(value);
		const tagColors = Array.from(value.matchAll(colorPattern), (m) => m[1]);
		if (forbidden.some((part) => part === value || part.startsWith(value)) ||
			(negativeTag && caption.includes(negativeTag[1]) && !caption.includes(value))) {
			conflicts.push({ tag, reason: "字幕与标签对同一画面的包含要求相反" });
		} else if (colors.length === 1 && tagColors.length === 1 && colors[0] !== tagColors[0] &&
			(/颜色|配色|色款|规格/.test(tag) || /(?:红|黑|白|蓝|绿|黄|银|金|粉|灰|紫)(?:色)?(?:柄|款|手柄)/.test(value)) &&
			!/(?:比较|对比|多款|多色|两种颜色|搭配)/.test(caption)) {
			conflicts.push({ tag, reason: "字幕指定" + colors[0] + "色，标签指定" + tagColors[0] + "色" });
		}
	}
	return conflicts;
}
