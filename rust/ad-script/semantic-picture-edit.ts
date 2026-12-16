import {
	validateSegmentSelection,
	validateSemanticArrangement,
	type ArrangedSegment,
	type SegmentSelection,
	type SemanticArrangement,
	type SemanticSegment,
	type SemanticVideoVersion,
	type TargetCoverage,
	type TimelineWindow,
	type VerifiedPicture,
} from "./semantic-cut";
import { playbackTick } from "./semantic-window.mjs";

type Version = SemanticVideoVersion<unknown>;
type Kind = "replace" | "fill";
type TargetBase = {
	versionNumber: number;
	sceneId: string;
	revision: string;
	segmentId: string;
	description: string;
	timeline: TimelineWindow;
};

export type SemanticPictureEditTarget = TargetBase &
	(
		| {
				kind: "replace";
				elementId: string;
				pictureId: string;
				targetIds: string[];
		  }
		| {
				kind: "fill";
				targetId: string;
				detail: string;
				preferredStartSec?: number;
		  }
	);

type ReplaceTarget = Extract<SemanticPictureEditTarget, { kind: "replace" }>;
type EditRequest = {
	version: Version;
	target: SemanticPictureEditTarget;
	requestedSeconds?: number;
};

export type SemanticPictureExpansion = {
	picture: VerifiedPicture;
	before: TimelineWindow;
	after: TimelineWindow;
};

export class SemanticPictureEditError extends Error {
	constructor(
		readonly code:
			| "STALE_TARGET"
			| "NO_CANDIDATE"
			| "SEARCH_INCOMPLETE"
			| "WINDOW_CONFLICT"
			| "HISTORY_MISMATCH",
		message: string,
		readonly expansion?: SemanticPictureExpansion,
	) {
		super(message);
	}
}

const tolerance = 1e-8;
const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
const span = ({ startSec, endSec }: TimelineWindow) => endSec - startSec;
const sourceSpan = ({ source }: VerifiedPicture) =>
	source.sourceOut - source.sourceIn;
const containsTime = ({ startSec, endSec }: TimelineWindow, time: number) =>
	time >= startSec && time < endSec;
const clean = (text: string) =>
	text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\p{P}\s]/gu, "")
		.replace(/螃蟹/g, "蟹");
const seconds = (value: number) => Number(value.toFixed(3));

function matchingText(query: string, candidate: string) {
	const normalized = clean(candidate);
	if (normalized.includes(query)) return true;
	// Actual descriptions can use an intervening result word, for example “剪开蟹壳”.
	const action = /^剪([\p{Script=Han}]{1,4})$/u.exec(query);
	return (
		!!action &&
		new RegExp(`剪(?:开|断|下|破|切)?${action[1]}`, "u").test(normalized)
	);
}

export function locateSemanticPictureEdit({
	version,
	kind,
	query,
	atSec,
	elementId,
	targetId,
	segmentId,
}: {
	version: Version;
	kind: Kind;
	query?: string;
	atSec?: number;
	elementId?: string;
	targetId?: string;
	segmentId?: string;
}): SemanticPictureEditTarget[] {
	if (atSec !== undefined && (!Number.isFinite(atSec) || atSec < 0)) return [];
	const needle = clean(query ?? "");
	const candidates: {
		item: SemanticPictureEditTarget;
		lookup: string[];
		context: string[];
	}[] = [];
	for (const segment of version.arrangement.segments) {
		if (segmentId && segment.id !== segmentId) continue;
		const actual = version.segmentElements.find(
			(entry) => entry.segmentId === segment.id,
		);
		if (!actual) continue;
		const base = {
			versionNumber: version.number,
			sceneId: version.sceneId,
			revision: version.revision,
			segmentId: segment.id,
		};
		const context = [segment.text, segment.meaning];
		if (kind === "fill") {
			if (atSec !== undefined && !containsTime(segment.timeline, atSec))
				continue;
			for (const coverage of segment.selection.coverage) {
				if (
					(coverage.status !== "missing" && coverage.status !== "partial") ||
					(targetId && targetId !== coverage.targetId)
				)
					continue;
				const target = segment.targets.find(
					({ id }) => id === coverage.targetId,
				);
				if (!target) continue;
				candidates.push({
					item: {
						...base,
						kind,
						targetId: target.id,
						description: target.description,
						timeline: segment.timeline,
						detail: coverage.detail,
						...(atSec === undefined ? {} : { preferredStartSec: atSec }),
					},
					lookup: [target.description, ...target.tags],
					context,
				});
			}
			continue;
		}
		for (const entry of actual.pictures) {
			if (
				(elementId && entry.elementId !== elementId) ||
				(atSec !== undefined && !containsTime(entry.timeline, atSec))
			)
				continue;
			const picture = segment.selection.pictures.find(
				({ id }) => id === entry.pictureId,
			);
			if (!picture || (targetId && !picture.targetIds.includes(targetId)))
				continue;
			const related = segment.targets.filter(({ id }) =>
				picture.targetIds.includes(id),
			);
			candidates.push({
				item: {
					...base,
					kind,
					elementId: entry.elementId,
					pictureId: entry.pictureId,
					description: picture.description,
					timeline: entry.timeline,
					targetIds: [...picture.targetIds],
				},
				lookup: [
					picture.description,
					picture.source.sourceName,
					...related.flatMap(({ description, tags }) => [description, ...tags]),
				],
				context,
			});
		}
	}
	if (!needle) return candidates.map(({ item }) => item);
	const direct = candidates.filter(({ lookup }) =>
		lookup.some((text) => matchingText(needle, text)),
	);
	if (direct.length) return direct.map(({ item }) => item);
	// A missing target named in the manuscript cannot identify another picture in the same segment.
	if (
		version.arrangement.segments.some(({ targets }) =>
			targets.some(({ description, tags }) =>
				[description, ...tags].some((text) => matchingText(needle, text)),
			),
		)
	)
		return [];
	return candidates
		.filter(({ context }) =>
			context.some(
				(text) =>
					clean(text) === needle ||
					(needle.length >= 6 && matchingText(needle, text)),
			),
		)
		.map(({ item }) => item);
}

function liveTarget(version: Version, target: SemanticPictureEditTarget) {
	if (
		target.sceneId === version.sceneId &&
		target.revision === version.revision &&
		target.versionNumber === version.number
	) {
		const match = locateSemanticPictureEdit({
			version,
			kind: target.kind,
			segmentId: target.segmentId,
			...(target.kind === "replace"
				? { elementId: target.elementId }
				: { targetId: target.targetId, atSec: target.preferredStartSec }),
		})[0];
		if (
			match &&
			match.description === target.description &&
			near(match.timeline.startSec, target.timeline.startSec) &&
			near(match.timeline.endSec, target.timeline.endSec) &&
			(match.kind !== "replace" ||
				(target.kind === "replace" && match.pictureId === target.pictureId))
		)
			return match;
	}
	throw new SemanticPictureEditError(
		"STALE_TARGET",
		"目标视频或片段发生变化，请按最新时间线重新定位。",
	);
}

function availableWindows(segment: ArrangedSegment, atSec?: number) {
	const windows: TimelineWindow[] = [];
	let startSec = segment.timeline.startSec;
	for (const picture of segment.pictures) {
		if (startSec < picture.timeline.startSec)
			windows.push({ startSec, endSec: picture.timeline.startSec });
		startSec = picture.timeline.endSec;
	}
	if (startSec < segment.timeline.endSec)
		windows.push({ startSec, endSec: segment.timeline.endSec });
	return atSec === undefined
		? windows
		: windows
				.filter((window) => containsTime(window, atSec))
				.map(({ endSec }) => ({ startSec: atSec, endSec }));
}

function fitEdit({ version, target, requestedSeconds }: EditRequest) {
	const active = liveTarget(version, target);
	const segment = version.arrangement.segments.find(
		({ id }) => id === active.segmentId,
	)!;
	const actual = version.segmentElements.find(
		({ segmentId }) => segmentId === segment.id,
	)!;
	const similar = (a: number, b: number) => Math.abs(a - b) <= 0.00002;
	if (
		segment.pictures.length !== actual.pictures.length ||
		segment.pictures.some(({ pictureId, timeline }, index) => {
			const receipt = actual.pictures.find(
				({ pictureId: id }) => id === pictureId,
			);
			const { source } = segment.selection.pictures[index];
			return (
				!receipt ||
				!receipt.elementId ||
				receipt.source.assetId !== source.assetId ||
				receipt.source.skuId !== source.skuId ||
				receipt.source.clipId !== source.clipId ||
				receipt.source.publishedRunId !== source.publishedRunId ||
				receipt.source.sourceFingerprint !== source.sourceFingerprint ||
				!similar(receipt.source.sourceIn, source.sourceIn) ||
				!similar(receipt.source.sourceOut, source.sourceOut) ||
				!similar(receipt.timeline.startSec, timeline.startSec) ||
				!similar(receipt.timeline.endSec, timeline.endSec)
			);
		})
	)
		throw new SemanticPictureEditError(
			"STALE_TARGET",
			"实际时间线的原片或位置发生变化，请重新核对该段。",
		);
	const placement =
		active.kind === "replace"
			? segment.pictures.find(({ pictureId }) => pictureId === active.pictureId)
					?.timeline
			: undefined;
	const windows =
		active.kind === "fill"
			? availableWindows(segment, active.preferredStartSec)
			: placement
				? [placement]
				: [];
	const maxSeconds = Math.max(0, ...windows.map(span));
	if (
		!maxSeconds ||
		(requestedSeconds !== undefined &&
			(!Number.isFinite(requestedSeconds) ||
				requestedSeconds <= 0 ||
				(active.kind === "fill" && requestedSeconds > maxSeconds + tolerance)))
	) {
		const effect =
			active.kind === "replace"
				? "可能影响后续画面或字幕的时间位置"
				: "需要替换段内现有画面或扩大该段时间窗";
		throw new SemanticPictureEditError(
			"WINDOW_CONFLICT",
			`「${active.description}」可用的原成片窗口为 ${seconds(maxSeconds)} 秒。${effect}，请确认调整范围。`,
		);
	}
	return { active, segment, windows, maxSeconds };
}

export function semanticPictureEditSearch(request: EditRequest): {
	segment: SemanticSegment;
	window: TimelineWindow;
} {
	const { active, segment, maxSeconds } = fitEdit(request);
	const targetIds =
		active.kind === "replace" ? active.targetIds : [active.targetId];
	const {
		timeline: _timeline,
		pictures: _pictures,
		selection: _selection,
		subtitles: _subtitles,
		...semantic
	} = segment;
	return {
		segment: {
			...semantic,
			criteriaRevision:
				Math.max(semantic.criteriaRevision, request.version.number) + 1,
			estimatedSeconds: request.requestedSeconds ?? maxSeconds,
			targets: semantic.targets.filter(({ id }) => targetIds.includes(id)),
		},
		window: { startSec: 0, endSec: request.requestedSeconds ?? maxSeconds },
	};
}

function sameSourceRange(left: VerifiedPicture, right: VerifiedPicture) {
	return (
		left.source.assetId === right.source.assetId &&
		left.source.sourceFingerprint === right.source.sourceFingerprint &&
		near(left.source.sourceIn, right.source.sourceIn) &&
		near(left.source.sourceOut, right.source.sourceOut)
	);
}

function coveredTargets(selection: SegmentSelection) {
	for (const item of selection.coverage) {
		if (item.status === "covered") continue;
		if (item.status === "blocked" || item.status === "pending")
			throw new SemanticPictureEditError(
				"SEARCH_INCOMPLETE",
				item.status === "blocked"
					? item.detail
					: "查片尚未完成，可继续核对本次目标。",
			);
		throw new SemanticPictureEditError("NO_CANDIDATE", item.detail);
	}
}

function changedCoverage({
	segment,
	updatedIds,
	pictures,
}: {
	segment: ArrangedSegment;
	updatedIds: string[];
	pictures: VerifiedPicture[];
}): TargetCoverage[] {
	return segment.selection.coverage.map((item) =>
		updatedIds.includes(item.targetId)
			? {
					targetId: item.targetId,
					status: "covered",
					pictureIds: pictures
						.filter(({ targetIds }) => targetIds.includes(item.targetId))
						.map(({ id }) => id),
				}
			: item,
	);
}

export function planSemanticPictureEdit(
	request: EditRequest & {
		selection: SegmentSelection;
		expandedEndSec?: number;
	},
) {
	const { version, selection, requestedSeconds } = request;
	const { active, segment, windows, maxSeconds } = fitEdit(request);
	const context = semanticPictureEditSearch(request);
	validateSegmentSelection(selection, version.arrangement, context.segment);
	coveredTargets(selection);
	const prior = segment.selection.pictures;
	const arranged = segment.pictures.map((item, index) => ({
		...item,
		picture: prior[index],
	}));
	const updatedIds =
		active.kind === "replace" ? active.targetIds : [active.targetId];
	let changedPictureIds: string[];
	if (active.kind === "replace") {
		const oldPicture = prior.find(({ id }) => id === active.pictureId)!;
		const options = selection.pictures.filter(
			(picture) =>
				updatedIds.every((id) => picture.targetIds.includes(id)) &&
				!sameSourceRange(picture, oldPicture),
		);
		if (!options.length)
			throw new SemanticPictureEditError(
				"NO_CANDIDATE",
				"没有一条不同的已核对区间能保留这个片段的全部画面要求。",
			);
		const index = arranged.findIndex(
			({ pictureId }) => pictureId === active.pictureId,
		);
		const original = arranged[index].timeline;
		const startSec = original.startSec;
		const maximumEndSec = Math.min(
			segment.timeline.endSec,
			arranged[index + 1]?.timeline.startSec ?? segment.timeline.endSec,
		);
		const fitsRequested = (picture: VerifiedPicture) =>
			requestedSeconds === undefined ||
			playbackTick(sourceSpan(picture)) === playbackTick(requestedSeconds);
		const next = options.find(
			(picture) =>
				fitsRequested(picture) &&
				(request.expandedEndSec === undefined
					? sourceSpan(picture) <= maxSeconds + tolerance
					: request.expandedEndSec > original.endSec + tolerance &&
						request.expandedEndSec <= maximumEndSec + tolerance &&
						near(startSec + sourceSpan(picture), request.expandedEndSec)),
		);
		if (!next) {
			const longer = options
				.filter(
					(picture) =>
						fitsRequested(picture) &&
						sourceSpan(picture) > maxSeconds + tolerance,
				)
				.sort((left, right) => sourceSpan(left) - sourceSpan(right))[0];
			const lengths = [
				...new Set(options.map((item) => seconds(sourceSpan(item)))),
			].join("、");
			throw new SemanticPictureEditError(
				"WINDOW_CONFLICT",
				`「${active.description}」核验候选为 ${lengths} 秒，${requestedSeconds === undefined ? `原窗口为 ${seconds(maxSeconds)}` : `指定时长为 ${seconds(requestedSeconds)}`} 秒。请核对原窗、候选或调整范围。`,
				longer && {
					picture: longer,
					before: original,
					after: { startSec, endSec: startSec + sourceSpan(longer) },
				},
			);
		}
		const boundary = request.expandedEndSec ?? original.endSec;
		const end = startSec + sourceSpan(next);
		arranged[index] = {
			pictureId: oldPicture.id,
			timeline: {
				startSec,
				endSec: playbackTick(end) === playbackTick(boundary) ? boundary : Math.min(boundary, end),
			},
			picture: { ...next, id: oldPicture.id },
		};
		changedPictureIds = [oldPicture.id];
	} else {
		if (
			selection.pictures.some((picture) =>
				prior.some((item) => sameSourceRange(picture, item)),
			)
		)
			throw new SemanticPictureEditError(
				"NO_CANDIDATE",
				"候选区间已经出现在本段，需核对能补齐该缺项的新画面。",
			);
		const required = selection.pictures.reduce(
			(total, item) => total + sourceSpan(item),
			0,
		);
		const window = windows.find((item) => span(item) >= required - tolerance);
		if (
			!window ||
			(requestedSeconds !== undefined && !near(required, requestedSeconds))
		)
			throw new SemanticPictureEditError(
				"WINDOW_CONFLICT",
				`「${active.description}」需要 ${seconds(required)} 秒，原窗最长空位为 ${seconds(maxSeconds)} 秒。请确认替换现有画面或扩大该段时间窗的影响。`,
			);
		let startSec = window.startSec;
		const published = selection.pictures.map((item, index) => {
			const id = `${segment.id}:fill:${version.arrangement.revision + 1}:${index + 1}`;
			const timeline = {
				startSec,
				endSec: Math.min(window.endSec, startSec + sourceSpan(item)),
			};
			startSec = timeline.endSec;
			return { pictureId: id, picture: { ...item, id }, timeline };
		});
		changedPictureIds = published.map(({ pictureId }) => pictureId);
		arranged.push(...published);
		arranged.sort((a, b) => a.timeline.startSec - b.timeline.startSec);
	}
	const pictures = arranged.map(({ picture }) =>
		selection.protocol === "v3.6.2" && prior.includes(picture) && picture.sourceDurationSec === undefined
			? { ...picture, retainedLegacyProof: true as const } : picture);
	const nextSegment: ArrangedSegment = {
		...segment,
		criteriaRevision: selection.criteriaRevision,
		pictures: arranged.map(({ pictureId, timeline }) => ({
			pictureId,
			timeline,
		})),
		selection: {
			...segment.selection,
			...(selection.protocol === "v3.6.2" && { protocol: selection.protocol, mode: selection.mode,
				skuId: selection.skuId, outputWindowSec: undefined }),
			criteriaRevision: selection.criteriaRevision,
			publishRevision: selection.publishRevision,
			pictures,
			pictureOffsets: undefined,
			coverage: changedCoverage({ segment, updatedIds, pictures }),
		},
	};
	const arrangement: SemanticArrangement = {
		...version.arrangement,
		revision: version.arrangement.revision + 1,
		...(version.arrangement.sourceSegments && { sourceSegments: version.arrangement.sourceSegments.map((source) =>
			source.id === segment.id ? { ...source, criteriaRevision: selection.criteriaRevision } : source) }),
		segments: version.arrangement.segments.map((item) =>
			item.id === segment.id ? nextSegment : item,
		),
	};
	validateSemanticArrangement(arrangement);
	return {
		arrangement,
		target: active,
		changes: {
			segmentId: segment.id,
			pictureIds: changedPictureIds,
			...(active.kind === "replace" ? { elementId: active.elementId } : {}),
		},
	};
}

/** Redirect the historical proof to the current target only where its requirements still hold. */
export function historicalPictureSelection({
	current,
	target,
	source,
	sourceTarget,
}: {
	current: Version;
	target: ReplaceTarget;
	source: Version;
	sourceTarget: ReplaceTarget;
}): SegmentSelection {
	const { arrangement } = current;
	if (
		current.number === source.number ||
		arrangement.projectId !== source.arrangement.projectId ||
		arrangement.taskId !== source.arrangement.taskId ||
		arrangement.copy.skuId !== source.arrangement.copy.skuId
	)
		throw new SemanticPictureEditError(
			"HISTORY_MISMATCH",
			"历史素材与当前视频的项目、任务或商品规格不一致。",
		);
	const { active, segment: original } = fitEdit({
		version: source,
		target: sourceTarget,
	});
	if (active.kind !== "replace")
		throw new SemanticPictureEditError(
			"HISTORY_MISMATCH",
			"历史来源必须是已采用画面。",
		);
	const picture = original.selection.pictures.find(
		({ id }) => id === active.pictureId,
	)!;
	const { segment } = semanticPictureEditSearch({ version: current, target });
	const proved = original.targets.filter(
		({ id }) =>
			picture.targetIds.includes(id) &&
			original.selection.coverage.some(
				(coverage) =>
					coverage.targetId === id &&
					coverage.status === "covered" &&
					coverage.pictureIds.length === 1,
			),
	);
	const unmet = segment.targets.filter(
		(item) =>
			item.level === "must" &&
			!proved.some(
				(need) =>
					need.level === "must" &&
					clean(need.description) === clean(item.description),
			),
	);
	if (unmet.length)
		throw new SemanticPictureEditError(
			"HISTORY_MISMATCH",
			`历史片段未能单独证实当前要求：${unmet.map(({ description }) => description).join("、")}。`,
		);
	const ids = segment.targets.map(({ id }) => id);
	const selection: SegmentSelection = {
		projectId: arrangement.projectId,
		taskId: arrangement.taskId,
		copyRevision: arrangement.copy.revision,
		segmentId: segment.id,
		criteriaRevision: segment.criteriaRevision,
		publishRevision: original.selection.publishRevision,
		pictures: [{ ...picture, targetIds: ids }],
		coverage: ids.map((targetId) => ({
			targetId,
			status: "covered",
			pictureIds: [picture.id],
		})),
	};
	validateSegmentSelection(selection, arrangement, segment);
	return selection;
}
