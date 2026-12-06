import type { ProjectMemorySource } from "./project-memory";

export interface ProjectSlots {
	productId?: string;
	skuId?: string;
	assetScope?: { allowedAssetIds?: string[]; excludedAssetIds?: string[] };
}

export interface ProjectSlotRevision extends ProjectSlots {
	revision: number;
	source: ProjectMemorySource;
}

export function mergeProjectAssetScope(project: ProjectSlots["assetScope"], task: ProjectSlots["assetScope"]) {
	const includeProject = project?.allowedAssetIds;
	const includeTask = task?.allowedAssetIds;
	const allowed = includeProject && includeTask ? includeTask.filter(id => includeProject.includes(id)) : includeTask ?? includeProject;
	const excludedAssetIds = [...new Set([...(project?.excludedAssetIds ?? []), ...(task?.excludedAssetIds ?? [])])];
	const allowedAssetIds = allowed?.filter(id => !excludedAssetIds.includes(id));
	return { allowedAssetIds, excludedAssetIds, blocked: Boolean(allowed && !allowedAssetIds?.length) };
}
