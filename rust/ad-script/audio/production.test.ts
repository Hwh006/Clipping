import { describe, expect, test } from "bun:test";
import { buildProductionAudioAlignment, narrationCredentialNowConfigured, regenerationPictureOrdinals, requestsSubtitleRegeneration } from "./production";

describe("continuous narration production", () => {
	test("saved tasks can retry a missing credential once the service reads it", () => {
		const legacy = { reason: "请先在 AI 服务设置中配置百炼 API Key。" };
		expect(narrationCredentialNowConfigured(legacy, false)).toBe(false);
		expect(narrationCredentialNowConfigured(legacy, true)).toBe(true);
		expect(narrationCredentialNowConfigured({ ...legacy, code: "NOT_CONFIGURED" }, true)).toBe(true);
		expect(narrationCredentialNowConfigured({ reason: "百炼鉴权失败，请检查 API Key 和服务地域。", code: "AUTHENTICATION" }, true)).toBe(false);
		expect(narrationCredentialNowConfigured(undefined, true)).toBe(false);
	});
	test("uses one contiguous footage window between caption groups while retaining the spoken pause", () => {
		const segments = ["厨房剪刀", "拿取方便"].map((text, index) => ({
			id: `s${index}`, text, range: { start: index * 4, end: (index + 1) * 4 },
			criteriaRevision: 1, targets: [], meaning: text,
		}));
		const captions = segments.map(row => ({ segmentId: row.id, ranges: [row.range] }));
		const placements = [
			{ range: segments[0].range, timing: "aligned" as const, timeline: { startSec: 0.1, endSec: 0.7 } },
			{ range: segments[1].range, timing: "aligned" as const, timeline: { startSec: 1, endSec: 1.7 } },
		];
		const { alignment, unplacedSegments } = buildProductionAudioAlignment({ captions, segments, placements, durationSec: 2, minimumSeconds: 1 / 120000 });
		expect(unplacedSegments).toEqual([]);
		expect(alignment.map(row => row.timeline)).toEqual([{ startSec: 0, endSec: 1 }, { startSec: 1, endSec: 2 }]);
		expect(alignment.flatMap(row => row.subtitles)).toEqual(placements);
	});
	test("keeps the original range of an unresolved card between touching aligned cards", () => {
		const segments = ["厨房剪刀", "磁吸收纳", "拿取方便"].map((text, index) => ({
			id: `s${index}`, text, range: { start: index * 4, end: (index + 1) * 4 },
			criteriaRevision: 1, targets: [], meaning: text,
		}));
		const captions = segments.map(row => ({ segmentId: row.id, ranges: [row.range] }));
		const result = buildProductionAudioAlignment({ captions, segments, durationSec: 2, minimumSeconds: 1 / 120000,
			placements: [
				{ range: segments[0].range, timing: "aligned", timeline: { startSec: 0, endSec: 1 } },
				{ range: segments[1].range, timing: "pending" },
				{ range: segments[2].range, timing: "aligned", timeline: { startSec: 1, endSec: 2 } },
			] });
		expect(result.unplacedSegments).toEqual(["s1"]);
		expect(result.alignment.map(row => row.segmentId)).toEqual(["s0", "s2"]);
	});
	test("distinguishes existing-caption regeneration and scoped replacements from an ambiguous edit", () => {
		expect(requestsSubtitleRegeneration("按现有字幕重新生成一条视频，只替换第二段画面")).toBe(true);
		expect(requestsSubtitleRegeneration("怎么根据字幕重新生成一条视频？")).toBe(false);
		expect(regenerationPictureOrdinals("按现有字幕重新生成一条视频，只替换第二段画面", 4)).toEqual(new Set([2]));
		expect(regenerationPictureOrdinals("重剪开头和最后一段画面", 4)).toEqual(new Set([1, 4]));
		expect(regenerationPictureOrdinals("重新生成全部画面", 4)).toBe("all");
		expect(regenerationPictureOrdinals("调整第八段画面", 4)).toBe("ambiguous");
	});
});
