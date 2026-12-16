import type { SemanticVideoVersion } from "./semantic-cut";

const selectors = ["current", "latest", "version", "live", "available"] as const;

export const timelineReadInputSchema = {
	type: "object",
	additionalProperties: false,
	required: ["projectId"],
	properties: {
		projectId: { type: "string", minLength: 1 },
		sceneId: { type: "string", minLength: 1, description: "旧调用形态的场景 ID" },
		taskId: { type: "string", minLength: 1, description: "已确认的语义剪辑任务 ID" },
		selector: {
			enum: [...selectors],
			description: "current 为正在查看的保存版，latest 为任务最新保存版，version 为明确版号，live 为工作轨道，available 为可选任务与版本",
		},
		version: { type: "integer", minimum: 1 },
	},
	oneOf: [
		{ required: ["sceneId"], not: { anyOf: [{ required: ["selector"] }, { required: ["taskId"] }, { required: ["version"] }] } },
		{ required: ["selector", "taskId", "version"], properties: { selector: { const: "version" } }, not: { required: ["sceneId"] } },
		{ required: ["selector", "taskId"], properties: { selector: { enum: ["current", "latest"] } }, not: { anyOf: [{ required: ["sceneId"] }, { required: ["version"] }] } },
		{ required: ["selector"], properties: { selector: { enum: ["live", "available"] } }, not: { anyOf: [{ required: ["sceneId"] }, { required: ["version"] }] } },
	],
};

export type TimelineReadInput = { projectId: string } & (
	| { sceneId: string; selector?: undefined }
	| { selector: "current" | "latest"; taskId: string }
	| { selector: "version"; taskId: string; version: number }
	| { selector: "live" | "available"; taskId?: string }
);

export function parseTimelineReadInput(input: Record<string, unknown>): TimelineReadInput | undefined {
	const { projectId, sceneId, taskId, selector, version } = input;
	if (!identity(projectId)) return;
	if (Object.keys(input).some((key) => !Object.hasOwn(timelineReadInputSchema.properties, key))) return;
	if (selector === undefined) {
		if (identity(sceneId) && taskId === undefined && version === undefined) return { projectId, sceneId };
		return;
	}
	if (sceneId !== undefined || (taskId !== undefined && !identity(taskId))) return;
	if (selector === "version") {
		if (identity(taskId) && typeof version === "number" && Number.isSafeInteger(version) && version > 0)
			return { projectId, selector, taskId, version };
		return;
	}
	if (version !== undefined) return;
	if ((selector === "current" || selector === "latest") && identity(taskId))
		return { projectId, selector, taskId };
	if (selector === "live" || selector === "available") return { projectId, selector, taskId };
}

function identity(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

export type SourceAvailability = "available" | "unavailable" | "unknown";

export function projectSavedTimeline(version: SemanticVideoVersion<unknown>, { pictureRequirements = false } = {}) {
	const actualBySegment = new Map(version.segmentElements.map((row) => [row.segmentId, row]));
	return {
		kind: "saved-version" as const,
		projectId: version.arrangement.projectId,
		taskId: version.arrangement.taskId,
		sceneId: version.sceneId,
		version: version.number,
		revision: version.revision,
		operationId: version.operationId,
		copyRevision: version.arrangement.copy.revision,
		segments: version.arrangement.segments.map((segment) => {
			const selectedById = new Map(segment.selection.pictures.map((picture) => [picture.id, picture]));
			const actual = actualBySegment.get(segment.id);
			return {
				id: segment.id,
				text: segment.text,
				range: segment.range,
				timeline: segment.timeline,
				pictures: (actual?.pictures ?? []).map((item) => {
					const selected = selectedById.get(item.pictureId);
					const targetIds = pictureRequirements ? new Set([
						...(selected?.targetIds ?? []),
						...segment.selection.coverage.flatMap(coverage =>
							"pictureIds" in coverage && coverage.pictureIds.includes(item.pictureId) ? [coverage.targetId] : []),
					]) : undefined;
					return {
						pictureId: item.pictureId,
						elementId: item.elementId,
						assetId: item.source.assetId,
						clipId: item.source.clipId,
						skuId: item.source.skuId,
						sourceFingerprint: item.source.sourceFingerprint,
						publishedRunId: item.source.publishedRunId,
						sourceName: selected?.source.sourceName ?? "未记录原片名",
						description: selected?.description ?? "",
						reason: selected?.reason ?? "",
						...(targetIds && { requirements: segment.targets
							.filter(target => targetIds.has(target.id) && target.description.trim())
							.map(({ id, description }) => ({ id, description })) }),
						sourceIn: item.source.sourceIn,
						sourceOut: item.source.sourceOut,
						timeline: item.timeline,
					};
				}),
				subtitles: (actual?.subtitles ?? []).map((item) => ({
					...item,
					text: version.arrangement.copy.text.slice(item.range.start, item.range.end),
				})),
				gaps: segment.selection.coverage.flatMap((item) =>
					item.status === "missing" || item.status === "partial" || item.status === "blocked"
						? [{
							targetId: item.targetId,
							status: item.status,
							description: segment.targets.find((target) => target.id === item.targetId)?.description ?? "",
							detail: item.detail,
						}]
						: [],
				),
			};
		}),
	};
}
