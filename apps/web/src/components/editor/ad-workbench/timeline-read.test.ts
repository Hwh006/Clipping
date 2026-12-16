import { expect, test } from "bun:test";
import { mediaTimeFromSeconds } from "@/wasm";
import { buildDefaultScene } from "@/timeline/scenes";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { runEditorTool } from "@/lib/ad-runtime/host";
import { SEMANTIC_CUT_FORMAT, type VerifiedPicture } from "../../../../../../rust/ad-script/semantic-cut";
import { semanticEditRequest } from "../../../../../../rust/ad-script/semantic-edit-request";
import { describeSemanticVersion, type SavedSemanticVersion } from "./semantic-ledger";
import { resolveWorkbenchTimeline } from "./timeline-read";

const projectId = "project-A";
const taskId = "task-A";
const duration = { startSec: 0, endSec: 1 };
const settings = {
	canvasSize: { width: 1920, height: 1080 },
	background: { type: "color" as const, color: "#000000" },
	fps: { numerator: 30, denominator: 1 },
};

function version(number: number): SavedSemanticVersion {
	const scene = buildDefaultScene({ name: `Scene V${number}`, isMain: false });
	const text = "接着剪蟹。";
	const range = { start: 0, end: text.length };
	const segmentId = "crab";
	const picture: VerifiedPicture = {
		id: "crab-picture",
		description: "剪开蟹壳",
		reason: "可见实际切入",
		targetIds: ["cut-crab"],
		evidence: [],
		source: {
			sourceName: `crab-${number}.mp4`,
			sourceFingerprint: `crab-hash-${number}`,
			assetId: `crab-asset-${number}`,
			clipId: `crab-clip-${number}`,
			publishedRunId: `publish-${number}`,
			skuId: "sku",
			sourceIn: 2,
			sourceOut: 3,
		},
	};
	const revision = `saved-${number}`;
	const operationId = `write-${number}`;
	return {
		format: SEMANTIC_CUT_FORMAT,
		number, sceneId: scene.id, revision, operationId, createdAt: 0,
		snapshot: { scene, settings },
		arrangement: {
			format: SEMANTIC_CUT_FORMAT, projectId, taskId, revision: number,
			copy: { text, revision: 1, source: "user", retain: [], skuId: "sku" },
			segments: [{
				id: segmentId, criteriaRevision: 1, text, range, meaning: "食材剪切",
				targets: [
					{ id: "cut-crab", description: "剪蟹", level: "must", tags: [] },
					{ id: "show-result", description: "切后剖面", level: "support", tags: [] },
				],
				timeline: { ...duration, basis: "estimated" },
				subtitles: [{ range, timeline: duration }],
				pictures: [{ pictureId: picture.id, timeline: duration }],
				selection: {
					projectId, taskId, copyRevision: 1, segmentId, criteriaRevision: 1,
					pictures: [picture],
					coverage: [
						{ targetId: "cut-crab", status: "covered", pictureIds: [picture.id] },
						{ targetId: "show-result", status: "missing", detail: "没有最终剖面" },
					],
				},
			}],
		},
		segmentElements: [{
			segmentId,
			pictures: [{ pictureId: picture.id, elementId: `clip-${number}`, source: { ...picture.source, sourceIn: 2.01, sourceOut: 3.01 }, timeline: duration }],
			subtitles: [{ range, elementId: `text-${number}`, timeline: duration }],
		}],
	};
}

function fixture() {
	const versions = [version(1), version(2)];
	const active = structuredClone(versions[1].snapshot.scene);
	const time = (seconds: number) => mediaTimeFromSeconds({ seconds });
	active.tracks.main.elements.push({
		type: "video", id: "manual", mediaId: "manual-media", name: "manual.mp4", params: {},
		duration: time(2), startTime: time(4), trimStart: time(3), trimEnd: time(0),
	});
	const cards = versions.map(({ number, sceneId, operationId }) => ({ taskId, number, sceneId, operationId }));
	const reads: unknown[] = [];
	const originals: string[] = [];
	async function read(input: Record<string, unknown>, location?: { query: string }) {
		return resolveWorkbenchTimeline({ projectId, input: { projectId, ...input }, cards, allowedTaskId: taskId, location }, {
			sceneReader: async () => ({ scenes: [active], active, assets: async () => [] }),
			version: async (key) => {
				reads.push(key);
				return versions.find(({ number }) => number === key.number);
			},
			latest: async (key) => {
				reads.push(key);
				return versions.at(-1);
			},
			source: async (id) => {
				originals.push(id);
				return id === "crab-asset-1" ? "unavailable" : "available";
			},
		});
	}
	return { active, versions, read, reads, originals };
}

test("version details display the saved selection requirements associated with each picture", () => {
	const saved = version(2);
	const [segment] = saved.arrangement.segments;
	const [picture] = describeSemanticVersion(saved, { pictureRequirements: true })[0].pictures;
	expect(picture).toMatchObject({
		requirements: [{ id: "cut-crab", description: "剪蟹" }],
		description: "剪开蟹壳",
		reason: "可见实际切入",
		sourceIn: 2.01,
	});
	segment.selection.pictures[0].targetIds = [];
	expect(describeSemanticVersion(saved, { pictureRequirements: true })[0].pictures[0].requirements)
		.toEqual([{ id: "cut-crab", description: "剪蟹" }]);
	expect(describeSemanticVersion(saved)[0].pictures[0].requirements).toBeUndefined();
});

test("the host answers V1 from its saved picture and caption even with a different open V2 and missing original", async () => {
	const f = fixture();
	const initial = structuredClone(f.versions);
	const input = { projectId, taskId, selector: "version", version: 1 };
	const receipt = await runEditorTool({
		projectId, runId: "query", callId: "read-v1", entry: "chat", name: "timeline_get", input,
		execute: () => f.read(input, { query: "剪蟹" }),
	});
	expect(receipt.status).toBe("completed");
	expect(receipt.businessResult).toBe("partial");
	expect(receipt.value).toMatchObject({
		kind: "saved-version", version: 1, sceneId: f.versions[0].sceneId, revision: "saved-1", taskId,
		segments: [{
			id: "crab", text: "接着剪蟹。", range: { start: 0, end: 5 },
			pictures: [{ sourceName: "crab-1.mp4", sourceIn: 2.01, sourceOut: 3.01, sourceAvailability: "unavailable", elementId: "clip-1", timeline: duration }],
			subtitles: [{ text: "接着剪蟹。", elementId: "text-1" }],
			gaps: [{ targetId: "show-result", status: "missing" }],
		}],
	});
	expect(f.reads).toEqual([{ projectId, taskId, number: 1 }]);
	expect(f.originals).toEqual(["crab-asset-1"]);
	expect(f.versions).toEqual(initial);
});

test("read selectors distinguish the opened save, latest save and manually edited working tracks", async () => {
	const f = fixture();
	const revision = timelineRevision(f.active.tracks);
	expect(await f.read({ selector: "available" })).toMatchObject({ result: "success", value: { tasks: [{ taskId, versions: [{ number: 1 }, { number: 2 }] }] } });
	expect(await f.read({ taskId, selector: "current" })).toMatchObject({ result: "success", value: { kind: "saved-version", version: 2, revision: "saved-2" } });
	expect(await f.read({ taskId, selector: "latest" })).toMatchObject({ result: "success", value: { kind: "saved-version", version: 2 } });
	expect(await f.read({ taskId, selector: "live" })).toMatchObject({ result: "success", value: { kind: "live-timeline", sceneId: f.active.id, revision, shots: [{ segments: [{ elementId: "manual", start: 4, duration: 2, sourceIn: 3, sourceOut: 5 }] }] } });
	expect(await f.read({ sceneId: f.active.id })).toEqual({ result: "success", value: { id: f.active.id, name: f.active.name, updatedAt: f.active.updatedAt, tracks: f.active.tracks } });
	expect(timelineRevision(f.active.tracks)).toBe(revision);
	expect(f.versions).toHaveLength(2);
});

test("missing and inaccessible versions do not silently substitute a different scene or task", async () => {
	const f = fixture();
	expect(await f.read({ selector: "version", taskId: "unrelated", version: 1 })).toMatchObject({ result: "error" });
	expect(await f.read({ projectId: "project-B", selector: "version", taskId, version: 1 })).toMatchObject({ result: "error" });
	expect(await f.read({ selector: "live", taskId, version: 1 })).toMatchObject({ result: "error" });
	expect(f.reads).toEqual([]);
	expect(await f.read({ selector: "version", taskId, version: 7 })).toMatchObject({ result: "error", value: expect.stringContaining("V7") });
	expect(f.originals).toEqual([]);
});

test("source questions preserve the requested version and do not treat concept questions as reads", () => {
	expect(semanticEditRequest("查 V1 中剪蟹画面的原片")).toEqual({ kind: "sources", target: { query: "剪蟹" }, sourceVersion: 1 });
	expect(semanticEditRequest("查询当前工作时间线的原片")).toMatchObject({ kind: "sources", selector: "live", target: {} });
	expect(semanticEditRequest("查看最新版的原片")).toMatchObject({ kind: "sources", selector: "latest", target: {} });
	expect(semanticEditRequest("什么是粗剪")).toBeUndefined();
});

test("a unique manuscript phrase locates a saved segment with different evidence wording", async () => {
	const f = fixture();
	const [saved] = f.versions;
	const [segment] = saved.arrangement.segments;
	segment.selection.pictures[0].description = "金属刃合拢后硬质外壳分离";
	segment.targets[0].description = "看见外壳断开";
	segment.selection.coverage = segment.selection.coverage.filter(({ status }) => status === "covered");
	const request = { taskId, selector: "version", version: 1 };
	const receipt = await f.read(request, { query: "剪蟹" });
	expect(receipt.value).toMatchObject({
		kind: "saved-version", version: 1, locatedByManuscript: true,
		segments: [{ pictures: [{ sourceName: "crab-1.mp4" }] }],
	});
	segment.selection.coverage.push({ targetId: "show-result", status: "missing", detail: "找不到画面" });
	const missing = await f.read(request, { query: "剪蟹" });
	expect(missing.value).toMatchObject({ kind: "saved-version", segments: [{ pictures: [] }] });
});


test("reports the actual independent audio positions from the selected native or saved timeline", async () => {
	const f = fixture();
	const time = (seconds: number) => mediaTimeFromSeconds({ seconds });
	const take = {
		type: "audio" as const, sourceType: "upload" as const, id: "source-sound", name: "原声 · manual.mp4",
		mediaId: "manual-media", sourceVideoElementId: "manual", params: { volume: -9, muted: true },
		startTime: time(4), duration: time(2), trimStart: time(3), trimEnd: time(1), retime: { rate: 1.5 },
	};
	const track = { type: "audio" as const, id: "sound-track", name: "音轨", muted: false };
	f.versions[1].snapshot.scene.tracks.audio.push({ ...track, elements: [take] });
	f.active.tracks.audio.push({ ...track, elements: [{ ...take, startTime: time(6) }] });
	const audio = (startSec: number) => [{ trackId: track.id, muted: false, clips: [{
		elementId: take.id, mediaId: take.mediaId, sourceVideoElementId: take.sourceVideoElementId,
		startSec, durationSec: 2, trimStartSec: 3, trimEndSec: 1, speed: 1.5, muted: true, volumeDb: -9,
	}] }];
	expect(await f.read({ selector: "live", taskId })).toMatchObject({ value: { audioTracks: audio(6) } });
	expect(await f.read({ selector: "version", taskId, version: 2 })).toMatchObject({ value: { audioTracks: audio(4) } });
});
