import { codexModel } from "../../../../../../rust/ad-script/codex-model.mjs";
import type {
	AssetMatch,
	CandidateRange,
} from "../../../../../../rust/ad-script/types";

export type Sku = {
	skuId: string;
	productId: string;
	name: string;
	description: string;
	revision: number;
};
export type Product = {
	productId: string;
	name: string;
	category?: string;
	functions: string;
	uses: string;
	problemsSolved: string;
	sellingPoints: string;
	basicInfo: string;
	attachmentRefs: string[];
	skus: Sku[];
	revision: number;
	status: "active" | "inactive" | "deleted";
};
export type UploadCategory = "操作演示" | "产品展示";
export type Segment = {
	category?: UploadCategory | null;
	publishRevision?: string;
	sourceRef: string;
	segmentId: string;
	sourceAssetId: string;
	sourceInSec: number;
	sourceOutSec: number;
	inspectedIn?: number;
	inspectedOut?: number;
	previewRef: string;
	outputKind?: "clip_index";
	representativeAtSec?: number;
	modelOpeningTags: string[];
	openingTags: string[];
	openingMode: "auto" | "manual";
	openingRevision: number;
	skuId: string;
	tags: string[];
	description: string;
};
export type IndexSegment = {
	segmentId: string;
	fromSec: number;
	toSec: number;
	description: string;
	usability: "usable" | "degraded" | "unusable";
	reason: string | null;
	displayCount?: "single" | "multiple" | null;
	openingRevision?: number;
};
export type FrameResult = {
	publishedRunId: string;
	frames: {
		requestedAtSec: number;
		frameAtSec: number;
		frameRef: string | null;
	}[];
};
export type Asset = {
	uploadCategory?: UploadCategory | null;
	assetId: string;
	importedRef: string;
	mediaRef: string;
	filename: string;
	mediaKind: "video" | "image";
	boundSkuId: string | null;
	bindingRevision: number;
	status:
		| "unbound"
		| "queued"
		| "running"
		| "completed"
		| "failed"
		| "cancel_requested"
		| "cancelled";
	error: string | null;
	description: string;
	tags: string[];
	contentType?: UploadCategory | null;
	segments: Segment[];
	outputKind?: "legacy" | "clip_index" | null;
	indexSegments?: IndexSegment[];
	durationSec: number | null;
	publishedModelId: string | null;
	size: number;
	format: string;
	issues: { fromSec: number; toSec: number; reason: string }[];
	width: number | null;
	height: number | null;
	fps: number | null;
	latestRunId: string | null;
	publishedRunId: string | null;
};

export const deepseekModels = [
	"deepseek-flash",
	"deepseek-chat",
	"deepseek-reasoner",
	"deepseek-v4-pro",
] as const;
/** 只读文字的模型无法核对原片图像。 */
export const textOnlyModels: ReadonlySet<string> = new Set(["deepseek-v4-pro"]);
/** 一组服务就是一个协议：OpenAI 走 Responses API，DeepSeek 走 chat/completions。 */
export const modelChoices = [
	{
		providerRef: "openai",
		label: "OpenAI",
		models: [codexModel],
		hint: "能读画面，可解析素材与选段。",
	},
	{
		providerRef: "deepseek",
		models: deepseekModels,
		label: "DeepSeek",
		hint: "Flash、Chat 和 Reasoner 支持图像，可用于素材解析与选段。V4 Pro 仅支持文字。",
	},
] as const;
export type ProfileProvider = (typeof modelChoices)[number]["providerRef"];
export type Profile = {
	providerRef: ProfileProvider;
	modelId: string;
	acceptedMediaTypes: string[];
	configured: boolean;
	credentialAvailable: boolean;
	transport: "api" | "codex";
	aiRevision?: string;
};
export type QueryResult = {
	projectId?: string;
	queryId?: string;
	shotId?: string;
	targetSkuId?: string;
	criteriaRevision?: number;
	outcome?: "matched" | "empty" | "incomplete" | "unavailable";
	assetMatches?: AssetMatch[];
	decision?: {
		selected: (Omit<CandidateRange, "fromSec" | "toSec"> & {
			fromSec?: number | null;
			toSec?: number | null;
		})[];
		missing: string | null;
	} | null;
	selected?: CandidateRange[];
	rejection?: { reason?: string };
	fallback?: boolean;
	publishRevision?: string;
	candidates?: {
		assetId: string;
		sourceName: string;
		sourceUrl: string;
		durationSec: number;
		publishedRunId: string;
		ranges: {
			rangeId: string;
			sourceIn: number;
			sourceOut: number;
			representativeAtSec?: number;
		}[];
	}[];
	queryStatus: "succeeded" | "failed";
	matches: Segment[];
	unprocessedAssetIds: string[];
	coverage: { searchedAssetIds: string[] };
	reason?: string;
};
export type Command = <T>(name: string, input?: object) => Promise<T>;
export type Run = (action: () => Promise<void>) => void;
export type Preview = {
	path: string;
	kind: "video" | "image";
	title: string;
	from?: number;
	to?: number;
};
export type ViewMedia = (preview: Preview) => void;

export function statusText(asset: Asset) {
	if (asset.status === "queued" || asset.status === "running")
		return asset.publishedRunId
			? "正在更新"
			: asset.status === "queued"
				? "等待解析"
				: "解析中";
	if (asset.status === "failed")
		return asset.publishedRunId ? "此次更新失败" : "解析失败";
	if (asset.status === "cancelled") return "已取消";
	if (asset.status === "cancel_requested") return "正在取消";
	if (asset.status === "unbound") return "待绑定";
	if (asset.outputKind === "clip_index") {
		return asset.indexSegments?.some(
			(segment) => segment.usability === "usable",
		)
			? "已索引"
			: "已处理，无可用内容";
	}
	return asset.mediaKind === "video" && !asset.segments.length
		? "已处理，无可用片段"
		: "已处理";
}
