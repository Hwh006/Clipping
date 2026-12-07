import { expect, test } from "bun:test";
import { productionHandoffDisplay } from "./chat-handoff-display";

const sample = `视频制作任务已受理，正在由工作台异步执行并回写结果。
- 工程:1a12fd84-20f1-433a-9463-67cb779b6fc8
- 操作ID: 7e4909e6-c49a-4a0a-8b3c-959b9774b63f
- 文案：已按原文及换行完整提交`;

test("the saved production acknowledgement belongs in the run log", () => {
	expect(productionHandoffDisplay(sample)).toEqual({ text: "", receipt: sample });
	const alternate = "已受理厨房剪刀短片制作任务，工作台将采用你提供的原文。\n\n任务当前为异步执行中，操作标识：`7e4909e6-c49a-4a0a-8b3c-959b9774b63f`。";
	expect(productionHandoffDisplay(alternate)).toEqual({ text: "", receipt: alternate });
	const markdown = "**视频制作任务已受理。**\n- **工程 ID：**`1a12fd84-20f1-433a-9463-67cb779b6fc8`";
	expect(productionHandoffDisplay(markdown)).toEqual({ text: "", receipt: markdown });
});

test("a production acknowledgement leaves explicit questions and independent results visible", () => {
	const response = sample + "\n\nV1 的前三段已经核对。请指定要比较的第二个版本。";
	expect(productionHandoffDisplay(response)).toEqual({
		text: "V1 的前三段已经核对。请指定要比较的第二个版本。",
		receipt: response,
	});
	const asking = "视频制作任务已受理。请指定要用的商品。";
	expect(productionHandoffDisplay(asking)).toEqual({ text: "请指定要用的商品。", receipt: asking });
	expect(productionHandoffDisplay("第四段画面不足。请补充素材。")).toEqual({ text: "第四段画面不足。请补充素材。" });
});
