import type { EditorCore } from "@/core";
import type { TProjectSettings } from "@/project/types";
import { storageService } from "@/services/storage/service";
import { describeScene, timelineRevision } from "./receipt";
import { canonical } from "../../../../../rust/ad-script/tool-registry";

/** Restore only the settings changed by the source operation. */
export function reverseSettings({ before, after, current }: {
	before: TProjectSettings; after: TProjectSettings; current: TProjectSettings;
}) {
	const restored = { ...current };
	const fields: (keyof TProjectSettings)[] = ["fps", "canvasSize", "canvasSizeMode", "lastCustomCanvasSize", "originalCanvasSize", "background"];
	for (const key of fields) {
		if (canonical(before[key]) === canonical(after[key])) continue;
		if (canonical(current[key]) !== canonical(after[key]) && canonical(current[key]) !== canonical(before[key]))
			throw Error("原操作修改的工程设置又有变更，请核对后再恢复。");
		Object.assign(restored, { [key]: before[key] });
	}
	return restored;
}

/** The removed scene and the receipt on the retained scene are saved atomically in one project record. */
export async function rollbackGeneratedScene(input: {
	editor: EditorCore; projectId: string; operationId: string; sourceId: string;
	sceneId: string; priorSceneId: string; expectedRevision: string; priorSettings: TProjectSettings;
	mayWrite: boolean;
}) {
	const { editor, projectId, sceneId, priorSceneId } = input;
	const loaded = await storageService.loadProject({ id: projectId });
	if (!loaded || editor.project.getActiveOrNull()?.metadata.id !== projectId) return;
	const stored = loaded.project;
	const prior = stored.scenes.find((s) => s.id === priorSceneId);
	const source = stored.scenes.find((s) => s.id === sceneId);
	const beforeScenes = editor.scenes.getScenes();
	const keep = beforeScenes.find((s) => s.id === priorSceneId);
	const target = beforeScenes.find((s) => s.id === sceneId);
	if (!prior || !keep || sceneId === priorSceneId) return;
	const receipt = prior.tracks.main.adRollback;
	if (!source && !target && receipt?.operationId === input.operationId && receipt.sourceId === input.sourceId &&
		receipt.sceneId === sceneId && receipt.revision === timelineRevision(prior.tracks) && receipt.revision === timelineRevision(keep.tracks))
		return describeScene({ scene: prior, assets: editor.media.getAssets() });
	if (!input.mayWrite || !source || !target) return;
	const wrote = source.tracks.main.adGeneration;
	if (!wrote?.settings || wrote.operationId !== input.sourceId || wrote.revision !== input.expectedRevision ||
		timelineRevision(target.tracks) !== wrote.revision || timelineRevision(source.tracks) !== wrote.revision ||
		timelineRevision(prior.tracks) !== timelineRevision(keep.tracks))
		throw Error("目标场景或原执行记录已改变，请核对恢复范围。");
	const beforeSettings = editor.project.getActive().settings;
	if (canonical(beforeSettings) !== canonical(stored.settings)) throw Error("有尚未保存的工程设置，请保存后再核对。");
	const settings = reverseSettings({ before: input.priorSettings, after: wrote.settings, current: beforeSettings });
	const marker = { operationId: input.operationId, sourceId: input.sourceId, sceneId, revision: timelineRevision(keep.tracks) };
	const restored = { ...keep, tracks: { ...keep.tracks, main: { ...keep.tracks.main, adRollback: marker } } };
	const beforeActive = editor.scenes.getActiveScene().id;
	const activeSceneId = beforeActive === sceneId ? priorSceneId : beforeActive;
	const scenes = beforeScenes.filter((s) => s.id !== sceneId).map((s) => s.id === priorSceneId ? restored : s);
	editor.scenes.setScenes({ scenes, activeSceneId });
	await editor.project.updateSettings({ settings, pushHistory: false });
	await editor.scenes.switchToScene({ sceneId: activeSceneId });
	try {
		await editor.project.saveCurrentProject({ throwOnError: true });
	} catch (error) {
		if (editor.project.getActiveOrNull()?.metadata.id === projectId && editor.scenes.getScenes() === scenes &&
			canonical(editor.project.getActive().settings) === canonical(settings)) {
			editor.scenes.setScenes({ scenes: beforeScenes, activeSceneId: beforeActive });
			await editor.project.updateSettings({ settings: beforeSettings, pushHistory: false });
			await editor.scenes.switchToScene({ sceneId: beforeActive });
		}
		throw error;
	}
	const saved = (await storageService.loadProject({ id: projectId }))?.project;
	const checked = saved?.scenes.find((s) => s.id === priorSceneId);
	if (!checked || checked.tracks.main.adRollback?.operationId !== input.operationId || saved?.scenes.some((s) => s.id === sceneId))
		throw Error("已提交的工程恢复结果待核实。");
	return describeScene({ scene: checked, assets: editor.media.getAssets() });
}
