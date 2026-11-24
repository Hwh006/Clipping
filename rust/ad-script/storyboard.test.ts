import { expect, test } from "bun:test";
import { amendLocal, draftLocal, requestedGoal } from "./draft";
import {
	describeAmendment,
	fixedChatPlan,
	guardChatPlan,
	planLocalChat,
	parsePlan,
} from "./chat";
import { buildLineShots, planCopy } from "./copy";
import { buildPrompt, materializeModel } from "./model";
import {
	applyShotEdit,
	candidateGap,
	groundShotTags,
	sharpnessDemo,
	matchShotTags,
	pickClip,
	refreshShot,
	resolveScope,
	shotIssues,
	STALE_SELECTION,
} from "./search";
import type { AdCatalog, AdClip, DraftInput } from "./types";

const item: AdClip = {
	id: "cut",
	productId: "shears",
	skuId: "red",
	sourceName: "raw.MOV",
	sourceUrl: "/original",
	previewUrl: "/preview/cut",
	sourceIn: 10,
	sourceOut: 15,
	label: "侧面：手持剪刀剪开辣椒，辣椒段落入碗中。",
	tags: [
		"操作演示/剪辣椒",
		"结果展示/辣椒段落碗",
		"展示对象/红辣椒",
		"景别/近景",
		"拍摄方位/侧面",
	],
};
const still = {
	...item,
	id: "still",
	label: "剪刀放在辣椒旁；未见剪辣椒或辣椒段落碗。",
	tags: ["展示对象/辣椒", "展示对象/厨房剪刀", "结果展示/未见辣椒段落碗"],
};
const task: DraftInput = {
	query: "给厨房剪刀做一条 6 秒广告，突出剪辣椒",
	productId: "shears",
	skuId: "red",
	catalog: {
		products: [
			{
				id: "shears",
				name: "磁吸厨房剪刀",
				defaultSkuId: "black",
				skus: [
					{ id: "red", name: "红柄款" },
					{ id: "black", name: "黑柄款" },
				],
			},
		],
		clips: [item, still, { ...item, id: "wrong", skuId: "black" }],
	},
};
const shot = () =>
	draftLocal({
		...task,
		existingScript:
			"0–3s 画面：剪辣椒，字幕：一剪成段，标签：操作演示/剪辣椒、结果展示/辣椒段落碗",
	}).shots[0];

test("unknown product never falls back to sole available product; task SKU overrides default", () => {
	expect(
		resolveScope({ query: "给洗衣机做一条广告", catalog: task.catalog })
			.product,
	).toBeUndefined();
	expect(
		resolveScope({ query: "洗衣机30秒广告", catalog: task.catalog }).product,
	).toBeUndefined();
	expect(
		resolveScope({ query: "厨房剪刀、红柄款", catalog: task.catalog }).sku?.id,
	).toBe("red");
	expect(
		resolveScope({ query: "厨房剪刀", catalog: task.catalog }).sku?.id,
	).toBe("black");
	expect(
		resolveScope({ query: "厨房剪刀，指定规格三色套装", catalog: task.catalog })
			.sku,
	).toBeUndefined();
	expect(
		resolveScope({ query: "厨房剪刀白柄款", catalog: task.catalog }).sku,
	).toBeUndefined();
	expect(task.catalog.products[0].defaultSkuId).toBe("black");
});
test("文案变更后的镜头保留选段但不自动填入时间线", () => {
	const row = { ...shot(), candidateIds: ["cut"], selectedIds: ["cut"] };
	expect(pickClip(row, task.catalog)?.id).toBe("cut");
	expect(pickClip({ ...row, stale: true }, task.catalog)).toBeUndefined();
	expect(candidateGap({ ...row, stale: true }, task.catalog)).toBe(
		STALE_SELECTION,
	);
	// 重新选段后清除 stale，恢复默认填入。
	expect(pickClip({ ...row, stale: false }, task.catalog)?.id).toBe("cut");
});
test("分行骨架可由模型补画面，镜序与长度由宿主锁定", () => {
	const lines = ["厨房台面总是乱", "剪刀随手一放就找不到"];
	const skeleton = buildLineShots(lines, {
		productId: "shears",
		skuId: "red",
	});
	expect(skeleton.every((row) => !row.visual)).toBe(true);
	const rows = skeleton.map((row, index) => ({
		shotId: row.id,
		section: "",
		subject: "厨房剪刀",
		action: index ? "收纳" : "摆放",
		shotSize: "近景",
		camera: "固定机位",
		visual: index ? "手持剪刀放回刀套" : "台面上散放的三把剪刀",
		subtitle: "",
		voiceover: "",
		requiredView: "",
		duration: row.duration,
		transition: 0,
		tags: ["展示对象/厨房剪刀"],
		keywords: [],
	}));
	const filled = materializeModel(
		{ focus: "使用演示", rows },
		{ ...task, shots: skeleton },
		true,
	);
	expect(filled.shots.map((row) => row.id)).toEqual(
		skeleton.map((row) => row.id),
	);
	expect(filled.shots[1].visual).toBe("手持剪刀放回刀套");
	// 模型可能顺手改口播，宿主按行重新锁定。
	const locked = planCopy(filled.shots, {
		text: lines.join("\n"),
		source: "user",
		retain: [],
		layout: "lines",
	});
	expect(locked.shots.map((row) => row.voiceover)).toEqual(lines);
	expect(locked.shots[1].visual).toBe("手持剪刀放回刀套");
});
test("a single ready segment must contain the action and result, and still be allowed when picked", () => {
	const row = shot();
	expect(row.candidateIds).toEqual(["cut"]);
	expect(pickClip(row, task.catalog)?.sourceIn).toBe(10);
	expect(pickClip({ ...row, selectedIds: [] }, task.catalog)).toBeUndefined();
	expect(
		pickClip({ ...row, selectedIds: ["wrong"] }, task.catalog),
	).toBeUndefined();
	const missing = {
		...task.catalog,
		clips: [still, { ...item, skuId: "black" }],
	};
	expect(refreshShot(row, missing).candidateIds).toEqual([]);
	expect(refreshShot(row, missing).gap).toContain("已查");
});
test("user-specified views are hard filters; stock suggestions remain preferences", () => {
	const row = shot();
	expect(
		refreshShot({ ...row, shotSize: "全景" }, task.catalog).candidateIds,
	).toEqual(["cut"]);
	expect(
		refreshShot(applyShotEdit(row, { ...row, shotSize: "全景" }), task.catalog)
			.candidateIds,
	).toEqual([]);
	expect(
		refreshShot({ ...row, requiredView: "侧拍" }, task.catalog).candidateIds,
	).toEqual(["cut"]);
});
test("the placed interval preserves the full observed action", () => {
	const row = shot();
	const observed: AdCatalog = {
		...task.catalog,
		clips: [{ ...item, actionIn: 13, actionOut: 15 }],
	};
	expect(pickClip(row, observed)).toMatchObject({
		sourceIn: 12,
		previewSourceIn: 10,
	});
	expect(
		pickClip(row, {
			...task.catalog,
			clips: [{ ...item, actionIn: 10, actionOut: 15 }],
		}),
	).toMatchObject({ sourceIn: 10, sourceOut: 15 });
	expect(
		pickClip({ ...row, visual: "完整保留从落刀到分离的动作" }, task.catalog),
	).toMatchObject({ sourceIn: 10, sourceOut: 15 });
});
test("a checked short clip is placed inside the published interval, preferring exact durations when available", () => {
	const short = {
		...item,
		id: "packaging",
		sourceName: "IMG_5073.MP4",
		sourceIn: 9.35,
		sourceOut: 11.756,
	};
	const catalog = { ...task.catalog, clips: [short, item] };
	const row = { ...shot(), candidateIds: [short.id, item.id] };
	for (const selectedIds of [null, [short.id, item.id]]) {
		expect(pickClip({ ...row, selectedIds }, catalog, [item.id])).toMatchObject(
			{ id: item.id, sourceIn: 10, sourceOut: 13 },
		);
	}
	const selected = { ...row, selectedIds: [short.id] };
	expect(pickClip(selected, catalog)).toMatchObject({
		id: short.id,
		sourceIn: 9.35,
		sourceOut: 11.756,
		previewSourceIn: 9.35,
	});
	expect(refreshShot(selected, catalog).gap).toBe("");
	expect(
		pickClip(selected, {
			...catalog,
			clips: [{ ...short, actionOut: 12, actionIn: 10 }],
		}),
	).toBeUndefined();
	expect(
		pickClip(selected, { ...catalog, clips: [{ ...short, skuId: "black" }] }),
	).toBeUndefined();
	expect(pickClip({ ...row, selectedIds: [] }, catalog)).toBeUndefined();
});
test("supplied pacing, subtitles, order and missing shots are preserved", () => {
	const rows = draftLocal({
		...task,
		existingScript:
			"0–3s 画面：剪辣椒，字幕：一剪成段，口播：刀口对准辣椒，转场：0.5；3–9s 画面：剪钢板，字幕：看钢板变化",
	}).shots;
	expect(rows.map((r) => [r.duration, r.subtitle, r.visual])).toEqual([
		[3, "一剪成段", "剪辣椒"],
		[6, "看钢板变化", "剪钢板"],
	]);
	expect(rows[0].transition).toBe(0.5);
	expect(shotIssues(rows[0])).toEqual([]);
	expect(rows[1].gap).toContain("剪钢板");
	expect(() =>
		draftLocal({ ...task, existingScript: "0–3s 剪辣椒；4–9s 剪钢板" }),
	).toThrow("连续");
});
test("narration excludes transitions, subtitles enforce two 12-character lines", () => {
	const row = shot();
	expect(
		shotIssues({ ...row, transition: 0.5, voiceover: "字".repeat(12) }),
	).toEqual([]);
	expect(
		shotIssues({ ...row, transition: 0.5, voiceover: "字".repeat(13) }).length,
	).toBeGreaterThan(0);
	expect(shotIssues({ ...row, subtitle: "字".repeat(13) })).not.toEqual([]);
	expect(shotIssues({ ...row, subtitle: "甲\n乙\n丙" })).not.toEqual([]);
	expect(
		shotIssues({ ...row, voiceover: "售价59元", subtitle: "立即选购" }),
	).not.toEqual([]);
});
test("no invented price; explicitly provided brand, effect and price reach silent channel", () => {
	const result = draftLocal({
		...task,
		query: "厨房剪刀，突出剪辣椒，品牌为小蓝，售价59元，效果词为一剪成段",
	});
	const text = result.shots.map((s) => s.subtitle).join("\n");
	expect(text).toContain("59元");
	expect(text).toContain("小蓝");
	expect(text).toContain("一剪成段");
	expect(result.shots.flatMap(shotIssues)).toEqual([]);
	expect(draftLocal(task).shots[0].duration).toBeLessThanOrEqual(3);
	expect(
		draftLocal(task)
			.shots.map((s) => s.subtitle)
			.join(""),
	).not.toContain("元");
});
test("targeted editing preserves IDs, existing selection and other shots", () => {
	const a = shot(),
		b = { ...shot(), selectedIds: [] };
	const update = amendLocal({
		...task,
		shots: [a, b],
		query: "第 2 镜字幕改成 香辣入菜",
	});
	expect(update.shots[0]).toBe(a);
	expect(update.shots[1].id).toBe(b.id);
	expect(update.shots[1].selectedIds).toEqual([]);
	expect(update.shots[1].subtitle).toBe("香辣入菜");
	expect(
		amendLocal({
			...task,
			shots: [a, b],
			query: "4秒那镜移到第 1 镜",
		}).shots.map((r) => r.id),
	).toEqual([b.id, a.id]);
});
test("model receives only target-SKU observations and cannot set selection, citations, or timing", () => {
	const prompt = buildPrompt(task, false);
	expect(prompt).not.toContain("/original");
	const a = shot();
	const row = {
		...a,
		requiredView: "",
		shotId: "hijacked",
		selectedIds: ["wrong"],
		candidateIds: ["wrong"],
		duration: 6,
	};
	const d = materializeModel({ focus: "使用演示", rows: [row] }, task, false);
	expect(d.shots[0].id).not.toBe("hijacked");
	expect(d.shots[0].selectedIds).toBeNull();
	expect(d.shots[0].candidateIds).toEqual(["cut"]);
	expect(() =>
		materializeModel(
			{ focus: "使用演示", rows: [{ ...row, duration: 2 }] },
			task,
			false,
		),
	).toThrow("总时长");
});
test("questions never become cuts; history can resolve follow-up shot numbers", () => {
	const state = {
		context: { shotCount: 2 },
		history: [{ role: "user" as const, text: "我在看第 2 镜" }],
	};
	expect(
		planLocalChat({ ...state, message: "为什么字幕要和口播分开写？" }).action,
	).toBe("answer");
	expect(
		planLocalChat({ ...state, message: "字幕换成辣椒落碗" }),
	).toMatchObject({ action: "amend", shotNumber: 2 });
	expect(() =>
		parsePlan({
			action: "execute_shell",
			text: "unused",
			query: "",
			shotNumber: 0,
		}),
	).toThrow();
});

test("local and model routes share the V0.2 boundaries for viewing, export and negation", () => {
	for (const [message, action] of [
		["不要重做，先看第二镜", "unsupported"],
		["请跳到第 2 秒", "unsupported"],
		["请播放当前初剪", "unsupported"],
		["查看第二镜", "unsupported"],
		["导出当前版", "export_guide"],
		["帮我导出", "export_guide"],
		["当前项目能导出吗", "export_check"],
		["这版目前可以导出吗？", "export_check"],
		["先别修改第二镜", "answer"],
		["为什么第二镜没有素材", "answer"],
		["不要把第二镜字幕改成清洗", "answer"],
		["帮我在 A 项目和 B 项目生成初剪", "answer"],
		["把 A 项目和 B 项目的第二镜字幕改成清洗", "answer"],
		["如果我说「导出当前版」会怎样？", "answer"],
		["帮我找包含「导出当前版」的素材", "find"],
		["查找带有标签 A 和 B 的素材", "find"],
		["查找包含「把 A 项目和 B 项目的字幕改成清洗」的素材", "find"],
	]) {
		expect(planLocalChat({ message, history: [], context: {} }).action).toBe(
			action,
		);
		expect(
			guardChatPlan(message, { action: "amend", text: "model result" }).action,
		).toBe(action);
	}
	const cmd = "第2镜字幕改成「导出当前版」";
	expect(fixedChatPlan(cmd)).toBeUndefined();
	expect(fixedChatPlan("第二镜字幕改成 A 项目和 B 项目")).toBeUndefined();
	expect(planLocalChat({ message: cmd, history: [], context: {} }).action).toBe(
		"amend",
	);
});

test("a preview produces a concrete amendment from the original version without changing it", () => {
	const shots = [shot(), { ...shot(), id: "shot-2" }];
	const before = structuredClone(shots);
	for (const message of [
		"第二镜换成剪肉，先给我看看",
		"先预览第二镜换成剪肉的效果",
	]) {
		const plan = guardChatPlan(message, {
			action: "amend",
			text: "model result",
		});
		expect(plan).toMatchObject({
			action: "amend",
			shotNumber: 2,
			query: "第二镜换成剪肉",
			previewOnly: true,
		});
		const result = amendLocal({ ...task, shots, query: plan.query! });
		expect(describeAmendment(shots, result.shots).join()).toContain(
			"第 2 镜：画面 → 剪肉",
		);
		expect(shots).toEqual(before);
	}
	const quoted = fixedChatPlan(
		"第二镜字幕改成「先给我看看，剪肉」，先给我看看",
	);
	expect(quoted?.query).toBe("第二镜字幕改成「先给我看看，剪肉」");
});

test("generated and edited labels use the current SKU and preserve evidenced gaps", () => {
	const variant = {
		...item,
		id: "dry-cut",
		label: "侧面剪辣椒，辣椒段留在砧板。",
		tags: ["操作演示/剪辣椒", "结果展示/辣椒段留在砧板", "展示对象/辣椒"],
	};
	const otherSku = {
		...item,
		id: "other-sku",
		skuId: "black",
		tags: ["操作演示/剪辣椒", "结果展示/辣椒段落盒"],
	};
	const catalog: AdCatalog = {
		...task.catalog,
		clips: [item, variant, otherSku, still],
	};
	const rows = draftLocal({
		...task,
		catalog,
		existingScript:
			"0–3s 画面：剪辣椒，字幕：一剪成段；3–6s 画面：剪钢板，字幕：演示剪钢板",
	}).shots;
	expect(rows[0].tags).toEqual(["操作演示/剪辣椒"]);
	expect(refreshShot(rows[0], catalog).candidateIds.sort()).toEqual([
		"cut",
		"dry-cut",
	]);
	expect(rows[1].tags).toEqual([]);
	expect(refreshShot(rows[1], catalog).candidateIds).toEqual([]);
	const bowlTags = matchShotTags(
		{ ...rows[0], subtitle: "辣椒段落碗" },
		catalog,
	);
	const boardTags = matchShotTags(
		{ ...rows[0], subtitle: "辣椒段留在砧板" },
		catalog,
	);
	expect(bowlTags).toContain("结果展示/辣椒段落碗");
	expect(boardTags).toContain("结果展示/辣椒段留在砧板");
	expect(
		matchShotTags(
			{ ...rows[0], skuId: "black", subtitle: "辣椒段落盒" },
			catalog,
		),
	).toContain("结果展示/辣椒段落盒");
	expect(
		refreshShot(
			{ ...rows[0], tagRequirements: undefined, tags: boardTags },
			catalog,
		).candidateIds,
	).toEqual(["dry-cut"]);
	expect(
		refreshShot(
			{ ...rows[0], tagRequirements: undefined, tags: ["结果展示/辣椒段落盒"] },
			catalog,
		).candidateIds,
	).toEqual([]);
	expect(
		matchShotTags({ ...rows[0], visual: "剪辣椒后向空碗倒水" }, catalog),
	).toEqual([]);
});

test("editable storyboard fields can be validated independently of hidden metadata", () => {
	const edited = {
		...shot(),
		subject: "",
		action: "",
		shotSize: "",
		voiceover: "口播内容".repeat(15),
	};
	expect(shotIssues(edited, { editableOnly: true })).toEqual([]);
	expect(shotIssues(edited).length).toBeGreaterThan(0);
	expect(
		shotIssues({ ...edited, visual: "" }, { editableOnly: true }),
	).toContain("请填写画面。");
});

test("model amendments preserve the per-shot SKU scope", () => {
	const first = shot();
	const second = { ...shot(), skuId: "black" };
	const input = {
		...task,
		query: "第 2 镜字幕改成 一剪成段",
		shots: [first, second],
	};
	const result = materializeModel(
		{
			focus: "使用演示",
			rows: input.shots.map((row) => ({
				...row,
				requiredView: "",
				shotId: row.id,
			})),
		},
		input,
		true,
	);
	expect(result.shots[0]).toBe(first);
	expect(result.shots[1].skuId).toBe("black");
	expect(result.shots[1].candidateIds).toEqual(["wrong"]);
});

test("a sharpness brief uses observed cutting and preserves explicitly requested supporting shots", () => {
	const query = "帮我新建一个项目，然后制作一条关于剪刀锋利展示的15秒视频";
	expect(requestedGoal(query)).toBe("剪刀锋利");
	const lid = {
		...item,
		id: "lid",
		label: "双手盖上装有切片辣椒的保鲜盒，剪刀在旁边但未被操作。",
		tags: ["展示对象/厨房剪刀", "操作演示/盖合保鲜盒", "结果展示/盒盖闭合"],
	};
	const catalog = { ...task.catalog, clips: [lid, item, still] };
	expect(sharpnessDemo(lid)).toBe(false);
	const rows = draftLocal({ ...task, query, catalog }).shots;
	expect(rows.flatMap((row) => row.candidateIds)).toEqual([item.id]);
	const supplied = draftLocal({
		...task, query, catalog, existingScript: "0–3s 画面：盖合保鲜盒，标签：操作演示/盖合保鲜盒；3–6s 画面：剪纸",
	}).shots;
	expect(supplied.map((row) => row.candidateIds)).toEqual([["lid"], []]);
});

test("resolve imported batch separately from verified variants without borrowing its material", () => {
	const provisional = { id: "import", name: "导入测试批次（规格待核对）" };
	const real = { id: "red", name: "红柄款" };
	const scope = (variants: typeof real[], query = "厨房剪刀") => resolveScope({
		query, catalog: { ...task.catalog, products: [{ ...task.catalog.products[0], defaultSkuId: "import", skus: variants }] },
	});
	expect(scope([provisional]).sku).toEqual(provisional);
	expect(scope([provisional, real]).sku).toEqual(real);
	expect(scope([provisional, real, { id: "green", name: "绿柄款" }]).sku).toBeUndefined();
	expect(scope([provisional, real], "厨房剪刀白柄款").sku).toBeUndefined();
});

test("requery restores catalog tags for a saved empty shot and ranks matching copy among valid pictures", () => {
	const dry = { ...item, id: "dry", label: "厨房剪刀剪辣椒。辣椒段留在砧板。", tags: ["操作演示/剪辣椒","结果展示/辣椒段留在砧板"] };
	const catalog = { ...task.catalog, clips: [dry, item, still] };
	const row = { ...shot(), tags: [], tagRequirements: ["操作演示/剪辣椒"], catalogTags: true, candidateIds: [], subtitle: "留在砧板", voiceover: "辣椒段留在砧板。" };
	const refreshed = groundShotTags(row, catalog);
	expect(refreshed.candidateIds).toEqual(["dry", item.id]);
	expect(refreshed.tags).toContain("操作演示/剪辣椒");
});

test("model retries invented demonstrations for a generic sharpness brief but preserves requested missing paper cuts", () => {
	const query = "帮我新建一个项目，然后制作一条关于剪刀锋利展示的15秒视频";
	const row = {
		...shot(), id: undefined, shotId: "", requiredView: "", duration: 3, transition: 0,
		subject: "厨房剪刀和纸", visual: "剪刀沿纸面直线向前裁剪，留下利落切边。", action: "剪纸",
		tags: ["剪纸"], subtitle: "利落剪开", voiceover: "",
	};
	const raw = { focus: "使用演示", rows: Array.from({ length: 5 }, () => row) };
	expect(() => materializeModel(raw, { ...task, query }, false)).toThrow("实际剪切片段");
	const genericTags = { ...raw, rows: raw.rows.map((r) => ({ ...r, tags: ["展示对象/厨房剪刀"] })) };
	expect(() => materializeModel(genericTags, { ...task, query }, false)).toThrow("实际剪切片段");
	const explicit = materializeModel(raw, { ...task, query: query + "，我指定要拍剪纸" }, false);
	expect(explicit.shots.every((s) => s.gap && !s.candidateIds.length)).toBe(true);
});

test("a saved source interval survives rebuilding the index and never falls back to another asset", () => {
	const range = {
		clipId: "replaced-run:0",
		assetId: "raw",
		skuId: "red",
		sourceFingerprint: "original-file",
		publishedRunId: "replaced-run",
		sourceIn: 1.5,
		sourceOut: 3.5,
	};
	const selected = { ...shot(), chosenRange: range };
	const source = {
		assetId: "raw",
		skuId: "red",
		sourceName: "raw.MOV",
		sourceUrl: "/original",
		durationSec: 6,
		fingerprint: "original-file",
	};
	const rebuilt = { ...task.catalog, sources: [source], clips: [{ ...item, id: "new-run:2" }] };
	expect(pickClip(selected, rebuilt)).toMatchObject({
		id: "replaced-run:0", outputKind: "clip_index", sourceIn: 1.5, sourceOut: 3.5, previewUrl: "",
	});
	expect(pickClip(selected, { ...rebuilt, sources: [] })).toBeUndefined();
	expect(pickClip(selected, {
		...rebuilt, sources: [{ ...source, fingerprint: "different-original" }],
	})).toBeUndefined();
	expect(applyShotEdit(selected, { ...selected, subtitle: "新字幕" }).chosenRange).toEqual(range);
	expect(applyShotEdit(selected, { ...selected, visual: "更换展示内容" }).chosenRange).toBeUndefined();
});

test("semantic choices bypass literal matching and place the first model-authorized subinterval", () => {
	const base = shot();
	const clip: AdClip = { ...item, outputKind: "clip_index", id: "new:0", tags: [],
		assetTags: ["展示对象/磁吸收纳板"], sourceIn: 0, sourceOut: 4 };
	const second: AdClip = { ...clip, id: "new:1", sourceIn: 4, sourceOut: 8 };
	const catalog = { ...task.catalog, clips: [clip, second] };
	const row = {
		...base, duration: 2, visual: "磁吸刀套的取放", subtitle: "磁吸收纳板",
		catalogTags: false, tags: ["磁吸刀套"], candidateIds: [clip.id, second.id, clip.id], selectedIds: null,
		candidateRanges: [
			{ rangeId: clip.id, fromSec: 1.1, toSec: 2.2, reason: "取下过程" },
			{ rangeId: second.id, fromSec: 4, toSec: 6, reason: "挂回过程" },
		],
		search: {
			queryId: "q", criteriaRevision: 1, criteria: "visual", searchedAssetIds: ["raw"],
			pendingAssetIds: [], status: "hit", selectionOutcome: "selected",
		},
	} satisfies import("./types").AdShot;
	const selected = groundShotTags(row, catalog);
	expect(selected.candidateIds).toEqual([clip.id, second.id]);
	expect(selected.tags).toContain("展示对象/磁吸收纳板");
	expect(pickClip(selected, catalog, [clip.id])).toMatchObject({ id: clip.id, sourceIn: 1.1, sourceOut: 2.2 });
	expect(pickClip({ ...selected, selectedIds: [second.id] }, catalog)).toMatchObject({ id: second.id, sourceIn: 4, sourceOut: 6 });
	expect(pickClip({ ...row, candidateRanges: [{ ...row.candidateRanges[0], toSec: 3.3 }] }, catalog)).toBeUndefined();
	const none = {
		...row,
		search: { ...row.search, status: "pending" as const, selectionOutcome: "not_selected" as const },
	};
	expect(refreshShot(none, catalog).gap).toContain("未完成选段");
	expect(refreshShot(none, catalog).candidateIds).toEqual([clip.id, second.id]);
	expect(pickClip(none, catalog)).toBeUndefined();
	expect(refreshShot({
		...row, candidateIds: [], search: { ...row.search, selectionOutcome: "index_missing" },
	}, catalog).gap).toContain("待解析");
	expect(refreshShot({
		...row, candidateIds: [], search: { ...row.search, selectionOutcome: "no_content", missing: "没有过渡画面" },
	}, catalog).gap).toContain("没有过渡画面");
});

test("unsolicited indexed ranges cannot become candidates except in explicit recovery mode", () => {
	const clip: AdClip = { ...item, outputKind: "clip_index", tags: [], assetTags: item.tags };
	const catalog = { ...task.catalog, clips: [clip] };
	const baseline = { ...shot(), selectedIds: null };
	expect(refreshShot(baseline, catalog).candidateIds).toEqual([]);
	expect(pickClip({ ...baseline, candidateIds: [clip.id] }, catalog)).toBeUndefined();
	expect(refreshShot(baseline, { ...catalog, legacyIndexMatching: true }).candidateIds).toEqual([clip.id]);
});
