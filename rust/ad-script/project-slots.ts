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

export function explicitProjectSlotScope(text: string) {
	if (/(?:默认|长期|固定|一律|每次|每一条|所有(?:视频|作品|剪辑)|设为.{0,18}(?:项目|工程)|(?:项目|工程).{0,12}(?:通用|共用|设置|档案))/u.test(text)) return true;
	return /(?:今后|以后|往后|后续|将来)/u.test(text) && !/(?:本次|这次|这一条|这条视频|这段|该段)/u.test(text);
}

export interface ProductionSlotChange {
	id: string;
	projectId: string;
	taskId: string;
	operationId: string;
	productionId?: string;
	mode: "remaining" | "new_version";
	slots: ProjectSlotRevision;
	confirmation: ProjectMemorySource;
}

export function slotChangeProduct(change: ProductionSlotChange, current: { productId: string; skuId: string }) {
	const productId = change.slots.productId ?? current.productId;
	const skuId = change.slots.skuId ?? (productId === current.productId ? current.skuId : undefined);
	return { productId, skuId, different: productId !== current.productId || skuId !== current.skuId };
}
