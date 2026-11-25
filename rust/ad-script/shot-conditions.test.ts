import { expect, test } from "bun:test";
import { lineShot } from "./copy";
import { includeVisualRequirements, lockedConditions, manuscriptRows, readConditions } from "./shot-conditions";
import { shotIssues } from "./search";
import type { AdCatalog } from "./types";

const scope = { productId: "product", skuId: "sku" };
const catalog: AdCatalog = { products: [], clips: [
	{ ...scope, id: "1", label: "", sourceName: "", previewUrl: "", sourceUrl: "", tags: ["状态/松开"], sourceIn: 0, sourceOut: 1 },
	{ ...scope, skuId: "other", id: "2", label: "", sourceName: "", previewUrl: "", sourceUrl: "", tags: ["状态/其它"], sourceIn: 0, sourceOut: 1 },
] };
const copy = { source: "user" as const, text: " 放手后，\n\n仍在原位。", retain: [],
	visualNeeds: [{ line: "后，\n\n仍在", requirement: "看见离手前后的状态", clipId: "" }] };
test("原字、留白、跳过空行、跨两镜实拍要求和用户原话分别传递", () => {
	const lines = manuscriptRows(copy);
	expect(lines).toEqual([" 放手后，", "仍在原位。"]);
	const locks = lockedConditions(lines.map((line, i) => lineShot(line, scope, i)), copy, catalog, "第二镜要看清松开的手");
	expect(locks.map((r) => r.requirements)).toEqual([["看见离手前后的状态"], ["看见离手前后的状态", "要看清松开的手"]]);
	expect(locks[1].explicit).toEqual(["要看清松开的手"]);
	expect(locks[1].tags).toEqual(["状态/松开"]);
	const rows = locks.map(({ id, subtitle, voiceover, duration }) => ({ id, subtitle, voiceover, duration, subject: "无", tags: [], catalogTags: true, visual: "位置清楚" }));
	const accepted = readConditions({ rows }, locks);
	expect(Object.keys(accepted[0])).toHaveLength(8);
	expect(accepted[1].visual).toContain("要看清松开的手");
	for (const mutation of [{ id: "changed" }, { tags: ["状态/其它"] }, { duration: 12 }, { subtitle: "改字" }, { gap: "预判" }])
		expect(() => readConditions({ rows: [{ ...rows[0], ...mutation }, rows[1]] }, locks)).toThrow();
	expect(() => readConditions({ rows: rows.toReversed() }, locks)).toThrow();
});
test("未分行的语义切分可逐字还原，长原句可正常进入剪辑", () => {
	const text = "这句话里面的字数明确超过十二个字。下一句依然逐字保留！";
	expect(manuscriptRows({ text, source: "user", retain: [] }).join("")).toBe(text);
	const locked = lineShot(text, scope, 0, "展示实物");
	expect(shotIssues({ ...locked, conditionsProtocol: "v3.1" })).toEqual([]);
});
test("重复文本引起实拍要求指代不唯一时明确询问", () => {
	const same = { ...copy, text: "松手\n松手", visualNeeds: [{ line: "松手", requirement: "看锁扣", clipId: "" }] };
	expect(() => lockedConditions(manuscriptRows(same).map((line, i) => lineShot(line, scope, i)), same, catalog, "")).toThrow("多处");
});
test("模型用分号连接要求时恢复原句标点，保留其它画面细节", () => {
	const requirements = ["手离开后，紫剪仍挂着。", "前后是同一把紫剪。", "要看清中间紫剪"];
	expect(includeVisualRequirements("手离开后，紫剪仍挂着；前后是同一把紫剪；三把并排。", requirements))
		.toBe("手离开后，紫剪仍挂着。前后是同一把紫剪。三把并排。要看清中间紫剪");
});
