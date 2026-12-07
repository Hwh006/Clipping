import type { AdoptedCopy } from "./copy";

export type AdFocus = "使用演示" | "外观展示";
export type AdEngine = "local" | "codex";
export type AdSku = { id: string; name: string; description?: string };
export interface AdProduct {
	id: string;
	name: string;
	skus: AdSku[];
	sellingPoints?: string;
	defaultSkuId?: string | null;
	status?: string;
}
export interface AdClip {
	category?: "操作演示" | "产品展示" | null;
	id: string;
	productId: string;
	skuId: string;
	label: string;
	tags: string[];
	assetTags?: string[];
	sourceName: string;
	sourceUrl: string;
	previewUrl: string;
	outputKind?: "clip_index";
	publishRevision?: string;
	sourceFingerprint?: string;
	sourceDuration?: number;
	representativeAtSec?: number;
	sourceIn: number;
	sourceOut: number;
	sourceAssetId?: string;
	actionIn?: number;
	actionOut?: number;
	previewSourceIn?: number;
	duration?: number;
}
export interface AdCatalog {
	products: AdProduct[];
	clips: AdClip[];
	legacyIndexMatching?: boolean;
	sources?: {
		assetId: string;
		skuId: string;
		sourceName: string;
		sourceUrl: string;
		durationSec: number;
		fingerprint: string;
	}[];
	coverage?: {
		skuId: string;
		searchedAssetIds: string[];
		unprocessedDetails: { assetId: string; status: string; reason?: string }[];
	}[];
}
export interface ChosenRange {
	clipId: string;
	assetId: string;
	skuId: string;
	sourceFingerprint: string;
	publishedRunId: string;
	sourceIn: number;
	sourceOut: number;
}
export interface CandidateRange {
	rangeId: string;
	fromSec: number;
	toSec: number;
	reason: string;
	representativeAtSec?: number;
}
export interface AssetMatch {
	assetId: string;
	reason?: string;
	fallback?: boolean;
	matchedDimensions?: string[];
	score?: number;
}
export type SelectionOutcome = "selected" | "index_missing" | "not_selected" | "no_content";
export interface SelectionFrame {
	playbackRole?: "playback" | "reference";
	id: number;
	assetId: string;
	publishedRunId: string;
	requestedAtSec: number;
	frameAtSec: number;
	frameRef: string;
}
export interface AppliedShotSelection {
	protocol?: "v3.1";
	evidence?: SelectionFrame[];
	trim?: { messageId: string; omitted: string; previous: ChosenRange; reason: string };
	reason?: string;
	taskId?: string;
	source: "skill";
	queryId: string;
	criteriaRevision: number;
	publishRevision: string;
	decidedAt: number;
}
export interface AdShot {
	conditionsProtocol?: "v3.1";
	tagConflicts?: import("./tag-conflict").TagConflict[];
	id: string;
	productId: string;
	skuId: string;
	section: string;
	duration: number;
	transition: number;
	visual: string;
	subject: string;
	action: string;
	shotSize: string;
	camera: string;
	subtitle: string;
	voiceover: string;
	keywords: string[];
	tags: string[];
	/** Exact tags from the current SKU catalog. */
	catalogTags?: boolean;
	/** Semantic picture requirements retained for a generated draft. */
	tagRequirements?: string[];
	candidateIds: string[];
	candidateRanges?: CandidateRange[];
	selectedIds: string[] | null;
	selection?: AppliedShotSelection;
	/** 文案变更后选段待确认：保留既有选段，但不自动套用到时间线。 */
	stale?: boolean;
	chosenRange?: ChosenRange;
	gap: string;
	requiredView?: string;
	/** Used to recognize a changed picture requirement on subsequent searches. */
	evidenceVisual?: string;
	timingBasis?: string;
	explicitVisualRequirements?: string[];
	search?: {
		protocol?: "v3.1";
		trace?: unknown[];
		frames?: SelectionFrame[];
		ruleHash?: string;
		modelId?: string;
		runId?: string;
		queryId: string;
		criteriaRevision: number;
		criteria: string;
		searchedAssetIds: string[];
		pendingAssetIds: string[];
		status: "hit" | "empty" | "pending" | "failed";
		selectionOutcome?: SelectionOutcome;
		missing?: string;
		assetMatches?: AssetMatch[];
		publishRevision?: string;
		fallback?: boolean;
	};
}
export interface DraftInput {
	query: string;
	productId: string;
	skuId: string;
	catalog: AdCatalog;
	focus?: AdFocus;
	existingScript?: string;
	adoptedCopy?: AdoptedCopy;
	/** 同一工作稿重新生成时传入既有镜头，用于按行对齐并保留已选段。 */
	previousShots?: AdShot[];
	trialClipIds?: string[];
	engine?: AdEngine;
	signal?: AbortSignal;
}
export interface DraftResult {
	adoptedCopy?: AdoptedCopy;
	timing?: { seconds: number; targetSeconds?: number; difference: number };
	shots: AdShot[];
	focus: AdFocus;
	focusSuggested: boolean;
	coverage?: { goal: string; candidateCount: number }[];
	method: string;
}
export interface AmendInput extends DraftInput {
	shots: AdShot[];
}
