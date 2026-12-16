import { mentionedShot } from "./chat";

export interface VisualDispatchCondition {
	source: string;
	visual: string;
	shotNumber: number;
	editMessage: string;
	keepsOriginal: boolean;
}

const shot = "第\\s*(?:[1-9]\\d{0,2}|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\\s*(?:个)?镜(?:头)?";
const visualPhrase = "[\\p{L}\\p{N}\\t ]{1,60}?(?:特写|近景|画面|镜头|片段)";
const visualEdit = new RegExp(
	"^(?:(?:请|帮我|麻烦|如果|若|要是|先)\\s*)*(?:找到|查到|搜到)\\s*" +
	"(?<visual>" + visualPhrase + ")\\s*(?:[，,]\\s*)?(?:就|才|再)\\s*" +
	"(?:(?:把|将)\\s*(?<targetFirst>" + shot + ")\\s*(?:换掉|替换掉|换成它)|" +
		"(?:换掉|替换掉?|换)\\s*(?<targetLast>" + shot + "))" +
	"(?<backup>\\s*[，,；;。]\\s*(?:找不到|没找到|未找到|没有找到)(?:的话)?\\s*" +
		"(?:(?<missingVisual>" + visualPhrase + ")\\s*[，,]?\\s*)?(?:就|则)?\\s*(?:先)?\\s*" +
		"(?:保留(?:原(?:来的)?|当前|现有的?)?(?:镜头|画面)|保持原样|不换|不修改))?\\s*[。！!]?$",
	"u",
);

export function visualDispatchCondition(originalQuery: string): VisualDispatchCondition | undefined {
	const match = visualEdit.exec(originalQuery.trim())?.groups;
	if (!match) return;
	const visual = match.visual.trim();
	if (match.missingVisual && match.missingVisual.trim() !== visual) return;
	if (/(?:如果|假如|找到|先别|先看|只看|预览|不应用|不执行|确认|同意|不要|暂不|不用|无需|并且|或者|另外|然后|以及|顺便|再考虑|只找|只查)/u.test(visual)) return;
	const shotNumber = mentionedShot(match.targetFirst ?? match.targetLast);
	if (!shotNumber) return;
	return {
		source: originalQuery,
		visual,
		shotNumber,
		editMessage: "把第 " + shotNumber + " 镜换成" + visual,
		keepsOriginal: Boolean(match.backup),
	};
}
