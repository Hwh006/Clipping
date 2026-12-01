import { expect, test } from "bun:test";
import type { AdCatalog, AdClip } from "../../../../../rust/ad-script/types";
import * as registry from "../../../../../skills/registry.mjs";
import {
	prepareSemanticCopy,
	prepareSemanticCopyRevision,
} from "./semantic-copy-preparation";
import {
	SEMANTIC_CUT_FORMAT,
	type SemanticArrangement,
} from "../../../../../rust/ad-script/semantic-cut";

const manuscriptLines = [
	"我觉得所有厨房剪刀都应该和瑞士力康好好学一学",
	"它在开合结构上做了弹簧助力的",
	"这样剪食材的时候就轻松多了不用反复使劲捏",
	"处理鸡肉、鱼蟹这些食材也更顺手",
	"最聪明的是它还做了自磨刃设计",
	"每次开合剪刀刀刃都能得到辅助打磨用起来一直都很顺畅",
	"而且它还配了一个磁吸刀套剪完直接收进去吸在冰箱侧面就行",
	"不用担心随手乱放，也不占抽屉空间",
	"再加上它本身的配色就特别漂亮放在厨房里也像一件精致的小摆件",
	"关键这次活动便宜了大几十",
	"平时舍不得买的这回确实挺合适",
	"我觉得真正好用的厨房剪刀就是这样既把活干好了",
	"又让每天做饭都变得更轻松",
];
const tags = {
	product: "展示对象/厨房剪刀",
	spring: "展示对象/弹簧",
	open: "操作阶段/开合剪刃",
	chicken: "内容类别/操作呈现/剪鸡",
	fish: "内容类别/操作呈现/剪鱼",
	crab: "内容类别/操作呈现/剪蟹",
	blade: "展示对象/刀刃",
	hang: "内容类别/操作呈现/磁吸收纳",
	display: "内容类别/展示呈现/摆拍",
};
const clip: AdClip = {
	id: "verified-hanging",
	productId: "product",
	skuId: "sku",
	label: "手松开后剪刀仍在冰箱侧面",
	tags: Object.values(tags),
	assetTags: ["场所/厨房"],
	sourceName: "usable.mp4",
	sourceAssetId: "usable-asset",
	outputKind: "clip_index",
	sourceUrl: "/media/1",
	previewUrl: "/preview/1",
	sourceIn: 1,
	sourceOut: 3,
	publishRevision: "publish-1",
};
const sellingPoints = "弹簧助力，可剪鸡鱼蟹，配磁吸刀套";
const catalog: AdCatalog = {
	products: [
		{
			id: "product",
			name: "瑞士力康厨房剪刀",
			sellingPoints,
			skus: [
				{ id: "sku", name: "白柄", description: "白色配色" },
				{ id: "other-sku", name: "黑柄" },
			],
		},
	],
	clips: [
		clip,
		{
			...clip,
			id: "excluded",
			sourceAssetId: "excluded-source",
			tags: ["排除标签"],
		},
		{ ...clip, id: "cross-sku", skuId: "other-sku", tags: ["异规格标签"] },
		{
			...clip,
			id: "staged",
			sourceAssetId: "staged-source",
			publishRevision: undefined,
			tags: ["待发布标签"],
		},
	],
};
const input = {
	catalog,
	productId: "product",
	skuId: "sku",
	copyRevision: 2,
	criteriaRevision: 3,
	excludedAssetIds: ["excluded-source"],
	signal: new AbortController().signal,
	registry,
};
type Target = {
	description: string;
	level: "must" | "support" | "flexible";
	tags: string[];
};
const target = ({
	description,
	tags = [],
}: {
	description: string;
	tags?: string[];
}): Target => ({ description, level: "support", tags });
function segment({
	id,
	text,
	targets = [target({ description: "展示剪刀", tags: [tags.product] })],
	contextSegmentIds = [],
}: {
	id: string;
	text: string;
	targets?: Target[];
	contextSegmentIds?: string[];
}) {
	return {
		id,
		text,
		meaning: targets[0].description,
		targets,
		catalogTags: true,
		duration: null,
		start: null,
		end: null,
		contextSegmentIds,
	};
}

test("局部替换原文只启用 N3，携带旧段锁定及新段位置", async () => {
	const first = "剪鸡、剪鱼、剪蟹都顺手。\n";
	const final = "用完记得把剪刀归位。";
	const baseline: SemanticArrangement = {
		format: SEMANTIC_CUT_FORMAT,
		projectId: "project",
		taskId: "task",
		revision: 1,
		copy: {
			text: first + final,
			skuId: "sku",
			revision: 1,
			source: "user",
			retain: [final],
		},
		segments: [first, final].map((text, index) => {
			const id = index === 0 ? "foods" : "end";
			const start = index ? first.length : 0;
			const range = { start, end: start + text.length };
			const descriptions = index ? ["剪刀归位"] : ["剪鸡", "剪鱼", "剪蟹"];
			const targets = descriptions.map((description, i) => ({
				...target({ description }),
				id: `${id}-old-${i}`,
			}));
			const timeline = {
				startSec: index * 4,
				endSec: index * 4 + 4,
				basis: "estimated" as const,
			};
			return {
				id,
				text,
				range,
				meaning: descriptions[0],
				criteriaRevision: 1,
				targets,
				timeline,
				pictures: [],
				subtitles: [{ range, timeline }],
				selection: {
					projectId: "project",
					taskId: "task",
					copyRevision: 1,
					criteriaRevision: 1,
					segmentId: id,
					coverage: targets.map(({ id: targetId }) => ({
						targetId,
						status: "pending" as const,
					})),
					pictures: [],
				},
			};
		}),
	};
	const start = first.indexOf("、剪蟹");
	const edited = first.replace("、剪蟹", "");
	const result = await prepareSemanticCopyRevision({
		...input,
		baseline,
		range: { start, end: start + 3 },
		replacement: "",
		model: async ({ prompt }) => {
			expect(prompt).toContain("storyboard（版本 20）");
			const data = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
			expect(data.manuscript).toBe(edited + final);
			expect(data.review.reviewSegmentIds).toEqual(["foods"]);
			expect(data.review.priorManuscript).toBe(first + final);
			return {
				segments: [
					segment({
						id: "foods",
						text: edited,
						targets: [
							target({ description: "剪鸡" }),
							target({ description: "剪鱼" }),
						],
					}),
					segment({
						id: "end",
						text: final,
						targets: [target({ description: "剪刀归位" })],
					}),
				],
			};
		},
	});
	expect(result.skills).toEqual([{ name: "storyboard", version: "20" }]);
	expect(result.affectedSegmentIds).toEqual(["foods"]);
	expect(result.segments[0].targets.map(({ id }) => id)).toEqual([
		"foods-old-0",
		"foods-old-1",
	]);
	expect(result.segments[1].criteriaRevision).toBe(1);
});

test("整稿八段经过实际 N3 v20 注册路径，保留原文、段序及同规格目标标签", async () => {
	const source = [[0], [1], [2, 3], [4, 5], [6, 7], [8], [9, 10], [11, 12]].map(
		(indices) => indices.map((index) => manuscriptLines[index]),
	);
	const intents = [
		[target({ description: "推荐厨房剪刀", tags: [tags.product] })],
		[target({ description: "弹簧助力结构", tags: [tags.spring, tags.open] })],
		[
			target({ description: "剪鸡肉", tags: [tags.chicken] }),
			target({ description: "剪鱼", tags: [tags.fish] }),
			target({ description: "剪蟹", tags: [tags.crab] }),
		],
		[target({ description: "剪刀开合及刀刃", tags: [tags.blade, tags.open] })],
		[target({ description: "磁吸刀套收纳", tags: [tags.hang] })],
		[target({ description: "厨房台面的产品配色", tags: [tags.display] })],
		[target({ description: "活动口播配产品展示", tags: [tags.product] })],
		[target({ description: "回顾剪刀实际使用", tags: [tags.chicken] })],
	];
	for (const breaks of ["", "\n", "\r\n"]) {
		const pieces = source.map(
			(lines, index) => lines.join(breaks) + (index < 7 ? breaks : ""),
		);
		if (breaks === "\r\n")
			pieces[1] = pieces[1].replace("弹簧助力", "弹簧\r\n助力");
		const text = pieces.join("");
		let calls = 0;
		const result = await prepareSemanticCopy({
			...input,
			request: { mode: "adopt", copy: { text, source: "user", retain: [] } },
			model: async ({ prompt }) => {
				calls++;
				const data = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
				expect(prompt).toContain("storyboard（版本 20）");
				expect(prompt).toContain("素材详情里的六组标签");
				expect(data.product).toMatchObject({ sellingPoints, skuId: "sku" });
				expect(data.manuscript).toBe(text);
				expect(data.catalogTags).toEqual([...Object.values(tags), "场所/厨房"]);
				return {
					segments: pieces.map((part, index) =>
						segment({
							id: `s${index + 1}`,
							text: part,
							targets: intents[index],
							contextSegmentIds: index === 2 ? ["s2"] : [],
						}),
					),
				};
			},
		});
		expect(calls).toBe(1);
		expect(result.skills).toEqual([{ name: "storyboard", version: "20" }]);
		expect(result.segments).toHaveLength(8);
		expect(
			result.segments.map(({ range }) => text.slice(range.start, range.end)),
		).toEqual(pieces);
		expect(result.segments[2].targets.map(({ tags }) => tags)).toEqual([
			[tags.chicken],
			[tags.fish],
			[tags.crab],
		]);
	}
});

test("委托改稿调用 N2 v6，再把跨行实拍要求、试查引用及保留句交给 N3 v20", async () => {
	const intro = "先说方便收纳。\n";
	const prior = "剪刀放回刀套。";
	const ending = "\n最后收好剪刀。 ";
	const credit = "手松开了。\n剪刀还挂在原位。";
	const original = intro + prior + ending;
	const text = intro + credit + ending;
	const requirement = "同一次挂回后放手，剪刀仍挂着。";
	let calls = 0;
	const result = await prepareSemanticCopy({
		...input,
		trialClipIds: [clip.id, "cross-sku", "excluded", "staged"],
		request: {
			mode: "optimize",
			original,
			retain: [intro, ending],
			goal: "磁吸收纳",
			request: "改中间一段",
			range: { start: intro.length, end: intro.length + prior.length },
			priorVisualNeeds: [
				{
					line: "最后收好剪刀。 ",
					requirement: "显示最终收回状态。",
					clipId: "",
				},
			],
		},
		model: async ({ prompt }, node) => {
			calls++;
			if (calls === 1) {
				expect(node).toBe("N2 广告文案");
				expect(prompt).toContain("ad-copy（版本 6）");
				expect(prompt).toContain("口播写作手册");
				expect(prompt).toContain(clip.id);
				for (const outside of ["cross-sku", "excluded", "staged"])
					expect(prompt).not.toContain(outside);
				return {
					text,
					evidenceGap: "",
					visualNeeds: [{ line: credit, requirement, clipId: clip.id }],
				};
			}
			expect(node).toBe("N3 文案理解");
			const data = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
			expect(data.visualNeeds).toContainEqual(
				expect.objectContaining({
					line: credit,
					requirement,
					clipId: clip.id,
					start: intro.length,
					end: intro.length + credit.length,
				}),
			);
			expect(data.visualNeeds).toContainEqual(
				expect.objectContaining({
					line: "最后收好剪刀。 ",
					start: intro.length + credit.length + 1,
					end: text.length,
				}),
			);
			return {
				segments: [
					segment({ id: "open", text: intro }),
					segment({
						id: "operate",
						text: credit,
						targets: [
							{ description: requirement, level: "must", tags: [tags.hang] },
						],
					}),
					segment({ id: "end", text: ending }),
				],
			};
		},
	});
	expect(result.copy).toMatchObject({ text, revision: 2, source: "optimize" });
	expect(result.skills).toEqual([
		{ name: "ad-copy", version: "6" },
		{ name: "storyboard", version: "20" },
	]);
	expect(result.segments[1].targets).toMatchObject([
		{ description: requirement, visualNeedIndices: [1] },
	]);
	expect(result.segments[2].targets).toContainEqual(
		expect.objectContaining({
			description: "显示最终收回状态。",
			level: "must",
			visualNeedIndices: [0],
		}),
	);
});

test("文案核心依据待补或改稿越界时在 N2 停止", async () => {
	let calls = 0;
	await expect(
		prepareSemanticCopy({
			...input,
			request: { mode: "compose", original: "", retain: [], goal: "说明收纳" },
			model: async () => {
				calls++;
				return {
					text: "",
					evidenceGap: "缺少松手后仍挂着的画面。",
					visualNeeds: [],
				};
			},
		}),
	).rejects.toThrow("缺少松手后仍挂着的画面");
	const original = "先看剪刀。再看怎么收纳。";
	await expect(
		prepareSemanticCopy({
			...input,
			request: {
				mode: "optimize",
				original,
				retain: [],
				goal: "说明收纳",
				range: { start: 5, end: original.length },
			},
			model: async () => {
				calls++;
				return {
					text: "改掉开头。再看刀套。",
					evidenceGap: "",
					visualNeeds: [],
				};
			},
		}),
	).rejects.toThrow("超出了本次授权");
	expect(calls).toBe(2);
});
