import { expect, test } from "bun:test";
import { requestsSemanticCutInstruction, preserveSuppliedManuscript, semanticCutRequest, semanticDraftIntent } from "./semantic-request";

test("制作交接保留用户提交的多行原稿，即使改写省略或修改了正文", () => {
	const copy = "我觉得所有厨房剪刀都应该好好学一学\n它在开合结构上做了弹簧助力\n这样剪食材就轻松多了";
	const original = "做一条瑞士力康磁吸厨房剪刀的广告，文案:" + copy;
	const instruction = "制作一条瑞士力康磁吸厨房剪刀的广告";
	for (const rewritten of [instruction, instruction + "，文案：模型缩写的版本"]) {
		expect(semanticCutRequest(preserveSuppliedManuscript(rewritten, original))).toEqual({
			instruction: semanticCutRequest(rewritten).instruction, copy, generate: true,
		});
	}
	expect(preserveSuppliedManuscript(instruction, "做一条厨房剪刀广告")).toBe(instruction);
});

test("distinguishes drafting alone from drafting and cutting", () => {
	expect(semanticDraftIntent("请帮我写一份厨房剪刀广告文案")).toBe("draft-only");
	expect(semanticDraftIntent("请帮我写文案，然后用这段文案生成视频")).toBe("draft-and-cut");
	expect(semanticDraftIntent("先拟写推广文案，再直接剪")).toBe("draft-and-cut");
	expect(semanticDraftIntent("不要拟写文案")).toBeUndefined();
	expect(semanticDraftIntent("没有现成的文案")).toBeUndefined();
	expect(semanticCutRequest("生成视频，文案：如果你也想试试？").generate).toBe(true);
	expect(semanticCutRequest("文案：生成视频。如果你也想试试？").generate).toBe(false);
});

test("host requires a proposal identifier for a generation confirmation event", async () => {
	const { acceptsConfirmation } = await import("./tool-registry");
	const source = { kind: "button", id: "actual-button" };
	expect(acceptsConfirmation("timeline_generate", "chat", source, { format: "semantic-cut-v1" })).toBe(false);
	expect(acceptsConfirmation("timeline_generate", "chat", source, {
		format: "semantic-cut-v1", proposalId: "prepared-operation",
	})).toBe(true);
	expect(acceptsConfirmation("timeline_generate", "chat", { kind: "model", id: "candidate" }, {
		format: "semantic-cut-v1", proposalId: "prepared-operation",
	})).toBe(false);
});

test("a child using an explicitly adopted draft can write within the original make-and-save request", () => {
	const source = "用刚才保存的文案 V1，给瑞士力康磁吸厨房剪刀制作两条独立视频。两条各用一个项目，采用同一份原稿，直接用素材库里现有实拍剪辑并分别保存。";
	const rewrite = "在宿主分配的第一个项目中，使用刚才保存的瑞士力康磁吸厨房剪刀文案 V1（原稿逐字为：看看这把厨房剪刀。），直接使用素材库中现有实拍素材制作第一条独立视频并保存。";
	expect(requestsSemanticCutInstruction(rewrite, source)).toBe(true);
	expect(requestsSemanticCutInstruction(rewrite, source + "只预览，暂不保存。")).toBe(false);
	expect(requestsSemanticCutInstruction(rewrite, "看看这个方案，不要制作。")).toBe(false);
	expect(requestsSemanticCutInstruction("只预览，直接用素材制作第二条独立视频并保存。", source)).toBe(false);
	expect(requestsSemanticCutInstruction(rewrite, "文案：用刚才保存的文案制作两条视频。")).toBe(false);
});
