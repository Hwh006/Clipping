import type { EditorCore } from "@/core";
import type { MediaAsset } from "@/media/types";
import type { TProjectSettings } from "@/project/types";
import type { SceneTracks, TScene } from "@/timeline/types";
import { describeScene } from "./receipt";

export interface CutExportSnapshot {
	tracks: SceneTracks;
	mediaAssets: MediaAsset[];
	settings: TProjectSettings;
	revision: string;
	filename: string;
	resourceUrls?: string[];
}

/** Read the same export conditions for chat and for the confirmed snapshot. */
export function inspectAdExport({
	scene,
	assets,
}: {
	scene: TScene;
	assets: MediaAsset[];
}) {
	const { shots, revision } = describeScene({ scene, assets });
	const failed = shots.filter((shot) => shot.queryFailed);
	if (failed.length)
		throw new Error(
			`第 ${failed.map((shot) => shots.indexOf(shot) + 1).join("、")} 镜查询失败：${failed.map((shot) => shot.gapReason || "素材查询未完成").join("、")}。请在广告脚本中重试查询。`,
		);
	if (!shots.length) throw new Error("当前广告时间线没有可导出的分镜。");
	const required = new Set<string>();
	for (const track of [
		scene.tracks.main,
		...scene.tracks.audio,
		...scene.tracks.overlay,
	])
		for (const el of track.elements)
			if ("mediaId" in el) required.add(el.mediaId);
	const referenced = assets.filter((asset) => required.has(asset.id));
	if (referenced.length !== required.size)
		throw new Error("确认版本引用的素材不齐，请补回素材后导出。");
	return { shots, revision, referenced };
}

/** Native commands use immutable tracks, File bytes and replacement settings.
 * Hold private URLs for this job so deleting a live media item cannot revoke the export input. */
export function captureAdExport(input: EditorCore | {
	editor: EditorCore; source?: { scene: TScene; settings: TProjectSettings };
}): CutExportSnapshot | undefined {
	const { editor, source } = "editor" in input ? input : { editor: input, source: undefined };
	const scene = source?.scene ?? editor.scenes.getActiveScene();
	if (!scene.tracks.main.adSkuId) return;
	const { shots, revision, referenced } = inspectAdExport({
		scene,
		assets: editor.media.getAssets(),
	});
	const project = editor.project.getActive();
	const title = scene.name.replace(/\s*·\s*广告初剪$/, "").trim() || "广告";
	const label = shots.some((shot) => shot.gap) ? "初剪" : "成片";
	return {
		tracks: scene.tracks,
		settings: structuredClone(source?.settings ?? project.settings),
		revision,
		mediaAssets: referenced.map((asset) => ({
			...asset,
			url: URL.createObjectURL(asset.file),
		})),
		filename: `${title}-${label}-${revision}`.replace(/[<>:"/\\|?*]/g, "-"),
	};
}

export { releaseAdExport } from "./export-store";
