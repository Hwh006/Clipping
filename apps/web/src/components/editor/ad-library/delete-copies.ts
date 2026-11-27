import type { EditorCore } from "@/core";
import type { TProject } from "@/project/types";
import { storageService } from "@/services/storage/service";
import { hasMediaId } from "@/timeline/element-utils";
import { getProjectDurationFromScenes } from "@/timeline/scenes";
import type { SceneTracks } from "@/timeline";
import { api } from "./client";

function timelineEdits({ project, ids }: { project: TProject; ids: Set<string> }) {
	const removed: string[] = [];
	function prune<T extends SceneTracks["main"] | SceneTracks["overlay"][number] | SceneTracks["audio"][number]>(track: T): T {
		const elements = track.elements.filter((element) => {
			if (!hasMediaId(element) || !ids.has(element.mediaId)) return true;
			removed.push(element.id);
			return false;
		});
		return elements.length === track.elements.length ? track : { ...track, elements };
	}
	const scenes = project.scenes.map((scene) => {
		const { tracks } = scene;
		const before = removed.length;
		const next = { main: prune(tracks.main), overlay: tracks.overlay.map(prune), audio: tracks.audio.map(prune) };
		return removed.length === before ? scene : { ...scene, tracks: next, updatedAt: new Date() };
	});
	return { scenes, removed };
}

interface CopyScope {
	editor: EditorCore;
	projectId: string;
	localIds: string[];
	catalogIds: string[];
	sourceUrls: string[];
}
export async function readMediaUsage({ editor, projectId, localIds, catalogIds, sourceUrls }: CopyScope) {
	const projects = await storageService.loadAllProjects();
	const active = editor.project.getActiveOrNull();
	return (await Promise.all(projects.map(async (saved) => {
		const project = saved.metadata.id === active?.metadata.id
			? { ...saved, scenes: editor.scenes.getScenes() } : saved;
		const media = catalogIds.length ? await storageService.listMediaMetadata(project.metadata.id) : [];
		const ids = new Set(project.metadata.id === projectId ? localIds : []);
		for (const item of media) {
			const assetId = item.adLibraryAssetId ?? item.adSource?.sourceAssetId ?? "";
			if (catalogIds.includes(assetId) || sourceUrls.includes(item.adSource?.sourceUrl ?? ""))
				ids.add(item.id);
		}
		return { project, ids, ...timelineEdits({ project, ids }) };
	}))).filter(({ ids }) => ids.size > 0);
}

export function mediaUsageSignature(items: Awaited<ReturnType<typeof readMediaUsage>>) {
	return JSON.stringify(items.map(({ project, ids, removed }) =>
		[project.metadata.id, [...ids].sort(), [...removed].sort()]).sort(([a], [b]) => String(a).localeCompare(String(b))));
}

export async function deleteMediaCopies(scope: CopyScope & { approvedUsage?: string }) {
	const { editor, projectId, catalogIds, approvedUsage } = scope;
	const usage = await readMediaUsage(scope);
	if (approvedUsage === undefined && editor.project.getActiveOrNull()?.metadata.id !== projectId)
		throw new Error("项目已切换，请在原项目重试。");
	if (approvedUsage !== undefined && mediaUsageSignature(usage) !== approvedUsage)
		throw new Error("素材或时间轴引用已变化，请重新确认删除。");
	
	const affected = usage.filter(({ removed }) => removed.length);
	if (affected.length && approvedUsage === undefined) {
		const details = affected.map(({ project, removed }) =>
			`${project.metadata.name}（${removed.length} 个时间轴片段）`).join("\n");
		if (!window.confirm(`以下项目的时间轴正在使用所选素材：\n${details}\n\n确认永久删除 OpenCut 保存的副本及这些时间轴片段？`))
			return false;
	}
	const latest = await readMediaUsage(scope);
	if (mediaUsageSignature(usage) !== mediaUsageSignature(latest))
		throw new Error("素材或时间轴引用已变化，请重新确认删除。");
	if (catalogIds.length)
		await api.command({ projectId, name: "deleteLibraryAssets", input: { assetIds: catalogIds, confirmed: true } });

	for (const { project, ids, scenes, removed } of latest) {
		const id = project.metadata.id;
		const active = editor.project.getActiveOrNull();
		if (active?.metadata.id === id) {
			const edit = timelineEdits({ project: { ...active, scenes: editor.scenes.getScenes() }, ids });
			if (edit.removed.length) {
				editor.scenes.setScenes({ scenes: edit.scenes });
				await editor.save.flush();
				await editor.project.saveCurrentProject({ throwOnError: true });
			}
			const assets = editor.media.getAssets();
			editor.media.setAssets({ assets: assets.filter((asset) => !ids.has(asset.id)) });
			for (const asset of assets.filter((asset) => ids.has(asset.id))) {
				if (asset.url) URL.revokeObjectURL(asset.url);
				if (asset.thumbnailUrl) URL.revokeObjectURL(asset.thumbnailUrl);
			}
			editor.command.clear();
		} else if (removed.length) {
			await storageService.saveProject({
				project: { ...project, scenes, metadata: {
					...project.metadata,
					updatedAt: new Date(),
					duration: getProjectDurationFromScenes({ scenes }),
				} },
				expectedUpdatedAt: project.metadata.updatedAt.toISOString(),
			});
		}
		for (const mediaId of ids) await storageService.deleteMediaAsset({ projectId: id, id: mediaId });
	}
	return true;
}
