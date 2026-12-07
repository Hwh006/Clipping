export interface ManuscriptReference {
	messageId: string;
	revision: number;
}

export interface ProductionBinding {
	id: string;
	originProjectId?: string;
	/** Compatibility field used by older workbench records. */
	projectId?: string;
	targetProjectId?: string;
	taskId?: string;
	sourceMessageId: string;
	copy?: string;
	manuscriptSlot?: ManuscriptReference & { projectId?: string };
	pending?: { runId: string };
}

export function productionTarget(record: ProductionBinding) {
	return record.targetProjectId ?? record.projectId;
}

/** A production launched from one project can now be open in its own editor. */
export function projectForProductionView(chat: {
	selectedProjectId: string;
	projectIds: readonly string[];
	currentProductionId?: string;
	productions?: Readonly<Record<string, ProductionBinding>>;
} | null | undefined, openedProjectId: string) {
	if (!chat) return openedProjectId;
	const selected = chat.selectedProjectId;
	const active = chat.currentProductionId && chat.productions?.[chat.currentProductionId];
	if (active && active.taskId && active.originProjectId === selected &&
		productionTarget(active) === openedProjectId && chat.projectIds.includes(openedProjectId))
		return openedProjectId;
	return selected;
}

export function chooseProduction<T extends ProductionBinding>({
	records,
	selected,
	projectId,
	pendingRunId,
}: {
	records: readonly T[];
	selected?: string;
	projectId: string;
	pendingRunId?: string;
}): T | undefined {
	if (pendingRunId) {
		return records.find(
			(record) => record.pending?.runId === pendingRunId &&
				(productionTarget(record) ?? record.originProjectId) === projectId,
		);
	}
	const matches = records.filter((record) => productionTarget(record) === projectId);
	return matches.find(({ id }) => id === selected) ??
		(matches.length === 1 ? matches[0] : undefined);
}

export function bindCreatedProduction<T extends ProductionBinding>(
	record: T,
	receipt: { projectId: string; runId: string; status: string; value: { id?: string } | null },
): T {
	const target = receipt.value?.id;
	if (receipt.status !== "completed" || !target ||
		receipt.runId !== record.id ||
		(record.originProjectId && receipt.projectId !== record.originProjectId) ||
		(productionTarget(record) && productionTarget(record) !== target))
		throw new Error("项目创建回执与原制作任务不符。");
	return { ...record, projectId: target, targetProjectId: target };
}

export function resolveProductionManuscript<T>({
	productionId,
	records,
	saved,
	legacy,
}: {
	productionId?: string;
	records: readonly ProductionBinding[];
	saved?: T;
	legacy?: T;
}): { manuscript?: T; ambiguous: boolean } {
	if (saved || !legacy)
		return { manuscript: saved, ambiguous: false };
	// A pre-migration project-wide manuscript has no task key. Reuse it
	// only when there are no competing productions in that project.
	const [only] = records;
	if (!records.length || (records.length === 1 && only.id === productionId && !only.copy))
		return { manuscript: legacy, ambiguous: false };
	return { ambiguous: true };
}

export function semanticTaskIdentity(productionId: string, skuId: string) {
	return `semantic-${productionId}:${skuId}`;
}

export function productionMaterialAvailability(asset: {
	status: string;
	publishedRunId: string | null;
	outputKind?: string | null;
	indexSegments?: readonly { usability: string }[];
}) {
	const published = Boolean(asset.publishedRunId && asset.outputKind === "clip_index");
	const searchable = published && (asset.indexSegments === undefined ||
		asset.indexSegments.some(({ usability }) => usability !== "unusable"));
	if (searchable) return asset.status === "failed" ? "previous_index" : "published";
	if (asset.status === "failed") return "parse_failed";
	return published ? "published_empty" : "unpublished";
}
