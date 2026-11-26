import { expect, test } from "bun:test";
import { semanticCutRequest, semanticDraftIntent } from "./semantic-request";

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
