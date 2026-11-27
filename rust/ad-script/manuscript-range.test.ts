import { test, expect } from "bun:test";
import { manuscriptEditRange, manuscriptRevision, namesManuscript } from "./manuscript-range";

test("精确引语或行号只授权该段，保留换行及范围外所有字符", () => {
	const text = "第一句。\r\n 第二句！\r\n第三句。";
	const replace = (message: string) => {
		const { range, replacement } = manuscriptEditRange(text, message);
		return text.slice(0, range.start) + replacement + text.slice(range.end);
	};
	expect(replace("把文案里的「第二句」改成「易于收纳」")).toBe("第一句。\r\n 易于收纳！\r\n第三句。");
	expect(replace("把文案第二行改为「结束」")).toBe("第一句。\r\n结束\r\n第三句。");
	expect(() => manuscriptEditRange("重复。重复。", "文案里「重复」改为「其他」")).toThrow();
	expect(() => manuscriptEditRange(text, "只改那句")).toThrow();
	expect(manuscriptRevision("采用文案 V2")).toBe(2);
	expect(namesManuscript("把刚写的这段剪成视频")).toBe(true);
	expect(namesManuscript("做个广告")).toBe(false);
});
