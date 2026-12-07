import { expect, test } from "bun:test";
import { changeConditions, conditionWait } from "./conditions";
import { buildLineShots } from "./copy";
import type { AdCatalog } from "./types";

test("显式指定两镜、覆盖默认值、并列比较和清除按来源更新", () => {
	const catalog: AdCatalog = { products: [{ id: "p", name: "剪刀", skus: [
		{ id: "black", name: "黑色" }, { id: "white", name: "白色" },
	] }], clips: [] };
	const draft = { shots: buildLineShots(["剪开", "冲洗", "挂回"], { productId: "p", skuId: "black" }), productId: "p", skuId: "black" };
	const first = changeConditions(draft, "将第1、3镜的画面要求改为可看清动作", "one", catalog)!;
	expect(first.affected).toEqual([draft.shots[0].id, draft.shots[2].id]);
	expect(first.shots![0].explicitVisualRequirements).toEqual(["可看清动作"]);
	expect(first.shots![1]).toBe(draft.shots[1]);
	const second = changeConditions({ ...draft, ...first, shots: first.shots! }, "全片默认画面要求改为近景", "two", catalog)!;
	expect(second.affected).toEqual([draft.shots[1].id]);
	const add = changeConditions({ ...draft, ...second, shots: second.shots! }, "第一镜画面追加看清刀刃", "three", catalog)!;
	expect(add.shots![0].visual).toBe("可看清动作；看清刀刃");
	expect(add.shots![0].explicitVisualRequirements).toEqual(["可看清动作", "看清刀刃"]);
	const inherited = changeConditions({ ...draft, ...add, shots: add.shots! }, "清除第一镜画面要求", "restore", catalog)!;
	expect(inherited.shots![0].explicitVisualRequirements).toEqual(["近景"]);
	const compare = changeConditions(draft, "比较全片规格黑色和白色", "compare", catalog)!;
	expect(compare.shots).toBe(draft.shots);
	expect(compare.conditions?.comparison?.values).toEqual(["black", "white"]);
	const chosen = changeConditions({ ...draft, conditions: compare.conditions }, "采用方案 B", "choose", catalog)!;
	expect(chosen.shots!.map((s) => s.skuId)).toEqual(["white","white","white"]);
	const clear = changeConditions(draft, "清除全片默认规格", "clear", catalog)!;
	expect(clear.missing).toBe(true);
	expect(clear.shots!.every((s) => !s.skuId)).toBe(true);
	const waiting = { ...draft, shots: clear.shots!, conditions: clear.conditions };
	expect(conditionWait(waiting)).toBe("第 1、2、3 镜的规格待补充。");
	expect(changeConditions(waiting,"查看当前时间线","unrelated",catalog)).toBeUndefined();
	const filled = changeConditions(waiting, "白色", "fill", catalog)!;
	expect(filled.shots!.map((row) => row.skuId)).toEqual(["white","white","white"]);
	expect(conditionWait({ ...draft, shots: filled.shots!, conditions: filled.conditions })).toBeUndefined();
});

test("成片硬上限独立于单镜估时；裁切需指定范围及省略阶段", async () => {
	const { authorizedTrim, durationConflict, readDurationConstraint, trimRange } = await import("./duration-constraint");
	const rule = readDurationConstraint("成片总时长不能超过5秒");
	expect(rule).toEqual({ seconds: 5, kind: "maximum" });
	expect(readDurationConstraint("大约5秒的视频")).toBeUndefined();
	expect(readDurationConstraint("用这版稿另做一条 15 秒的短版")).toEqual({kind:"exact",seconds:15});
	expect(readDurationConstraint("生成一个 2 分钟的视频")).toEqual({kind:"exact",seconds:120});
	expect(readDurationConstraint("做一条大约15秒的视频")).toBeUndefined();
	expect(readDurationConstraint("剪成5秒的开场画面")).toBeUndefined();
	const manuscript = "如果握紧剪刀，松手便会弹开。";
	const request = "用下面的原稿另做一条 4 秒无配音成片。原稿逐字作字幕，画面可选任何同规格厨房剪刀开合实拍。独立保存这条新片，保留原版。文案：" + manuscript;
	expect(readDurationConstraint(request,manuscript)).toEqual({kind:"exact",seconds:4});
	expect(readDurationConstraint("另做一条 4 秒左右的无配音成片")).toBeUndefined();
	expect(readDurationConstraint("把第二段剪成4秒无配音视频")).toBeUndefined();
	expect(readDurationConstraint("第二段的总时长不能超过4秒")).toBeUndefined();
	expect(readDurationConstraint("做一条4秒的视频开头")).toBeUndefined();
	expect(readDurationConstraint("制作一条无配音成片。文案：做一条 8 秒的视频。")).toBeUndefined();
	expect(readDurationConstraint("制作成片。原稿是「另做一条 5 秒无配音视频」。")).toBeUndefined();
	expect(readDurationConstraint("用下面这句话拍短片。做一条4秒的视频。","做一条4秒的视频。")).toBeUndefined();
	expect(readDurationConstraint("做一条4秒以内无配音成片")).toEqual({kind:"maximum",seconds:4});
	expect(readDurationConstraint("做一条至少4秒带字幕的成片")).toEqual({kind:"minimum",seconds:4});
	expect(durationConflict([{duration:3.5},{duration:2}], rule)).toContain("5.5 秒");
	expect(durationConflict([{duration:3},{duration:2}], rule)).toBeUndefined();
	expect(authorizedTrim("不同意第2镜保留原片3–5秒，省略准备阶段")).toBeUndefined();
	expect(authorizedTrim("同意第2镜保留原片3–5秒，接受省略准备阶段")).toMatchObject({shot:"2",range:[3,5],omitted:"准备阶段"});
	const old = { clipId:"c", skuId:"sku",assetId:"a",sourceFingerprint:"fp",publishedRunId:"p",sourceIn:2,sourceOut:6 };
	expect(trimRange(old, [3,5])).toEqual({...old,sourceIn:3,sourceOut:5});
	expect(() => trimRange(old, [1,5])).toThrow();
});

test("字幕与标签互斥时定位具体标签，并允许无冲突的同镜描述", async () => {
	const { captionTagConflicts } = await import("./tag-conflict");
	const shot = { subtitle: "只选黑色手柄",tags:["规格/白色手柄","用途/剪开整鸡"] };
	expect(captionTagConflicts(shot).map((c) => c.tag)).toEqual(["规格/白色手柄"]);
	expect(captionTagConflicts({subtitle:"不要展示钢印",tags:["细节/钢印"]})).toHaveLength(1);
	expect(captionTagConflicts({...shot, subtitle:"对比黑白两种颜色"})).toEqual([]);
});

test("精确交付在未写段之间按权重分配，并接在已有工作轨末尾", async () => {
	const { remainingOutputWindows } = await import("./duration-constraint");
	const rows = [{ id: "a", weight: 1 }, { id: "b", weight: 1 }, { id: "c", weight: 1 }];
	expect([...remainingOutputWindows(rows, 4, 15).values()]).toEqual([
		{startSec: 4, endSec: 7.667}, {startSec: 7.667, endSec: 11.333}, {startSec: 11.333, endSec: 15},
	]);
	expect(remainingOutputWindows(rows, 15, 15).size).toBe(0);
});
