import { expect, test } from "bun:test";
import { activateDialogueSkill } from "../../../../../skills/registry.mjs";
import {
	assembleSemanticTimeline,
	type SemanticTimelineInput,
} from "../../../../../rust/ad-script/semantic-timeline";
import { planSemanticCaptions } from "./semantic-captions";

test("N4 v13 生成阶段装载正式参考，按语义回包逐字还原字幕并使用宿主时码", async () => {
	const cards = ["我觉得所有厨房剪刀", "都应该和瑞士力康", "好好学一学。"];
	const text = cards.join("");
	const input: SemanticTimelineInput = {
		projectId: "p",
		taskId: "t",
		revision: 1,
		copy: { text, skuId: "sku", revision: 1, source: "user", retain: [] },
		segments: [
			{
				id: "s",
				text,
				range: { start: 0, end: text.length },
				criteriaRevision: 1,
				meaning: "推荐产品",
				targets: [
					{ id: "target", description: "全貌", level: "support", tags: [] },
				],
			},
		],
		selections: [
			{
				projectId: "p",
				taskId: "t",
				copyRevision: 1,
				segmentId: "s",
				criteriaRevision: 1,
				publishRevision: "index",
				coverage: [
					{ targetId: "target", status: "covered", pictureIds: ["shot"] },
				],
				pictures: [
					{
						id: "shot",
						source: {
							clipId: "clip",
							assetId: "asset",
							sourceName: "原片.mp4",
							skuId: "sku",
							sourceFingerprint: "fp",
							publishedRunId: "pub",
							sourceIn: 5,
							sourceOut: 7,
						},
						description: "产品全貌",
						reason: "原片清晰",
						targetIds: ["target"],
						evidence: [
							{
								id: 0,
								assetId: "asset",
								publishedRunId: "pub",
								requestedAtSec: 5.5,
								frameAtSec: 5.5,
								frameRef: "jpeg",
							},
						],
					},
				],
			},
		],
	};
	const skill = activateDialogueSkill("clip-selection", "v3.2");
	const signal = new AbortController().signal;
	const captions = await planSemanticCaptions({
		input,
		skill,
		signal,
		model: async ({ prompt }) => {
			expect(prompt).toContain("clip-selection（版本 13）");
			expect(prompt).toContain("## 字幕卡编排");
			return { captions: [{ segmentId: "s", cards }] };
		},
	});
	const [segment] = assembleSemanticTimeline({ ...input, captions }).segments;
	expect(
		segment.subtitles.map(({ range }) => text.slice(range.start, range.end)),
	).toEqual(cards);
	expect(segment.subtitles.at(-1)?.timeline.endSec).toBeCloseTo(22 / 6);
	const shift = ({
		startSec,
		endSec,
	}: {
		startSec: number;
		endSec: number;
	}) => ({ startSec: startSec + 0.25, endSec: endSec + 0.25 });
	const imported = {
		...input,
		hasNarration: true,
		audioAlignment: [
			{
				segmentId: segment.id,
				timeline: shift(segment.timeline),
				subtitles: segment.subtitles.map(({ range, timeline }) => ({
					range,
					timeline: shift(timeline),
				})),
			},
		],
	};
	const timedCaptions = await planSemanticCaptions({
		input: imported,
		skill,
		signal,
		model: async () => {
			throw new Error("已对齐字幕不可交给模型重新分卡");
		},
	});
	expect(
		assembleSemanticTimeline({ ...imported, captions: timedCaptions })
			.segments[0].subtitles,
	).toEqual(imported.audioAlignment[0].subtitles);
	await expect(
		planSemanticCaptions({
			input,
			skill,
			signal,
			model: async () => ({
				captions: [
					{
						segmentId: "s",
						cards: [cards[0], cards[1], cards[2].slice(0, -1)],
					},
				],
			}),
		}),
	).rejects.toThrow("未逐字还原");
});
