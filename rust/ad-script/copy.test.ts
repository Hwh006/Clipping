import { expect, test } from "bun:test";
import {
	alignShots,
	asksCopyOptimization,
	buildLineShots,
	checkedCopy,
	copyFromMessage,
	copyLines,
	copyLocal,
	declinedCopy,
	detectLayout,
	lineChars,
	normalizeLine,
	planCopy,
	retainedLines,
} from "./copy";
import { draftLocal, amendLocal, requestedGoal, requestedSellingPoint } from "./draft";
import { pickClip } from "./search";
import type { DraftInput } from "./types";

const input: DraftInput = {
	query: "剪刀",
	productId: "P",
	skuId: "R",
	existingScript:
		"第1镜：画面：剪肉；字幕：剪肉\n第2镜：画面：洗刀；字幕：冲洗",
	catalog: {
		products: [
			{
				id: "P",
				name: "剪刀",
				skus: [
					{ id: "R", name: "红柄款" },
					{ id: "B", name: "黑柄款" },
				],
			},
		],
		clips: [
			{
				id: "meat",
				productId: "P",
				skuId: "R",
				sourceName: "meat.mp4",
				label: "剪肉",
				sourceIn: 0,
				sourceOut: 8,
				previewUrl: "/preview",
				sourceUrl: "/media",
				tags: ["操作演示/剪肉"],
			},
		],
	},
};
test("采用原文、保留句、优化和缺文案分别识别", () => {
	const text = "剪肉。剪肉。用后冲洗。";
	const request = "文案：「" + text + "」，必须原样保留「用后冲洗。」";
	expect(copyFromMessage(request)).toBe(text);
	expect(retainedLines(request)).toEqual(["用后冲洗。"]);
	expect(asksCopyOptimization(request)).toBe(false);
	expect(asksCopyOptimization(request + "，请优化文案")).toBe(true);
	const spec = {
		mode: "optimize" as const,
		original: text,
		retain: ["用后冲洗。"],
		goal: "剪肉",
		targetSeconds: 4,
	};
	expect(copyLocal(spec).text).toBe("剪肉。用后冲洗。");
	expect(() => checkedCopy({ text: "剪肉。" }, spec)).toThrow("保留句");
	expect(() => checkedCopy({ text: "用后冲洗。只要99元。" }, spec)).toThrow(
		"数值",
	);
	expect(declinedCopy("没有现成文案")).toBe(true);
	expect(declinedCopy("帮我写一段短视频广告口播")).toBe(true);
	expect(declinedCopy("不要帮我写一段短视频广告口播")).toBe(false);
	expect(
		copyLocal({ ...spec, mode: "compose", original: "", retain: [] }).text,
	).toBe("剪肉");
});
test("明确主推卖点优先于商品主题和展示侧重", () => {
	expect(requestedGoal("制作一条关于厨房剪刀的35秒广告，主推磁吸收纳")).toBe("磁吸收纳");
	expect(requestedGoal("展示厨房剪刀的外观，主推磁吸收纳")).toBe("磁吸收纳");
	expect(requestedGoal("做一条关于厨房剪刀的35秒广告")).toBe("厨房剪刀");
	expect(requestedSellingPoint("做一条关于厨房剪刀的35秒广告")).toBeUndefined();
	expect(requestedSellingPoint("展示厨房剪刀的外观，主推卖点：磁吸收纳")).toBe("磁吸收纳");
	expect(requestedSellingPoint("根据商品卖点写口播")).toBeUndefined();
	expect(requestedSellingPoint("不要主推剪鸡，主推是：「磁吸收纳」")).toBe("磁吸收纳");
});
test("20 字时长进入真实选段，无口播镜保留动作依据与总时长差异", () => {
	const original = "一二三四五六七八九十一二三四五六七八九十";
	const draft = draftLocal(input);
	const result = planCopy(
		draft.shots,
		{ text: original, source: "user", retain: [original] },
		10,
	);
	expect(result.shots[0].voiceover).toBe(original);
	expect(result.shots[0].duration).toBe(4);
	expect(result.shots[1].timingBasis).toContain("画面");
	expect(result.timing.difference).toBe(result.timing.seconds - 10);
	const selected = pickClip(
		{ ...result.shots[0], candidateIds: ["meat"] },
		input.catalog,
	);
	expect(selected!.sourceOut - selected!.sourceIn).toBe(4);
});
test("仅改明确镜头的 SKU，其他镜头逐字段保留", () => {
	const shots = draftLocal(input).shots;
	const result = amendLocal({ ...input, shots, query: "把第二镜换成黑柄款" });
	expect(result.shots[0]).toEqual(shots[0]);
	expect(result.shots[1].skuId).toBe("B");
});

const lines = [
	"厨房台面总是乱",
	"剪刀随手一放就找不到",
	"磁吸刀套帮你归位",
	"背面整片磁铁",
	"冰箱侧面一贴就牢",
	"不用打孔不伤墙",
	"三把剪刀各有位置",
	"取用顺手不占台面",
	"刀口朝内更安全",
	"孩子路过也不怕",
	"透明可视一眼看清",
	"窄缝也能塞得下",
	"承重稳固不掉落",
	"拆下即洗不藏污",
	"不锈钢材质耐用",
	"哑光表面不留指纹",
	"收纳完成台面清爽",
	"做饭效率高一截",
	"现在下单送挂钩",
];
const scope = { productId: "P", skuId: "R" };

test("分行识别：19 行是 lines，散文、过短、过长、一行多句都是 prose", () => {
	expect(detectLayout(lines.join("\n"))).toBe("lines");
	expect(detectLayout("剪肉。用后冲洗。摆放整齐。".repeat(20))).toBe("prose");
	expect(detectLayout("第一行\n第二行")).toBe("prose");
	expect(detectLayout("第一行\n\n\n第二行")).toBe("prose");
	const long = ["一", "二", "三"].map((char) => char.repeat(45)).join("\n");
	expect(detectLayout(long)).toBe("prose");
	expect(detectLayout("剪得利落\n一冲就净\n收纳不占地")).toBe("lines");
	// 行尾句号是正常逐行口播，不是散文；一行里塞多句才是散文。
	expect(detectLayout("剪得利落。\n一冲就净。\n收纳不占地。")).toBe("lines");
	expect(
		detectLayout("剪得利落。再来一遍。\n一冲就净。再冲一次。\n收纳不占地。放回原位。"),
	).toBe("prose");
});

test("19 行文案一比一映射：行数即镜数，不再堆到末镜", () => {
	const draft = draftLocal(input);
	const result = planCopy(
		draft.shots,
		{ text: lines.join("\n"), source: "user", retain: [] },
		19,
	);
	expect(result.shots.length).toBe(19);
	result.shots.forEach((shot, index) => {
		expect(shot.voiceover).toBe(lines[index]);
		expect(shot.duration).toBe(Math.max(0.2, lineChars(lines[index]) / 5));
	});
	expect(result.adoptedCopy.layout).toBe("lines");
	expect(result.timing.targetSeconds).toBe(19);
	expect(result.timing.difference).toBe(
		Math.round((result.timing.seconds - 19) * 100) / 100,
	);
	// 空行被跳过：20 行里 1 个空行仍是 19 镜。
	const spaced = [...lines.slice(0, 2), "", ...lines.slice(2)].join("\n");
	expect(
		planCopy(draft.shots, { text: spaced, source: "user", retain: [] }).shots
			.length,
	).toBe(19);
});

test("散文模式保持旧行为：按标点分配，不写 layout", () => {
	const shots = draftLocal(input).shots;
	const result = planCopy(shots, {
		text: "剪肉。用后冲洗。",
		source: "user",
		retain: [],
	});
	expect(result.shots.length).toBe(shots.length);
	expect(result.shots[0].voiceover).toBe("剪肉。");
	expect(result.shots[1].voiceover).toBe("用后冲洗。");
	expect(result.adoptedCopy.layout).toBeUndefined();
});

test("显式 layout 优先于自动判断", () => {
	const shots = draftLocal(input).shots;
	const asLines = planCopy(shots, {
		text: lines.join("\n"),
		source: "user",
		retain: [],
		layout: "lines",
	});
	expect(asLines.shots.length).toBe(19);
	const asProse = planCopy(buildLineShots(lines, scope), {
		text: lines.join("\n"),
		source: "user",
		retain: [],
		layout: "prose",
	});
	expect(asProse.shots.length).toBe(19);
	expect(asProse.shots[0].voiceover.startsWith(lines[0])).toBe(true);
});

function withSelections(shots = buildLineShots(lines, scope)) {
	return shots.map((shot, index) => ({
		...shot,
		candidateIds: ["clip-" + index],
		selectedIds: ["clip-" + index],
	}));
}

test("删中间一行：只少一镜，其后镜头 ID 与选段全部不变", () => {
	const previous = withSelections();
	const next = lines.filter((_, index) => index !== 9);
	const aligned = alignShots(previous, next);
	expect(aligned.shots.length).toBe(18);
	expect(aligned.removed).toBe(1);
	expect(aligned.changed).toBe(0);
	expect(aligned.added).toBe(0);
	for (let i = 0; i < 9; i += 1)
		expect(aligned.shots[i].id).toBe(previous[i].id);
	for (let i = 9; i < 18; i += 1) {
		expect(aligned.shots[i].id).toBe(previous[i + 1].id);
		expect(aligned.shots[i].selectedIds).toEqual(previous[i + 1].selectedIds);
	}
	expect(aligned.shots.some((shot) => shot.stale)).toBe(false);
});

test("改一行：只有该镜 stale，选段保留，口播兜底画面跟着新行改", () => {
	const previous = withSelections(
		buildLineShots(lines, scope, { visualFromLine: true }),
	);
	const next = lines.map((line, index) =>
		index === 6 ? "三把剪刀各有固定位" : line,
	);
	const aligned = alignShots(previous, next);
	expect(aligned.shots.length).toBe(19);
	expect(aligned.changed).toBe(1);
	expect(aligned.added).toBe(0);
	expect(aligned.removed).toBe(0);
	const target = aligned.shots[6];
	expect(target.id).toBe(previous[6].id);
	expect(target.voiceover).toBe("三把剪刀各有固定位");
	// 该镜画面原是口播兜底，口播改了画面一起改，避免按旧画面重新找片。
	expect(target.visual).toBe("三把剪刀各有固定位");
	expect(target.selectedIds).toEqual(previous[6].selectedIds);
	expect(target.stale).toBe(true);
	expect(aligned.shots.filter((shot) => shot.stale).length).toBe(1);
	for (const [index, shot] of aligned.shots.entries())
		if (index !== 6) expect(shot.id).toBe(previous[index].id);
});

test("改一行时，模型或人工写的画面不随口播改写", () => {
	const previous = withSelections(buildLineShots(lines, scope)).map(
		(shot, index) =>
			index === 3 ? { ...shot, visual: "特写剪刃贴着番茄滑过" } : shot,
	);
	const aligned = alignShots(
		previous,
		lines.map((line, index) => (index === 3 ? "番茄一剪两半不流汁" : line)),
	);
	expect(aligned.changed).toBe(1);
	expect(aligned.shots[3].visual).toBe("特写剪刃贴着番茄滑过");
	expect(aligned.shots[3].voiceover).toBe("番茄一剪两半不流汁");
	expect(aligned.shots[3].stale).toBe(true);
});

test("头部插入与尾部追加：只新增镜头，原镜 ID 不变", () => {
	const previous = withSelections();
	const head = alignShots(previous, ["开箱先看刀套", ...lines]);
	expect(head.shots.length).toBe(20);
	expect(head.added).toBe(1);
	expect(head.shots[0].visual).toBe("");
	prevIds(head.shots.slice(1), previous);
	const tail = alignShots(previous, [...lines, "关注店铺", "评论区留言"]);
	expect(tail.shots.length).toBe(21);
	expect(tail.added).toBe(2);
	prevIds(tail.shots.slice(0, 19), previous);
});

function prevIds(next: { id: string }[], previous: { id: string }[]) {
	next.forEach((shot, index) => expect(shot.id).toBe(previous[index].id));
}

test("整段替换：全部标 stale，不新建也不复用错位的选段", () => {
	const previous = withSelections();
	const replaced = lines.map((_, index) => "新文案第" + (index + 1) + "句");
	const aligned = alignShots(previous, replaced);
	expect(aligned.shots.length).toBe(19);
	expect(aligned.changed).toBe(19);
	expect(aligned.shots.every((shot) => shot.stale)).toBe(true);
	expect(aligned.shots.map((shot) => shot.voiceover)).toEqual(replaced);
});

test("normalize 只归空白与全半角，不做同义改写", () => {
	expect(normalizeLine("收纳 完成")).toBe(normalizeLine("收纳完成"));
	expect(normalizeLine("ＡＢＣ１２３")).toBe(normalizeLine("ABC123"));
	expect(normalizeLine("收纳完成")).not.toBe(normalizeLine("收纳完毕"));
	const previous = withSelections();
	const aligned = alignShots(previous, [
		...lines.slice(0, 16),
		"收纳完成 台面清爽",
		...lines.slice(17),
	]);
	expect(aligned.shots.length).toBe(19);
	expect(aligned.changed).toBe(0);
	expect(aligned.shots[16].id).toBe(previous[16].id);
});


test("「文案是：」与换行写法都能取到正文，不再追问第二遍", () => {
	const copy = "我觉得所有厨房剪刀都应该\n和瑞士力康好好学一学\n它在开合结构上做了弹簧助力的";
	const message = "制作一条广告，文案是：\n" + copy;
	expect(copyFromMessage(message)).toBe(copy);
	expect(copyFromMessage("文案是\n" + copy)).toBe(copy);
	expect(copyFromMessage("文案如下：" + copy)).toBe(copy);
	// 只是在讨论文案、没有引出正文时不能当成已给文案
	expect(copyFromMessage("帮我优化一下文案\n然后重新排镜")).toBeUndefined();
	expect(copyFromMessage("这段文案怎么样")).toBeUndefined();
});
