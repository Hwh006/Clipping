import { expect, test } from "bun:test";
import {
	mayContainProjectRequests,
	parseProjectRequests,
	type ProjectChoice,
} from "./project-requests";

const a = { id: "a", name: "A 项目" };
const b = { id: "b", name: "B 项目" };
const projects = [a, b];

function subtitles(message: string, directory: ProjectChoice[] = projects) {
	expect(mayContainProjectRequests(message)).toBe(true);
	const result = parseProjectRequests(message, directory);
	if (result?.kind !== "subtitles")
		throw new Error("expected subtitle requests");
	return result.requests.map(({ candidates, shotNumber, subtitle }) => [
		candidates.map(({ id }) => id),
		shotNumber,
		subtitle,
	]);
}

test("each named project's instruction carries its own literal, ordinal and directory IDs", () => {
	expect(
		subtitles(
			"把 A 项目的第二镜字幕改成用后冲洗，再把 B 项目的第二镜字幕改成擦干收好",
		),
	).toEqual([
		[["a"], 2, "用后冲洗"],
		[["b"], 2, "擦干收好"],
	]);
	expect(
		subtitles("先把 B 的第十二镜字幕改成擦干再把 A 的镜头 2 字幕改成冲水"),
	).toEqual([
		[["b"], 12, "擦干"],
		[["a"], 2, "冲水"],
	]);
	expect(subtitles("A 的第1镜字幕改成甲并把 B 的第2镜字幕改成乙")).toEqual([
		[["a"], 1, "甲"],
		[["b"], 2, "乙"],
	]);
	expect(subtitles("把 A 项目和 B 项目的第二镜字幕改成清洗")).toEqual([
		[["a"], 2, "清洗"],
		[["b"], 2, "清洗"],
	]);
});

test("directory matching retains duplicate, missing and joined Chinese names", () => {
	const duplicate = { id: "c", name: "A 项目" };
	expect(
		subtitles("把 A、B、C 项目的第三镜字幕改为热水冲洗", [b, duplicate, a]),
	).toEqual([
		[["c", "a"], 3, "热水冲洗"],
		[["b"], 3, "热水冲洗"],
		[[], 3, "热水冲洗"],
	]);
	const zh = [
		{ id: "cn1", name: "山和海" },
		{ id: "cn2", name: "秋日样片" },
	];
	expect(subtitles("把山和海与秋日样片的第2个镜头字幕调整为空调", zh)).toEqual([
		[["cn1"], 2, "空调"],
		[["cn2"], 2, "空调"],
	]);
	expect(subtitles("把「山和海」和“秋日样片”的第二镜字幕改为确认", zh)).toEqual(
		[
			[["cn1"], 2, "确认"],
			[["cn2"], 2, "确认"],
		],
	);
});

test("characters that look like address prefixes or suffixes remain part of registered names", () => {
	const named = [
		{ id: "p1", name: "对光" },
		{ id: "p2", name: "山里" },
	];
	expect(subtitles("请把对光和山里的第二镜字幕改成朝阳", named)).toEqual([
		[["p1"], 2, "朝阳"],
		[["p2"], 2, "朝阳"],
	]);
});

test("quote contents preserve literal text and cannot authorize another project", () => {
	const literal = "  B 项目，先看看，别把 A 项目的第三镜字幕改成🔥  ";
	expect(subtitles("把 A 和 B 的第二镜字幕改成「" + literal + "」")).toEqual([
		[["a"], 2, literal],
		[["b"], 2, literal],
	]);
	for (const single of [
		"第二镜字幕改成 A 项目和 B 项目",
		"查找包含「把 A 项目和 B 项目的字幕改成清洗」的素材",
		"把 A 项目的第一镜字幕改成「B 项目的第二镜字幕改成冲水」",
		"把 A 项目的第一镜字幕改成擦干",
	])
		expect(parseProjectRequests(single, projects)).toBeNull();
});

test("does not turn negation, previews, permission questions or partial instructions into writes", () => {
	for (const input of [
		"把 A 和 B 的第二镜字幕改成清洗，先给我看看",
		"把 A 和 B 的第二镜字幕改成清洗，可以吗",
		"别把 A 和 B 的第二镜字幕改成清洗",
		"不要给 A 和 B 的第二镜字幕改成清洗",
		"把 A 和 B 的第二镜字幕改成清洗，先别保存",
		"如果把 A 和 B 的第二镜字幕改成清洗会怎样",
		"举例说明把 A 和 B 的第二镜字幕改成清洗",
		"想知道 A 和 B 的第2镜字幕改成洗净会怎么样",
		"把 A 项目的第二镜字幕改成清洗，同时把 B 项目的第一镜画面换成剪肉",
		"帮我在 A 项目和 B 项目生成初剪",
		"把 A 项目和 B 项目的第二镜字幕改成「未闭合",
		"分别把 A 和 B 的第二镜字幕改成冲水、擦干",
		"把 A 和 B 的第二镜字幕改成清洗并将当前内容另改第三镜字幕改成收好",
	])
		expect(parseProjectRequests(input, projects)?.kind).toBe("clarify");
});

test("a script pasted for drafting and ordinary single-project instructions retain the original route", () => {
	const initial =
		"请按已有脚本起草验收厨房剪刀的广告分镜。\n0–2s 画面：剪辣椒；字幕：剪辣椒\n2–4s 画面：清洁刀片；字幕：旧字幕";
	for (const dir of [[], [a], [a, b]])
		expect(parseProjectRequests(initial, dir)).toBeNull();
	expect(
		parseProjectRequests("请将第二镜字幕改成冲水，然后先给我看看", projects),
	).toBeNull();
});
