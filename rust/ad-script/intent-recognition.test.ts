import { expect, test } from "bun:test";
import {
	intentSystemPrompt,
	parseIntentRecognition,
	productionIntent,
	recognizedIntent,
	recognizeIntentByRules,
} from "./intent-recognition";

test("明确的制作、项目、修改和只读请求走现有规则", () => {
	const copy = "用这段文案生成视频\n文案：我觉得这把剪刀很好用。";
	expect(recognizeIntentByRules(copy, [])).toEqual(recognizedIntent("script_generate", copy));
	expect(recognizeIntentByRules("文案：帮我生成视频。", [])?.intents[0]?.intent).toBe("fallback");
	expect(recognizeIntentByRules("切换到厨房演示项目", [{ id: "p", name: "厨房演示项目" }])?.intents[0]?.intent).toBe("fallback");
	expect(recognizeIntentByRules("新建一个叫试剪的项目", [])?.intents[0]?.intent).toBe("project_create");
	expect(recognizeIntentByRules("在当前项目再做一条广告", [])?.intents[0]?.intent).toBe("script_generate");
	expect(recognizeIntentByRules("回到 V2", [])?.intents[0]?.intent).toBe("script_adjust");
	expect(recognizeIntentByRules("这段用了哪条原片", [])?.intents[0]?.intent).toBe("fallback");
});

test("同义制作请求和复合请求交给模型，模型确认后沿用用户原话", () => {
	for (const message of [
		"我想做条剪刀广告",
		"帮我做一条 15 秒广告",
		"给瑞士力康磁吸厨房剪刀做一条广告，文案：剪食材更省力。",
	]) {
		expect(recognizeIntentByRules(message, [])).toBeUndefined();
		const result = parseIntentRecognition(recognizedIntent("script_generate", message), message);
		expect(productionIntent(message, result)).toBe(true);
	}

	const combined = "帮我做条剪刀广告，顺便找一下黑柄款素材";
	expect(recognizeIntentByRules(combined, [])).toBeUndefined();
	expect(recognizeIntentByRules("新建一个厨房剪刀项目，再用这段文案剪一条", [])).toBeUndefined();
	expect(parseIntentRecognition({
		status: "recognized",
		intents: [
			{ intent: "script_generate", user_request: "帮我做条剪刀广告" },
			{ intent: "fallback", user_request: "找一下黑柄款素材" },
		],
		clarification_question: null,
	}, combined).intents).toHaveLength(2);
	const explanationAndCut = "请解释粗剪是什么，顺便帮我做条剪刀广告";
	expect(recognizeIntentByRules(explanationAndCut, [])).toBeUndefined();
	expect(parseIntentRecognition({
		status: "recognized",
		intents: [
			{ intent: "script_generate", user_request: "帮我做条剪刀广告" },
			{ intent: "fallback", user_request: "请解释粗剪是什么" },
		],
		clarification_question: null,
	}, explanationAndCut).intents.map(({ intent }) => intent)).toEqual(["fallback", "script_generate"]);
});

test("澄清与无法识别分开，非法意图、虚构原话及禁止执行的输入不会开启制作", () => {
	const message = "拍剪刀广告怎么弄？";
	const clarification = {
		status: "needs_clarification",
		intents: [],
		clarification_question: "你想了解怎么制作，还是现在开始做这条视频？",
	};
	expect(parseIntentRecognition(clarification, message)).toEqual(clarification);
	expect(() => parseIntentRecognition({ ...clarification, clarification_question: null }, message)).toThrow();
	expect(() => parseIntentRecognition(recognizedIntent("script_generate", "虚构脚本"), message)).toThrow();
	expect(() => parseIntentRecognition({
		...recognizedIntent("script_generate", message),
		intents: [{ intent: "refund_apply", user_request: message }],
	}, message)).toThrow();
	for (const text of ["不要制作这条广告", "如何做一条剪刀广告", "只看方案，试试做条广告"]) {
		expect(productionIntent(text, recognizedIntent("script_generate", text))).toBe(false);
	}
	expect(intentSystemPrompt).toContain("我想做条剪刀广告");
});

test("规则把不确定的输入交给模型，并保留跨项目字幕的现有入口", () => {
	const projects = [{ id: "a", name: "A项目" }, { id: "b", name: "B项目" }];
	for (const message of [
		"把这个处理一下",
		"A改一下XX，B改一下XX",
		"A项目把剪蟹镜头换成特写，B项目删掉最后一镜",
	]) {
		expect(recognizeIntentByRules(message, projects)).toBeUndefined();
	}
	const subtitles = "A项目第二镜字幕改成「用后冲洗」；B项目第三镜字幕改成「收纳方便」";
	expect(recognizeIntentByRules(subtitles, projects)).toEqual(recognizedIntent("script_adjust", subtitles));
	const navigation = "切换到A项目";
	const obsolete = { status: "recognized", intents: [{ intent: "project_switch", user_request: navigation }], clarification_question: null };
	expect(() => parseIntentRecognition(obsolete, navigation)).toThrow();
});
