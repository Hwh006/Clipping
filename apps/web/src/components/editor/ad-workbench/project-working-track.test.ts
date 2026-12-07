import { expect, test } from "bun:test";
import type { EditorCore } from "@/core";
import { describeScene } from "@/lib/ad-timeline/receipt";
import { buildSemanticSubtitle } from "@/lib/ad-timeline/semantic-elements";
import { buildElementFromMedia } from "@/timeline/element-utils";
import { buildEmptyTrack } from "@/timeline/placement/track-factory";
import { buildDefaultScene } from "@/timeline/scenes";
import { mediaTime, TICKS_PER_SECOND } from "@/wasm";
import { readProjectFacts } from "./project-facts";

test("工作轨独立读取字幕元素，删掉该段画面后仍返回实际文字与时码", async () => {
	const scene = buildDefaultScene({ name: "当前版", isMain: true });
	const track = buildEmptyTrack({ id: "captions", type: "text" });
	const subtitle = buildSemanticSubtitle({
		card: { range: { start: 0, end: 2 }, timeline: { startSec: 1, endSec: 3 } },
		content: "省力", rowId: "seg", canvas: { width: 1280, height: 720 },
	});
	track.elements.push(subtitle);
	scene.tracks.overlay.push(track);
	const picture = buildElementFromMedia({
		mediaType: "video", mediaId: "clip", name: "镜头",
		startTime: mediaTime({ ticks: TICKS_PER_SECOND }), duration: mediaTime({ ticks: 2 * TICKS_PER_SECOND }),
	});
	if (picture.type !== "video") throw Error("缺少视频元素");
	scene.tracks.main.elements.push({ ...picture, id: "shot", ad: { role: "picture", rowId: "seg" } });
	const editor = {
		project: { getActiveOrNull: () => ({ metadata: { id: "p" } }) },
		scenes: { getActiveSceneOrNull: () => scene },
		media: { getAssets: () => [] },
	} as unknown as EditorCore;
	const locate = (atSec: number) => readProjectFacts({
		editor, name: "project_locate", projectId: "p", args: { kind: "working_track", atSec },
	});
	expect(await locate(1)).toMatchObject({ status: "completed", value: { total: 2 } });
	expect(describeScene({ scene, assets: [] }).shots[0].subtitles).toHaveLength(1);

	scene.tracks = { ...scene.tracks, main: { ...scene.tracks.main, elements: [] } };
	expect(await locate(1)).toMatchObject({ status: "completed", value: {
		basis: "live-editor", total: 1,
		rows: [{ type: "subtitle", segmentId: "seg", elementId: subtitle.id, text: "省力", start: 1, duration: 2 }],
	} });
	expect(await locate(3)).toMatchObject({ status: "completed", value: { total: 0 } });
	expect(describeScene({ scene, assets: [] }).shots).toHaveLength(0);
});
