import {
	validCopyRange,
	validateSemanticSegments,
	type CopyRange,
	type PictureTarget,
	type SemanticCopy,
	type SemanticSegment,
} from "./semantic-cut";

const targetFields = {
	description: { type: "string" },
	quote: { type: ["string", "null"] },
	level: { type: "string", enum: ["must", "support", "flexible"] },
	tags: { type: "array", items: { type: "string" } },
	searchTerms: { type: "array", items: { type: "string" } },
};
const segmentFields = {
	id: { type: "string" },
	text: { type: "string" },
	meaning: { type: "string" },
	targets: {
		type: "array",
		items: {
			type: "object",
			additionalProperties: false,
			required: Object.keys(targetFields),
			properties: targetFields,
		},
	},
	catalogTags: { type: "boolean", enum: [true] },
	duration: { type: ["number", "null"] },
	start: { type: ["integer", "null"] },
	end: { type: ["integer", "null"] },
	contextSegmentIds: { type: "array", items: { type: "string" } },
};

export const semanticCopySchema = {
	type: "object",
	additionalProperties: false,
	required: ["segments"],
	properties: {
		segments: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: Object.keys(segmentFields),
				properties: segmentFields,
			},
		},
	},
};

export interface StoryboardProductionRequest {
	taskId: string;
	sourceMessageId: string;
	text: string;
}

export interface SemanticCopyInput {
	productionRequest?: StoryboardProductionRequest;
	visualMemory?: import("./production-memory-conflict").ProductionVisualMemory;
	copy: SemanticCopy;
	criteriaRevision: number;
	catalogTags: string[];
	shotRequests: { description: string; range?: CopyRange }[];
}

export class VisualNeedLocationError extends Error {
	constructor(
		readonly index: number,
		readonly candidates: CopyRange[],
	) {
		super(
			candidates.length > 1
				? "画面要求对应多处相同原文，请指定位置。"
				: "画面要求无法按当前范围定位，请核对采用稿位置。",
		);
	}
}

/** Match the exact quote first and let a caller-supplied range resolve identical occurrences. */
export function visualNeedRanges(
	copy: Pick<SemanticCopy, "text" | "visualNeeds">,
): CopyRange[] {
	return (copy.visualNeeds ?? []).map(({ line, range }, index) => {
		if (
			range &&
			validCopyRange(copy.text, range) &&
			copy.text.slice(range.start, range.end) === line
		)
			return range;
		const positions: CopyRange[] = [];
		for (
			let start = line.trim() ? copy.text.indexOf(line) : -1;
			start >= 0;
			start = copy.text.indexOf(line, start + 1)
		) {
			const candidate = { start, end: start + line.length };
			if (validCopyRange(copy.text, candidate)) positions.push(candidate);
		}
		if (range || positions.length !== 1)
			throw new VisualNeedLocationError(index, positions);
		return positions[0];
	});
}

function record(value: unknown): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("文案理解输出必须是对象。");
	return value as Record<string, unknown>;
}

function string(value: unknown): string {
	if (typeof value !== "string" || !value.trim())
		throw new Error("文案理解输出缺少必填文本。");
	return value;
}

export function selectableSemanticCatalogTags(catalogTags: readonly string[]) {
	return catalogTags.filter((tag) =>
		!tag.startsWith("内容类别/") || /^内容类别\/(操作呈现|展示呈现)\/.+/u.test(tag),
	);
}

export function readSemanticCopy(
	raw: unknown,
	input: SemanticCopyInput,
): SemanticSegment[] {
	const { copy, catalogTags } = input;
	const ranges = visualNeedRanges(copy);
	const { segments: proposed } = record(raw);
	if (!Array.isArray(proposed) || !proposed.length || proposed.length > 150)
		throw new Error("文案理解未返回有效的语义分段。");
	const availableTags = new Set(selectableSemanticCatalogTags(catalogTags));
	const segments: SemanticSegment[] = [];
	let start = 0;
	for (const value of proposed) {
		const row = record(value);
		const { targets, contextSegmentIds } = row;
		const id = string(row.id);
		const text = string(row.text);
		if (
			row.catalogTags !== true ||
			!Array.isArray(targets) ||
			!targets.length ||
			targets.length > 100 ||
			(contextSegmentIds != null &&
				(!Array.isArray(contextSegmentIds) ||
					contextSegmentIds.some((id) => typeof id !== "string")))
		)
			throw new Error(`文案段 ${id} 的标签声明、画面目标或指代无效。`);
		// Model offsets are advisory. The host computes ranges against the original text.
		const end = start + text.length;
		segments.push({
			id,
			criteriaRevision: input.criteriaRevision,
			text,
			range: { start, end },
			meaning: string(row.meaning),
			...(contextSegmentIds?.length ? { contextSegmentIds } : {}),
			targets: targets.map((value, index): PictureTarget => {
				const { description, level, tags, quote, searchTerms } = record(value);
				if (
					(level !== "must" && level !== "support" && level !== "flexible") ||
					!Array.isArray(tags) ||
					tags.some((tag) => typeof tag !== "string" || !availableTags.has(tag))
				)
					throw new Error(
						`文案段 ${id} 的画面目标使用了无效档位或目录外标签。`,
					);
				if (searchTerms !== undefined && (
					!Array.isArray(searchTerms) || searchTerms.length > 8 ||
					searchTerms.some((term) => typeof term !== "string" || !term.trim() || term.trim().length > 100)
				))
					throw new Error(`文案段 ${id} 的画面目标检索词无效。`);
				const quoteStart = typeof quote === "string" && quote.trim() ? text.indexOf(quote) : -1;
				if (quote != null && (typeof quote !== "string" || quoteStart < 0 || text.indexOf(quote, quoteStart + 1) >= 0))
					throw new Error(`文案段 ${id} 的画面目标引用需要能唯一定位到段内原文。`);
				return {
					id: `${id}:target:${index + 1}`,
					description: string(description),
					level,
					tags,
					...(searchTerms && { searchTerms: [...new Set(searchTerms.map((term) => term.trim()))] }),
					...(typeof quote === "string" && { quote }),
				};
			}),
		});
		start = end;
	}
	validateSemanticSegments(copy, segments);
	for (const { description, range } of input.shotRequests) {
		if (
			!description.trim() ||
			(range && !validCopyRange(copy.text, range)) ||
			!segments.some(
				(segment) =>
					(!range ||
						(segment.range.start <= range.start &&
							segment.range.end >= range.end)) &&
					segment.targets.some(
						(target) =>
							target.level === "must" && target.description === description,
					),
			)
		)
			throw new Error(
				`缺少用户指定的画面要求「${description}」，请核对其所属文案段。`,
			);
	}

	for (const range of ranges) {
		if (
			!segments.some(
				(segment) =>
					range.start >= segment.range.start && range.end <= segment.range.end,
			)
		)
			throw new Error(
				`一项完整实拍要求跨文案段，请重新核对原文 ${range.start}–${range.end} 的分段。`,
			);
	}
	for (const segment of segments) {
		const required = ranges.flatMap((range, index) =>
			range.start >= segment.range.start && range.end <= segment.range.end
				? [{ description: copy.visualNeeds![index].requirement, index }]
				: [],
		);
		for (const requirement of required) {
			const target = segment.targets.find(
				(target) =>
					target.level === "must" &&
					target.description === requirement.description &&
					!input.shotRequests.some(
						({ description }) => description === target.description,
					) &&
					!target.visualNeedIndices?.length,
			);
			if (target)
				target.visualNeedIndices = [
					...(target.visualNeedIndices ?? []),
					requirement.index,
				];
			else
				segment.targets.push({
					id: `${segment.id}:visual-need:${requirement.index + 1}`,
					description: requirement.description,
					level: "must",
					tags: [],
					visualNeedIndices: [requirement.index],
				});
		}
	}
	return segments;
}
