export interface AdTimelineClip {
	sourceAssetId?: string;
	id: string;
	skuId: string;
	productId: string;
	label: string;
	sourceName: string;
	sourceUrl: string;
	previewUrl: string;
	outputKind?: "clip_index";
	previewSourceIn?: number;
	sourceIn: number;
	sourceOut: number;
	tags: string[];
}

export interface AdTimelineRow {
	id: string;
	skuId?: string;
	duration: number;
	transition: number;
	subtitle: string;
	keywords?: string[];
	clip?: AdTimelineClip | null;
	gapReason?: string;
	queryFailed?: boolean;
}

export interface AdSource {
	sourceAssetId?: string;
	sourceIn?: number;
	sourceOut?: number;
	clipId?: string;
	tags?: string[];
	sourceName: string;
	sourceUrl: string;
	/** Time in the original at local media time zero (nonzero for proxies). */
	offset: number;
	key: string;
	skuId: string;
}

export interface AdElementBinding {
	rowId: string;
	role: "picture" | "subtitle" | "gap";
	pictureId?: string;
	copyRange?: import("../../../../../rust/ad-script/semantic-cut").CopyRange;
	clipId?: string;
	tags?: string[];
	queryFailed?: boolean;
	reason?: string;
	keywords?: string[];
}

export interface SemanticGenerationMarker {
	projectId: string;
	taskId: string;
	copyRevision: number;
	arrangementRevision: number;
	operationId: string;
	revision: string;
	settings: import("@/project/types").TProjectSettings;
	/** A native edit retains hand-edited elements beyond its semantic patch. */
	nativeEdit?: true;
}

export interface AdTimelineSegment {
	elementId: string;
	mediaId: string;
	clipId?: string;
	sourceName: string;
	sourceUrl?: string;
	sourceIn: number;
	sourceOut: number;
	start: number;
	duration: number;
	tags: string[];
}

export interface AdTimelineShot {
	id: string;
	start: number;
	duration: number;
	gap: boolean;
	queryFailed: boolean;
	gapReason?: string;
	segments: AdTimelineSegment[];
	subtitles?: {
		elementId: string;
		text: string;
		start: number;
		duration: number;
	}[];
}

export interface AdTimelineReceipt {
	generation?: {
		operationId: string;
		storyboardRevision: number;
		revision: string;
	};
	sceneId: string;
	revision: string;
	shots: AdTimelineShot[];
	sourceAudioWarnings?: string[];
}
