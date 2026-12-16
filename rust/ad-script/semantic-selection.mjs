import { exceedsEstimatedSeconds, frameFitsPlacement, frameMatchesSourceWindow, framePlaybackRole, roughCutDurationIssue, playbackTick, samePlaybackInterval, sameOriginalSource, sourceWindowsOverlap } from "./semantic-window.mjs";
import { productFactsKey } from "./semantic-product.mjs";
import { projectAssetSearchSkill } from "./project-asset-search.mjs";

const fields = {
	action: { type: "string", enum: ["clip_search", "get_frames", "resolve"] },
	terms: { type: "array", items: { type: "string" } },
	assetId: { type: "string" },
	times: { type: "array", items: { type: "number" } },
	supplement: { type: "boolean" },
	observation: { type: "string" },
	gap: { type: "string" },
	nextCheck: { type: "string" },
	outcome: { type: "string", enum: ["", "covered", "partial", "missing", "blocked", "omitted"] },
	detail: { type: "string" },
	candidateDecisions: {
		type: "array",
		items: object({
			assetId: { type: "string" },
			sourceIn: { type: "number" },
			sourceOut: { type: "number" },
			reason: { type: "string" },
		}),
	},
	pictures: {
		type: "array",
		items: object({
			assetId: { type: "string" },
			sourceIn: { type: "number" },
			sourceOut: { type: "number" },
			description: { type: "string" },
			reason: { type: "string" },
			evidenceIds: { type: "array", items: { type: "integer" } },
			startOffsetSec: { type: ["number", "null"] },
		}),
	},
};
function object(properties) {
	return {
		type: "object",
		additionalProperties: false,
		required: Object.keys(properties),
		properties,
	};
}

const protocol = `当前轮只处理 activeTarget。每个待查目标先调用 clip_search，传简短可见线索 terms，沿用该目标标签和已绑定范围。根据回执选择候选。每次用 observation 记录本轮看到的事实，用 gap 记录还需核对的条件，用 nextCheck 写本次操作要验证什么，各字段可留空。收到 toolError 时用 code 和具体参数修正调用，或按实际结果决定换候选。resume 是续查线索，引用实帧前要重新取得该帧。
候选的 N1 描述和索引段用于定位。命中动作后，沿同一原片对照前后实帧，再确定可跨相邻索引段的 sourceIn/sourceOut。minPlacementDurationSec 是无配音段的最低画面时长，需要更长时可保留完整动作。maxPlacementDurationSec 有值时是配音或既有编辑窗的上限。null 表示未限制该端。
remainingPlacementSec 是以段窗计算的未覆盖时长参考。查询时给后续目标留位置，最后一个目标可用相容实帧补齐。采用区间连续放置，startOffsetSec 不能留下空档。没有必要的局部定位时填 null，由工作台连续顺排。usedSources 是其他文案段已占用的原片区间，采用区间不得和这些内容重叠。同一原片的其他无重叠区间可继续取帧和选用。
选择 get_frames 时提交候选 assetId 和 1–4 个有效原片时码。resolve 的每条画面也用 assetId 指定候选，索引版本由宿主记录和核验。若相关的起手、操作或结果分布在相邻索引段，粗读各相关段的内部时码，确认它们是否属于同一次动作。向动作前后扩大已读范围时，用 supplement=false 继续读取原片，包括命中索引段之外。已粗读窗口内需要更密的帧时用 supplement=true。实际图片按 context.images 顺序提供，以 frameAtSec 判断实际时码。粗读可能返回请求时码之后的索引帧。若要看边界前的动作却读到了边界后的帧，请向前调取帧时码，或在已粗读窗口内用 supplement=true 读取。目标要求包含准备动作时，须看到动作起效之前的实帧再确认完整。
repair 有值时，按 reason 修正空档或字幕错位，cues 是各目标相对本段起点的实际字幕时窗。用 resolve 提交当前目标的 covered、partial、missing 或 blocked。操作画面交 covered 前，在 reason 写明每次「起效前实帧 → 起效实帧」「完成前实帧 → 结果实帧」的实际时码与可见变化。缺相邻对照时继续读帧。covered/partial 交一条或多条按播放顺序排列的 pictures。evidenceIds 填同一原片及发布版本、实际时码位于采用区间 [sourceIn, sourceOut) 的实帧 id，至少两个不同时刻，覆盖每个采用的索引段。请求时码在入点和出点之间（含两端），实际时码因取帧偏差越界且与请求时码相差不超过 0.2 秒时，仍可引用并保留实际时码。主动请求的范围外对照帧留作上下文。相关候选仍可能补齐证据时继续查；核对完才交 partial 或 missing，并说明已查范围和缺口。查询失败、素材未就绪或实际取帧失败导致无法查完时，先尝试可用的修正路径，仍受阻则交 blocked 并说明恢复条件。candidateDecisions 记录看过但排除的重要候选及其时码和理由。startOffsetSec 表示相对本段起点的位置，暂不确定填 null。闲置字段使用空串、空数组或 false。`;

const v33Protocol = `retainedPictures 是本段已采用的画面、位置和已关联目标。当前目标完成查询后可以提交同一原片区间并引用相应实帧，按当前目标分别说明依据和缺口。共享画面只播放一次；保持原位置或留空由工作台安排。resume.placement 有值时，语义画面已经找到，按 detail 的精确时长差值及 ranges 的先前切点重新排布。以当前 images 验证可用证据，必要时继续取帧。请保留语义覆盖，采用足够精度的原片切点，切点由你核对画面后决定。V3.3 当前契约：每个目标先按 N3 条件查片。有候选时可重查或取帧，同目标检索证据与同源帧均已取得时可直接提交。素材不合适时使用 storyboard 的 N3 规则调整可见词项并重新 clip_search，保持绑定的标签、SKU 和目标不变。必需目标提交 partial 或 missing 之前必须有实际换词查询。canOmitSupport 为 true 时，可用 resolve 把无额外表达作用的 support 交为 omitted。根据本段口播或已核实实帧写明 detail，pictures 交空数组。当前段有缺口时保留已核对部分。生成时排除前段已经采用的整个原片。无配音采用画面合计为段估时的 1 至 2 倍，上下界允许至多 0.001 秒的取整差值。evidenceIds 可附上同源区间外实帧作为 reference，对其实际时码和播出作用分别描述。区间外参考只支持前后对照；每个采用的索引段须引用至少一张实际播放区间内的实帧。`;

const directFrameProtocol = `查询回执的 ranges 为本轮命中段。get_frames 首次或换候选时传 assetId、rangeId、1–4 个段内原片时码 times、对应目标和片段描述的 selectionReason。直接读取精确时码。需要完整动作且缺前态或结果时，从已读片段的 adjacentRanges 取对应方向的 rangeId，传 direction（before 或 after）和解释缺口的 reason。宿主绑定当前发布和许可区间。按 frameAtSec 核对返回画面，resolve 只引用 activeFrameIds 内的本目标实帧。`;

const sameSource = (a, b) =>
	a.assetId === b.assetId && a.publishedRunId === b.publishedRunId;
const samePlacement = (a, b) =>
	sameSource(a.source, b.source) &&
	a.source.sourceIn === b.source.sourceIn &&
	a.source.sourceOut === b.source.sourceOut &&
	(a.startOffsetSec ?? null) === (b.startOffsetSec ?? null);
const pictureSeconds = ({ source }) => source.sourceOut - source.sourceIn;

function matchingPlacement(pictures, proposed, v33) {
	if (!v33) return pictures.find((item) => samePlacement(item, proposed));
	const match = pictures.find((item) => samePlaybackInterval(item.source, proposed.source));
	if (match && match.startOffsetSec != null && proposed.startOffsetSec != null &&
		playbackTick(match.startOffsetSec) !== playbackTick(proposed.startOffsetSec)) {
		const { assetId, sourceIn, sourceOut } = match.source;
		throw problem(`原片 ${assetId} 的 [${sourceIn}, ${sourceOut}) 已安排在本段 ${match.startOffsetSec} 秒，新位置为 ${proposed.startOffsetSec} 秒。请保留原位置、留空顺排或另选区间。`,
			"PLACEMENT_CONFLICT", { assetId, sourceIn, sourceOut, acceptedOffsetSec: match.startOffsetSec, proposedOffsetSec: proposed.startOffsetSec });
	}
	return match;
}

// Preview the entire proposal before changing any accepted cut. A later conflict rejects the whole call.
function totalPictureSeconds(accepted, proposed, v33) {
	const distinct = accepted.map((item) => ({ ...item }));
	for (const picture of proposed) {
		const match = matchingPlacement(distinct, picture, v33);
		if (match) match.startOffsetSec ??= picture.startOffsetSec;
		else distinct.push({ ...picture });
	}
	return distinct.reduce((total, picture) => total + pictureSeconds(picture), 0);
}

function targetObservation(picture, targetId) {
	return picture.targetEvidence?.find((item) => item.targetId === targetId) ??
		{ targetId, description: picture.description, reason: picture.reason, evidence: picture.evidence };
}

const inRange = (time, from, to) =>
	Number.isFinite(time) && time >= from && time < to;
const usableText = (value, max = 1600) =>
	typeof value === "string" && value.trim() && value.length <= max;
const withoutPixels = ({ bytes, mimeType, ...ref }) => ref;
const modelSource = ({ publishedRunId, ...source }) => source;
const problem = (message, code = "INVALID_SELECTION", fields) =>
	Object.assign(new Error(message), { code, fields });
const problemCode = (failure) => failure?.extra?.code ?? failure?.code;

/** Resolve one proposed half-open interval against a freshly scoped published index. */
export function semanticSource({
	index,
	source,
	validateContinuousRange,
	current,
}) {
	const asset = index.candidates?.find((item) => sameSource(item, source));
	if (!Number.isFinite(source.sourceIn) || !Number.isFinite(source.sourceOut) ||
		source.sourceIn < 0 || source.sourceIn >= source.sourceOut)
		throw problem("请提交有效的原片半开区间。");
	if (!asset || source.sourceOut > asset.durationSec)
		throw problem("原片发布版本或时长已改变。", "QUERY_CHANGED");
	const rangeIds = validateContinuousRange({
		ranges: index.matches,
		assetId: source.assetId,
		publishedRunId: source.publishedRunId,
		fromSec: source.sourceIn,
		toSec: source.sourceOut,
	});
	const clip = index.matches.find(
		(item) =>
			rangeIds.includes(source.clipId ?? item.segmentId) &&
			(!source.clipId || item.segmentId === source.clipId) &&
			item.assetId === asset.assetId &&
			item.publishRevision === asset.publishedRunId,
	);
	if (
		!clip ||
		!current(clip) ||
		(source.sourceFingerprint != null &&
			source.sourceFingerprint !== clip.sourceFingerprint)
	)
		throw problem("原片绑定或素材范围已改变。", "QUERY_CHANGED");
	const identity = {
		assetId: asset.assetId,
		publishedRunId: asset.publishedRunId,
		skuId: clip.skuId,
		clipId: clip.segmentId,
		sourceName: asset.sourceName,
		sourceFingerprint: clip.sourceFingerprint,
		sourceIn: source.sourceIn,
		sourceOut: source.sourceOut,
	};
	return { asset, clip, identity, rangeIds };
}

function matchingRanges(ranges) {
	const hits = ranges.filter((range) => !range.ranking || range.ranking.score > 0);
	// A whole-source summary can be the only indexed hit. Keep its ranges available for verification.
	return hits.length ? hits : ranges;
}

function adjacentRanges(ranges, anchor) {
	return ranges.flatMap(({ rangeId, sourceIn, sourceOut, description }) => {
		if (rangeId === anchor.rangeId) return [];
		const direction = sourceOut === anchor.sourceIn ? "before" : sourceIn === anchor.sourceOut ? "after" : null;
		return direction ? [{ rangeId, sourceIn, sourceOut, description, direction }] : [];
	});
}

function scopedCandidates(index, directClip) {
	return (index.candidates ?? []).map(
		({
			assetId,
			sourceName,
			durationSec,
			publishedRunId,
			summary,
			ranges,
		}) => ({
			assetId,
			sourceName,
			durationSec,
			...(directClip && { publishedRunId }),
			summary,
			ranges: (directClip ? matchingRanges(ranges) : ranges).map(
				({ rangeId, sourceIn, sourceOut, description, tags, ranking }) => ({
					rangeId,
					sourceIn,
					sourceOut,
					description,
					tags,
					ranking,
					...(directClip && { adjacentRanges: adjacentRanges(ranges, { rangeId, sourceIn, sourceOut }) }),
				}),
			),
		}),
	);
}

function reviewPicture({ source, frames, inspect, v33 }) {
	if (
		!usableText(source.description) ||
		!usableText(source.reason) ||
		!Array.isArray(source.evidenceIds) ||
		source.evidenceIds.length < 2 ||
		(source.startOffsetSec != null &&
			(!Number.isFinite(source.startOffsetSec) || source.startOffsetSec < 0))
	)
		throw problem("采用区间需要实际所见、选用理由、区间时码和实帧编号。");
	const inspected = inspect(source);
	const evidenceIds = [...new Set(source.evidenceIds)];
	const refs = [];
	for (const id of evidenceIds) {
		const ref = frames.get(id);
		if (!ref) throw problem(`实帧 #${id} 未在本次读取中取得。`);
		if (!sameSource(ref, source))
			throw problem(`实帧 #${id} 来自其他原片或发布版本。`);
		const role = framePlaybackRole(ref, source, inspected.asset.durationSec);
		if (v33 ? !role : !frameMatchesSourceWindow(ref, source))
			throw problem(
				`实帧 #${id} 的实际时码 ${ref.frameAtSec} 秒超出采用区间 [${source.sourceIn}, ${source.sourceOut})，且请求时码 ${ref.requestedAtSec} 秒不满足 0.2 秒取帧容差。请引用区间内实帧或重新取帧。`,
			);
		refs.push(v33 ? { ...ref, playbackRole: role } : ref);
	}
	if (new Set(refs.map(({ frameAtSec }) => frameAtSec)).size < 2)
		throw problem("采用区间需要引用至少两个不同时码的实帧。");
	for (const range of inspected.asset.ranges) {
		if (
			inspected.rangeIds.includes(range.rangeId) &&
			!refs.some(({ frameAtSec, playbackRole }) =>
				(!v33 || playbackRole === "playback") && inRange(frameAtSec, range.sourceIn, range.sourceOut),
			)
		)
			throw problem(
				`采用区间内 [${Math.max(source.sourceIn, range.sourceIn)}, ${Math.min(source.sourceOut, range.sourceOut)}) 缺少该索引段的实帧。请在此范围补读并引用实帧，或根据目标调整采用区间。`,
			);
	}
	return {
		source: inspected.identity,
		...(v33 && { sourceDurationSec: inspected.asset.durationSec }),
		description: source.description.trim(),
		reason: source.reason.trim(),
		startOffsetSec: source.startOffsetSec ?? null,
		evidence: refs.map(withoutPixels),
	};
}

export async function selectSemanticSegment({
	scope,
	segment,
	manuscript,
	contextSegments,
	visualMemory = /** @type {import("./production-memory-conflict").ProductionVisualMemory | undefined} */ (undefined),
	window,
	usedSources = [],
	sourceTerms = [],
	repair,
	replaceSource,
	prior,
	signal,
	skill,
	decide,
	search,
	readIndex,
	readFrames,
	restoreFrame,
	inspect,
	checkpoint,
	frameBudget = 32,
	turnBudget = 24,
}) {
	// Adapt the legacy tool example without changing the skill fingerprint of resumable runs.
	const v33 = scope.protocol === "v3.3";
	const directClip = v33 && scope.directClip === true;
	const projectSearch = directClip && scope.mode === "adjust" && skill.name === projectAssetSearchSkill.name;
	const frameProtocol = directClip ? protocol.replace(/^选择 get_frames .*$/m, directFrameProtocol)
		.replace("操作画面交 covered 前", "目标要求完整动作时，交 covered 前") : protocol;
	const instructions = (projectSearch ? skill.body : skill.body.replaceAll("、`publishedRunId`", "") + "\n" +
		(v33 ? frameProtocol.replace(/usedSources 是[^\n]+?可继续取帧和选用。/, "").replace(/evidenceIds 填[^\n]+?留作上下文。/, "") + "\n" + v33Protocol : frameProtocol)) +
		(visualMemory ? "\nvisualMemory 是本任务已确认的画面限制。确认决定优先于既有目标描述中与之冲突的画面条件，单次例外仅限确认范围。按有效要求查找和验收画面，已停用要求不再适用。原文、素材与实帧证据要求仍按本轮契约执行。" : "");
	const trace = [];
	const pictures = [];
	const coverage = new Map();
	const frames = new Map();
	const attempts = new Set();
	const coarseReads = new Map();
	let index;
	let remaining = frameBudget;
	let imageId = 0;
	let pictureId = 0;
	let turns = 0;
	const resumePoints = new Map();
	const searches = [];
	const frameReads = [];
	const hasTargetFrames = (targetId, queryId, asset) => frameReads.some((read) =>
		read.targetId === targetId && read.queryId === queryId &&
		sameSource(read, asset) && read.frames.some(({ id }) => frames.has(id)));
	const queryTermsKey = (terms) => JSON.stringify([...new Set(terms.map((term) => term.normalize("NFKC").trim().toLowerCase()))].sort());
	const targetSearches = (targetId) => searches.filter((item) => item.targetId === targetId);
	// Only successful searches enter the receipt. Read-only project queries
	// verify a real change in submitted terms without creating a review step.
	const rechecked = (targetId) => projectSearch
		? new Set(targetSearches(targetId).map(({ terms }) => queryTermsKey(terms))).size > 1
		: targetSearches(targetId).some((item) => item.n3Revision);
	const placementDurationSec = window ? window.endSec - window.startSec : null;
	const estimated = window?.basis === "estimated";
	const roughCut = v33 && (estimated || window?.requireFullCoverage === true) && scope.mode === "generate";
	const fixedWindow = window?.requireFullCoverage === true && (scope.mode === "adjust" || roughCut);
	const minPlacementDurationSec = fixedWindow ? placementDurationSec : estimated ? (roughCut ? segment.estimatedSeconds ?? placementDurationSec : placementDurationSec) : null;
	const maxPlacementDurationSec = fixedWindow ? placementDurationSec : estimated ? (v33 ? 2 * minPlacementDurationSec : null) : placementDurationSec;
	const exceedsPlacement = (seconds) => maxPlacementDurationSec != null && (roughCut
		? exceedsEstimatedSeconds(seconds, maxPlacementDurationSec) : seconds > maxPlacementDurationSec + 1e-8);
	const currentCandidate = (assetId, evidenceIds) => {
		const candidate = index?.candidates?.find((item) => item.assetId === assetId);
		if (!candidate) {
			const referenced = (Array.isArray(evidenceIds) ? evidenceIds : []).map((id) => frames.get(id)).filter(Boolean);
			const sources = (index?.candidates ?? []).filter((item) => referenced.some((frame) => sameSource(frame, item)));
			const hint = sources.map((item) => item.sourceName + "：" + item.assetId).join("；");
			const detail = "assetId 未匹配当前候选，请使用 context.candidates 中的素材 ID。" +
				(hint ? "已引用实帧对应的有效候选为 " + hint + "。请核对后重新提交。" : "");
			throw problem(detail, "CANDIDATE_NOT_FOUND", { assetId });
		}
		return candidate;
	};
	const inspectUnused = (source) => {
		const inspected = inspect(index, source);
		const wholeSource = v33 && scope.mode === "generate";
		const conflict = usedSources.find((used) => wholeSource ? sameOriginalSource(inspected.identity, used) : sourceWindowsOverlap(inspected.identity, used));
		if (conflict)
			throw problem(wholeSource ? `文案段 ${conflict.segmentId} 已采用该原片，请在当前查片条件内选择其他原片。` : `该源区间与文案段 ${conflict.segmentId} 已采用的 ${conflict.sourceIn}–${conflict.sourceOut} 秒重叠，请换区间或候选。`, wholeSource ? "SOURCE_ALREADY_USED" : "SOURCE_OVERLAP", {
				assetId: source.assetId, segmentId: conflict.segmentId, sourceIn: conflict.sourceIn, sourceOut: conflict.sourceOut,
			});
		return inspected;
	};
	let factsKey;
	let placementBaseline;
	/** @returns {import("./semantic-cut").SegmentSelection} */
	const makeReceipt = () => {
		const byOffset = [...pictures].sort(
			(a, b) => a.startOffsetSec - b.startOffsetSec,
		);
		let end = 0;
		const hasOffsets = byOffset.every((entry) => {
			const valid =
				Number.isFinite(entry.startOffsetSec) &&
				(estimated || fixedWindow
					? Math.abs(entry.startOffsetSec - end) <= 1e-8
					: entry.startOffsetSec + 1e-6 >= end);
			end =
				entry.startOffsetSec + (entry.source.sourceOut - entry.source.sourceIn);
			return (
				valid && !exceedsPlacement(end)
			);
		});
		const ordered = hasOffsets ? byOffset : pictures;
		let cursor = 0;
		const offsets = v33 && !hasOffsets
			? ordered.map((p) => {
				const startSec = p.startOffsetSec ?? cursor;
				cursor = startSec + pictureSeconds(p);
				return { pictureId: p.id, startSec };
			}) : hasOffsets
			? ordered.map(({ id, startOffsetSec }) => ({
					pictureId: id,
					startSec: startOffsetSec,
				}))
			: [];
		const resume = [...resumePoints.values()].filter(({ targetId }) =>
			!["covered", "partial", "missing", "omitted"].includes(coverage.get(targetId)?.status));
		return {
			...(v33 && { protocol: "v3.3", skuId: scope.skuId, mode: scope.mode, searches: [...searches],
				...(fixedWindow && roughCut && { outputWindowSec: placementDurationSec }),
				...(factsKey && { productFactsKey: factsKey }),
				...(resume.length && { frameRefs: [...frames.values()].map(withoutPixels), ...(placementBaseline && { placementBaseline }) }) }),
			...(directClip && { frameReads: [...frameReads] }),
			projectId: scope.projectId,
			taskId: scope.taskId,
			copyRevision: scope.copyRevision,
			segmentId: segment.id,
			criteriaRevision: segment.criteriaRevision,
			publishRevision: index?.publishRevision,
			pictures: ordered.map(({ startOffsetSec, ...picture }) => ({ ...picture, targetIds: [...picture.targetIds] })),
			...(roughCut && { placementIssue: durationIssue(pictures) || undefined }),
			coverage: segment.targets.map(
				({ id }) => coverage.get(id) ?? { targetId: id, status: "pending" },
			),
			...(offsets.length ? { pictureOffsets: offsets } : {}),
			...(resume.length ? { resume } : {}),
		};
	};
	const validateIndex = async (result) => {
		if (
			!usableText(result?.publishRevision) ||
			result.queryStatus !== "succeeded"
		)
			throw problem("素材查询未返回可用发布索引。", "INDEX_UNAVAILABLE");
		if (
			index && (
				index.publishRevision !== result.publishRevision ||
				JSON.stringify(index.productFacts) !== JSON.stringify(result.productFacts)
			)
		)
			throw problem("查片期间素材发布或访问范围已变化，请重新核对。", "QUERY_CHANGED");
		if (v33 && !factsKey) factsKey = await productFactsKey(result.productFacts);
		return result;
	};
	const searchIndex = async ({ targetId, terms, tags, n3Revision }) => {
		const raw = await validateIndex(await search({ terms, tags, signal }));
		const excluded = [];
		const candidates = (raw.candidates ?? []).filter((candidate) => {
			if (!(v33 && scope.mode === "generate")) return true;
			const fingerprint = raw.matches?.find((match) => match.assetId === candidate.assetId &&
				match.publishRevision === candidate.publishedRunId)?.sourceFingerprint;
			const used = usedSources.find((source) => sameOriginalSource(source, { ...candidate, sourceFingerprint: fingerprint }));
			if (used) excluded.push({ assetId: candidate.assetId, segmentId: used.segmentId, code: "SOURCE_ALREADY_USED" });
			return !used;
		});
		const result = { ...raw, candidates };
		trace.push({
			tool: "clip_search",
			targetId,
			terms,
			tags,
			queryId: result.queryId,
			publishRevision: result.publishRevision,
			...(excluded.length && { excluded }),
			assetIds: (result.candidates ?? []).map(({ assetId }) => assetId),
			matches: (result.candidates ?? []).flatMap(({ assetId, ranges }) =>
				ranges.filter(({ ranking }) => ranking?.score > 0)
					.map(({ rangeId, sourceIn, sourceOut, ranking }) => ({ assetId, rangeId, sourceIn, sourceOut, ranking })),
			),
			unprocessed: result.coverage?.unprocessedDetails ?? [],
		});
		// An empty reworded query does not invalidate frames already read for this target.
		const previousQuery = index && targetSearches(targetId).find((query) => query.queryId === index.queryId);
		const retained = directClip && !candidates.length && previousQuery
			? (index.candidates ?? []).filter((asset) =>
				hasTargetFrames(targetId, previousQuery.queryId, asset) &&
				asset.ranges.every(({ rangeId }) => raw.matches?.some((match) =>
					match.assetId === asset.assetId && match.publishRevision === asset.publishedRunId && match.segmentId === rangeId)))
			: [];
		index = retained.length ? { ...result, queryId: previousQuery.queryId, candidates: retained } : result;
		if (v33) {
			if (!usableText(result.queryId)) throw problem("查询未返回可核对的 queryId。", "INDEX_UNAVAILABLE");
			searches.push({
				targetId, terms: [...terms], queryId: result.queryId, publishRevision: result.publishRevision,
				...(directClip && { tags: [...tags] }),
				...(n3Revision && { n3Revision }), ...(excluded.length && { excluded }),
				candidates: (result.candidates ?? []).map(({ assetId, publishedRunId, ranges }) => ({
					assetId, publishedRunId,
					ranges: ranges.map(({ rangeId, ranking, sourceIn, sourceOut, description }) => ({ rangeId, ...(ranking && { ranking }),
						...(directClip && { sourceIn, sourceOut, description }) })),
				})),
			});
		}
		return result.queryId;
	};
	// Only completed semantic checks can enter timing repair. Keep unrelated targets and source evidence.
	const durationIssue = (items) => {
		if (!roughCut) return;
		const durationSec = totalPictureSeconds([], items, v33);
		if (fixedWindow && playbackTick(durationSec) !== playbackTick(placementDurationSec))
			return { durationSec, minSec: placementDurationSec, maxSec: placementDurationSec,
				underBySec: Math.max(0, placementDurationSec - durationSec), overBySec: Math.max(0, durationSec - placementDurationSec),
				detail: `本段须交付 ${placementDurationSec} 秒，实际采用区间合计 ${durationSec} 秒，请按已核实的原片区间重新提交。` };
		return roughCutDurationIssue(durationSec, minPlacementDurationSec);
	};
	const reopenTiming = () => {
		if (!pictures.length || !segment.targets.every((target) => {
			const item = coverage.get(target.id);
			return item && ["covered", "partial", "missing", "omitted"].includes(item.status) &&
				(target.level !== "must" || item.status === "covered");
		})) return [];
		const issue = durationIssue(pictures);
		if (!issue) return [];
		if (!placementBaseline) {
			const verified = makeReceipt();
			placementBaseline = { pictures: verified.pictures, pictureOffsets: verified.pictureOffsets, coverage: verified.coverage };
		}
		const anchor = pictures.findLast((p) => p.targetIds.length === 1) ?? pictures.at(-1);
		const affected = segment.targets.filter((t) => anchor.targetIds.includes(t.id));
		for (const { id } of affected) {
			const ranges = pictures.filter((p) => p.targetIds.includes(id)).map((p) => ({
				assetId: p.source.assetId, sourceIn: p.source.sourceIn, sourceOut: p.source.sourceOut,
				publishedRunId: p.source.publishedRunId, reason: targetObservation(p, id).reason, startOffsetSec: p.startOffsetSec,
				queryId: targetSearches(id).findLast((q) => q.candidates.some((c) => sameSource(c, p.source)))?.queryId,
				evidenceIds: targetObservation(p, id).evidence.map((frame) => frame.id), description: targetObservation(p, id).description,
			}));
			const placement = { ...issue, ranges, priorStatus: coverage.get(id).status };
			resumePoints.set(id, { ...resumePoints.get(id), targetId: id, placement });
			coverage.delete(id);
			trace.push({ targetId: id, tool: "placement_review", ...placement });
		}
		const keep = pictures.filter((p) => {
			p.targetIds = p.targetIds.filter((id) => coverage.has(id));
			return p.targetIds.length;
		});
		pictures.splice(0, pictures.length, ...keep);
		return affected;
	};
	// Check the original query binding, current source range and cached frame bytes before restoring a cut.
	async function baselineFits(saved) {
		if (!roughCut || !placementBaseline?.pictures.length || durationIssue(placementBaseline.pictures) || !restoreFrame) return false;
		try {
			for (const picture of placementBaseline.pictures) {
				if (!picture.targetIds.every((id) => saved.searches?.some((q) => q.targetId === id &&
					q.publishRevision === index.publishRevision && q.candidates.some((c) => sameSource(c, picture.source))))) return false;
				const refs = new Map();
				for (const ref of picture.evidence) {
					if (!(await restoreFrame(ref, signal))?.length) return false;
					refs.set(ref.id, ref);
				}
				reviewPicture({ source: { ...picture.source, description: picture.description, reason: picture.reason,
					evidenceIds: picture.evidence.map((ref) => ref.id) }, frames: refs, v33, inspect: inspectUnused });
			}
			return true;
		} catch {
			signal.throwIfAborted();
			return false;
		}
	}
	let activeTarget;
	try {
		if (prior) {
			// Validate a saved checkpoint against the current catalog before reusing its evidence.
			index = await validateIndex(await readIndex({ signal }));
			const validPrior =
				prior.projectId === scope.projectId &&
				prior.taskId === scope.taskId &&
				prior.copyRevision === scope.copyRevision &&
				prior.criteriaRevision === segment.criteriaRevision &&
				prior.segmentId === segment.id && (!v33 || prior.protocol === "v3.3" &&
				prior.skuId === scope.skuId && prior.mode === scope.mode && prior.productFactsKey === factsKey);
			if (validPrior && prior.publishRevision === index.publishRevision) {
				placementBaseline = prior.placementBaseline;
				if (await baselineFits(prior)) {
					prior = { ...prior, ...placementBaseline, frameRefs: [], resume: [] };
					placementBaseline = undefined;
					trace.push({ tool: "placement_restored", publishRevision: index.publishRevision });
				}
				for (const point of prior.resume ?? []) resumePoints.set(point.targetId, point);
				for (const query of prior.searches ?? []) {
					if (query.publishRevision === index.publishRevision && segment.targets.some(({ id }) => id === query.targetId) &&
						query.candidates.every((saved) => index.candidates.some((candidate) => sameSource(candidate, saved) &&
							saved.ranges.every(({ rangeId }) => candidate.ranges.some((range) => range.rangeId === rangeId)))))
						searches.push(query);
				}
				if (directClip) {
					frameReads.push(...(prior.frameReads ?? []).filter((read) => searches.some((query) =>
						query.targetId === read.targetId && query.queryId === read.queryId && query.candidates.some((asset) => sameSource(asset, read)),
					)));
					// Receipts keep their frame IDs even if a cached image can no longer be restored.
					for (const { frames: recorded } of frameReads)
						for (const { id } of recorded) imageId = Math.max(imageId, id + 1);
				}
				const retainedFrames = v33 ? prior.pictures.flatMap((p) => [
					...p.evidence, ...(p.targetEvidence ?? []).flatMap((item) => item.evidence),
				]) : [];
				for (const ref of [...(prior.frameRefs ?? []), ...retainedFrames]) {
					const asset = index.candidates.find((item) => sameSource(item, ref));
					if (!asset || !restoreFrame || frames.has(ref.id) || frames.size >= frameBudget) continue;
					const bytes = await restoreFrame(ref, signal);
					if (!bytes?.length) continue;
					frames.set(ref.id, { ...ref, bytes, mimeType: "image/jpeg" });
					imageId = Math.max(imageId, ref.id + 1);
					if (!ref.supplement) coarseReads.set(asset.assetId, [...(coarseReads.get(asset.assetId) ?? []), ref.requestedAtSec, ref.frameAtSec]);
				}
			}
			const validPictures = new Map();
			if (validPrior)
				for (const item of prior.pictures) {
					try {
						inspectUnused(item.source);
						validPictures.set(item.id, {
							...item,
							...(item.targetEvidence && { targetEvidence: [...item.targetEvidence] }),
							targetIds: [],
							startOffsetSec: prior.pictureOffsets?.find(
								({ pictureId }) => pictureId === item.id,
							)?.startSec,
						});
					} catch {
						/* Re-read only an invalidated picture instead of trusting old evidence. */
					}
				}
			if (validPrior)
				for (const item of prior.coverage) {
					const target = segment.targets.find(({ id }) => id === item.targetId);
					if (!target) continue;
					if (roughCut && target.level === "support" && item.status === "omitted" && usableText(item.detail))
						coverage.set(item.targetId, item);
					if (
						(item.status === "covered" || item.status === "partial") &&
						item.pictureIds.every((id) => validPictures.has(id))
					) {
						if (
							item.status === "partial" &&
							prior.publishRevision !== index.publishRevision
						)
							continue;
						coverage.set(item.targetId, { ...item });
						for (const id of item.pictureIds)
							validPictures.get(id).targetIds.push(item.targetId);
					}
					if (
						item.status === "missing" &&
						prior.publishRevision === index.publishRevision &&
						!index.unprocessedAssetIds?.length
					)
						coverage.set(item.targetId, item);
				}
			// Earlier checkpoints may contain two IDs for one playback interval.
			for (const item of validPictures.values()) {
				if (!item.targetIds.length) continue;
				let match;
				try { match = v33 && matchingPlacement(pictures, item, true); }
				catch (error) {
					for (const id of item.targetIds) {
						coverage.delete(id);
						resumePoints.set(id, { targetId: id, nextCheck: error.message });
					}
					trace.push({ tool: "checkpoint_placement_conflict", ...error.fields });
					continue;
				}
				if (!match) {
					pictures.push(item);
					continue;
				}
				match.startOffsetSec ??= item.startOffsetSec;
				match.targetEvidence ??= match.targetIds.map((id) => targetObservation(match, id));
				for (const id of item.targetIds) {
					const result = coverage.get(id);
					if (!result?.pictureIds) continue;
					result.pictureIds = [...new Set(result.pictureIds.map((ref) => ref === item.id ? match.id : ref))];
					if (!match.targetIds.includes(id)) {
						match.targetIds.push(id);
						match.targetEvidence.push(targetObservation(item, id));
					}
				}
			}
			for (let i = pictures.length - 1; i >= 0; i--) {
				const p = pictures[i];
				p.targetIds = p.targetIds.filter((id) => coverage.has(id));
				if (!p.targetIds.length) pictures.splice(i, 1);
			}
			trace.push({
				tool: "checkpoint_resume",
				publishRevision: index.publishRevision,
				targetIds: [...coverage.keys()],
			});
		}
		reopenTiming();
		const canOmitSupport = (target) => roughCut && target.level === "support" &&
			(pictures.length > 0 || segment.targets.some((item) => item.level !== "support"));
		const queue = [...segment.targets];
		for (const target of queue) {
			if (coverage.has(target.id)) continue;
			activeTarget = target;
			if (turns >= turnBudget || (remaining <= 0 && !canOmitSupport(target) && !resumePoints.get(target.id)?.placement)) {
				trace.push({
					targetId: target.id,
					status: "pending",
					code: "SELECTION_BUDGET",
					detail: "待完成目标可在下次查片时续接。",
				});
				break;
			}
			let feedback = "";
			let toolError;
			let frameRead;
			const restored = targetSearches(target.id).at(-1);
			let searched = Boolean(restored);
			if (restored) {
				const catalog = await validateIndex(await readIndex({ signal }));
				const evidenceQuery = directClip && !restored.candidates.length
					? targetSearches(target.id).findLast((query) => query.candidates.some((asset) =>
						hasTargetFrames(target.id, query.queryId, asset)))
					: undefined;
				const activeQuery = evidenceQuery ?? restored;
				index = { ...catalog, queryId: activeQuery.queryId, candidates: activeQuery.candidates.flatMap((saved) => {
					if (evidenceQuery && !hasTargetFrames(target.id, activeQuery.queryId, saved)) return [];
					const asset = catalog.candidates.find((item) => sameSource(saved, item));
					if (!asset) return [];
					const ranges = saved.ranges.flatMap(({ rangeId, ranking }) => {
						const range = asset.ranges.find((item) => item.rangeId === rangeId);
						return range ? [{ ...range, ranking }] : [];
					});
					return [{ ...asset, ranges }];
				}) };
				trace.push({ targetId: target.id, tool: "query_resume", queryId: restored.queryId });
			}
			let searchFailure;
			const frameFailures = new Map();
			const blocker = () => searchFailure ?? frameFailures.values().next().value ??
				(index?.unprocessedAssetIds?.length ? {
					code: "INDEX_INCOMPLETE", detail: "仍有授权素材未解析或解析失败。",
				} : undefined);
			let resume = resumePoints.get(target.id) ?? { targetId: target.id };
			let n3Review = restored && !projectSearch ? resume.n3Review : undefined;
			const rememberPosition = (position) => {
				resume = { ...resume, ...position };
				resumePoints.set(target.id, resume);
			};
			while (turns < turnBudget && !coverage.has(target.id)) {
				signal.throwIfAborted();
				turns++;
				const orderedFrames = [...frames.values()].sort(
					(a, b) =>
						a.assetId.localeCompare(b.assetId) || a.frameAtSec - b.frameAtSec,
				);
				const queries = targetSearches(target.id);
				const matched = searched ? index.candidates ?? [] : [];
				const activeFrameIds = directClip && new Set(frameReads.filter((read) => read.targetId === target.id)
					.flatMap(({ frames }) => frames.map(({ id }) => id)));
				const eligibleFrames = orderedFrames.filter((frame) => matched.some((candidate) => sameSource(candidate, frame)) &&
					(!activeFrameIds || activeFrameIds.has(frame.id)));
				const canOmit = !n3Review && canOmitSupport(target);
				const canResolve = canOmit || (searched && (eligibleFrames.length >= 2 || rechecked(target.id) || target.level !== "must" && (matched.length || pictures.length))) || Boolean(searchFailure || (searched && blocker()));
				const noMatchesAfterReview = !projectSearch && rechecked(target.id) && !matched.length && !searchFailure;
				const allowedActions = n3Review ? ["clip_search"] : [
					...(noMatchesAfterReview ? [] : ["clip_search"]),
					...(matched.length ? ["get_frames"] : []), ...(canResolve ? ["resolve"] : []),
				];
				const request = {
					instructions,
					outputSchema: object(fields),
					signal,
					context: {
						manuscript,
						segment,
						activeTarget: target,
						...(sourceTerms.length && { sourceTerms }),
						contextSegments,
						visualMemory,
						placementDurationSec,
						...(fixedWindow && { placementConstraint: (roughCut && estimated ? "本段分配了固定交付时长。" : roughCut ? "按实际连续配音覆盖本段时窗。" : "整段换片保留原时间窗。") + "本段所有目标的采用画面连续放置，原片时长合计须等于 placementDurationSec。可在有实帧支持的区间内选择起止秒数。", }),
						minPlacementDurationSec,
						usedSources,
						repair,
						maxPlacementDurationSec,
						remainingPlacementSec:
							placementDurationSec == null
								? null
								: Math.max(0, placementDurationSec - totalPictureSeconds([], pictures, v33)),
						replaceSource: replaceSource && modelSource(replaceSource),
						product: index?.productFacts,
						searched,
						...(v33 && {
							selectionMode: scope.mode,
							queryId: queries.at(-1)?.queryId,
							searchTerms: queries.map(({ terms }) => terms),
							rechecked: rechecked(target.id),
							allowedActions, ...(canOmit && { canOmitSupport: true }), n3Review, excludedSources: queries.at(-1)?.excluded,
							progress: [target.id, Boolean(n3Review), queries.length > 0, rechecked(target.id),
								[...new Set(queries.flatMap((query) => query.candidates.flatMap((candidate) =>
									candidate.ranges.filter((range) => !range.ranking || range.ranking.score > 0)
										.map((range) => candidate.assetId + "/" + range.rangeId))))].length,
								orderedFrames.length, coverage.size],
						}),
						...(directClip && { directClip, activeFrameIds: eligibleFrames.map(({ id }) => id) }),
						candidates: searched ? scopedCandidates(index, directClip) : [],
						unprocessed: searched ? index.coverage?.unprocessedDetails : undefined,
						resume,
						retainedPictures: pictures.map(
							({ id, source, description, targetIds, startOffsetSec }) => ({
								id,
								source: modelSource(source),
								description,
								targetIds,
								...(v33 && { startOffsetSec: startOffsetSec ?? null }),
							}),
						),
						images: orderedFrames.map((frame) => modelSource(withoutPixels(frame))),
						remainingFrames: remaining,
						remainingTurns: turnBudget - turns,
						feedback: feedback || resume.placement?.detail,
						toolError,
						frameRead,
					},
					frames: orderedFrames.map(({ bytes, mimeType }) => ({
						bytes,
						mimeType,
					})),
				};
				let step;
				try {
					step = await decide(request);
					signal.throwIfAborted();
				} catch (failure) {
					signal.throwIfAborted();
					if (problemCode(failure) !== "INVALID_ANALYSIS") throw failure;
					const detail = "上轮输出无法按工具参数解析，请重新提交一个工具动作。";
					toolError = { code: "INVALID_ACTION", detail };
					feedback = detail;
					trace.push({ targetId: target.id, tool: "decision_validation", ...toolError });
					continue;
				}
				const note = Object.fromEntries(["observation", "gap", "nextCheck"]
					.filter((key) => usableText(step?.[key], 500))
					.map((key) => [key, step[key].trim()]));
				if (Object.keys(note).length) {
					trace.push({ targetId: target.id, tool: "agent_decision", round: turns, action: step.action, ...note });
					if (note.nextCheck) rememberPosition({ nextCheck: note.nextCheck });
				}
				feedback = "";
				toolError = undefined;
				frameRead = undefined;
				try {
					if (step?.action === "resolve" && step.outcome === "omitted") {
						if (!canOmit || !usableText(step.detail) || !Array.isArray(step.pictures) || step.pictures.length)
							throw problem("仅可在制作初剪时省略辅助目标。请写明理由并提交空画面列表。", "INVALID_SELECTION");
						coverage.set(target.id, { targetId: target.id, status: "omitted", detail: step.detail.trim() });
						break;
					}
					if (n3Review && step?.action !== "clip_search")
						throw problem("当前为 N3 局部换词回合，只能提交当前目标的修订词项。", "N3_REWRITE_REQUIRED");
					if (step?.action === "clip_search") {
						if (
							!Array.isArray(step.terms) ||
							(v33 && !step.terms.length) ||
							step.terms.length > 12 ||
							step.terms.some((term) => !usableText(term, 100))
						)
							throw problem(
								"请用最多 12 条简短可见线索查片。",
								"INVALID_SEARCH_TERMS",
							);
						if (noMatchesAfterReview)
							throw problem("该目标已完成 N3 换词复查且无可用候选，请提交缺口。", "RECHECK_EXHAUSTED");
						if (v33 && !projectSearch && searched && !rechecked(target.id)) {
							const first = queries[0];
							if (!n3Review) {
								n3Review = {
									skill: "storyboard", version: scope.storyboardVersion,
									priorQueryId: first.queryId, priorTerms: first.terms, proposedTerms: step.terms,
									projectId: scope.projectId, taskId: scope.taskId, copyRevision: scope.copyRevision,
									segmentId: segment.id, targetId: target.id, criteriaRevision: segment.criteriaRevision,
									skuId: scope.skuId, publishRevision: index.publishRevision, tags: target.tags,
								};
								rememberPosition({ n3Review });
								trace.push({ tool: "n3_rewrite_requested", ...n3Review });
								checkpoint?.(makeReceipt());
								continue;
							}
							if (queryTermsKey(first.terms) === queryTermsKey(step.terms))
								throw problem("N3 换词需要不同于初查的可见词项，不能重复相同词或只调整顺序。", "N3_TERMS_UNCHANGED");
						}
						const clues = !searched && v33
							? (segment.searchClues ?? []).filter((clue) => clue.targetId === target.id)
								.reverse().flatMap((clue) => clue.terms)
							: [];
						const storyboardTerms = !searched && v33 ? target.searchTerms ?? [] : [];
						const visibleTerms = [...new Set([...clues, ...storyboardTerms, ...step.terms])].slice(0, 12);
						const terms = [...new Set([...sourceTerms, ...visibleTerms])];
						// A different query may have displaced a useful candidate. Permit
						// returning to an earlier result, but not repeating the current terms.
						if (projectSearch && searched && queryTermsKey(queries.at(-1).terms) === queryTermsKey(terms))
							throw problem("与上次查片的词项相同，请换用不同的可见线索，或核对已有候选。", "SEARCH_TERMS_UNCHANGED");
						try {
							const queryId = await searchIndex({ targetId: target.id, terms, tags: target.tags, n3Revision: n3Review });
							searched = true;
							searchFailure = undefined;
							if (v33) {
								if (n3Review) trace.push({ tool: "n3_rewrite_applied", ...n3Review, queryId, terms: step.terms });
								n3Review = undefined;
								rememberPosition({ queryId, n3Review: undefined });
								checkpoint?.(makeReceipt());
							}
						} catch (failure) {
							searchFailure = { code: problemCode(failure) ?? "INDEX_UNAVAILABLE", detail: failure.message };
							throw failure;
						}
						continue;
					}
					if (!searched && !(step?.action === "resolve" && step.outcome === "blocked" && searchFailure))
						throw problem("请先调用 clip_search 获取当前目标的候选。", "SEARCH_REQUIRED");
					if (step?.action === "get_frames") {
						const asset = currentCandidate(step.assetId);
						if (
							!Array.isArray(step.times) ||
							step.times.length < 1 ||
							step.times.length > 4
						)
							throw problem("每次 get_frames 接受 1–4 个原片时码。请拆成多次读取。", "FRAME_BATCH_SIZE", {
								minTimes: 1, maxTimes: 4, receivedTimes: step.times?.length,
							});
						if (!directClip && typeof step.supplement !== "boolean")
							throw problem("get_frames 的 supplement 需要布尔值。", "INVALID_FRAME_MODE");
						const outside = step.times.filter((time) => !inRange(time, 0, asset.durationSec));
						if (outside.length)
							throw problem(`取帧时码 ${outside.join("、")} 超出原片范围 [0, ${asset.durationSec}) 秒。`, "FRAME_OUT_OF_RANGE", {
								assetId: asset.assetId, durationSec: asset.durationSec, times: outside,
							});
						let selectedRange;
						let readScope;
						if (directClip) {
							const { rangeId, direction } = step;
							const queryId = index.queryId;
							selectedRange = asset.ranges.find((range) => range.rangeId === rangeId);
							if (direction != null) {
								const adjacent = frameReads.some((read) => read.targetId === target.id && read.queryId === queryId &&
									sameSource(read, asset) && read.frames.some(({ id }) => frames.has(id)) &&
									adjacentRanges(asset.ranges, read).some((range) => range.rangeId === rangeId && range.direction === direction));
								if (!adjacent || !usableText(step.reason, 500))
									throw problem("扩看需要同一原片已读片段对应方向的相邻片段及缺口原因。", "FRAME_ADJACENCY_REQUIRED", { assetId: asset.assetId, rangeId, direction });
							} else if (!matchingRanges(asset.ranges).includes(selectedRange) || !usableText(step.selectionReason, 500)) {
								throw problem("请指明本轮命中的 rangeId，并说明片段描述与目标的匹配依据。", "MATCHED_RANGE_REQUIRED", { assetId: asset.assetId, rangeId });
							}
							const { sourceIn, sourceOut, description } = selectedRange;
							if (step.times.some((time) => !inRange(time, sourceIn, sourceOut)))
								throw problem("请求时码超出所选片段的半开源区间。", "FRAME_OUTSIDE_MATCHED_RANGE", { assetId: asset.assetId, rangeId, sourceIn, sourceOut, times: step.times });
							inspect(index, { assetId: asset.assetId, publishedRunId: asset.publishedRunId, clipId: rangeId, sourceIn, sourceOut }, { readingFrames: true });
							readScope = { targetId: target.id, queryId, assetId: asset.assetId, publishedRunId: asset.publishedRunId,
								rangeId, sourceIn, sourceOut, description,
								...(direction ? { direction, reason: step.reason.trim() } : { selectionReason: step.selectionReason.trim() }) };
						}
						rememberPosition({ assetId: asset.assetId, times: step.times, framesRead: false });
						if (step.times.length > remaining) {
							if (remaining > 0)
								throw problem(`本轮还可读取 ${remaining} 个时码，请缩小本批请求。`, "FRAME_BUDGET_REMAINING", { maxTimes: remaining });
							trace.push({
								targetId: target.id,
								status: "pending",
								code: "SELECTION_BUDGET",
								detail: "本段的读帧预算已用完。",
							});
							remaining = 0;
							break;
						}
						const coarse = coarseReads.get(asset.assetId) ?? [];
						if (!directClip && step.supplement && !coarse.length)
							throw problem("补帧前请先用 supplement=false 粗读同一候选。", "COARSE_READ_REQUIRED", { assetId: asset.assetId });
						const frameWindow = selectedRange ? { fromSec: selectedRange.sourceIn, toSec: selectedRange.sourceOut } : {
							fromSec: Math.max(0, Math.min(...coarse) - 0.5),
							toSec: Math.min(asset.durationSec, Math.max(...coarse) + 0.5),
						};
						const supplement = directClip || step.supplement;
						if (supplement && step.times.some((time) => !inRange(time, frameWindow.fromSec, frameWindow.toSec)))
							throw problem("补帧请求超出已粗读窗口，请缩小补帧范围或先扩大粗读范围。", "SUPPLEMENT_OUTSIDE_WINDOW", {
								assetId: asset.assetId, ...frameWindow, times: step.times,
							});
						const key = JSON.stringify([
							asset.assetId,
							asset.publishedRunId,
							...(readScope ? [target.id, readScope.queryId, readScope.rangeId] : []),
							supplement,
							[...step.times].sort((a, b) => a - b),
						]);
						if (attempts.has(key))
							throw problem(
								"该候选的相同时码已核对，请调整时码或复用已有实帧。",
							);
						remaining -= step.times.length;
						const frameKey = (time) => JSON.stringify([asset.assetId, time]);
						try {
							const result = await readFrames({
								asset,
								times: step.times,
								supplement,
								window: supplement ? frameWindow : undefined,
								signal,
							});
							const accepted = new Set();
							const returned = [];
							for (const {
								frameAtSec,
								requestedAtSec,
								frameRef,
								bytes,
							} of result) {
								if (
									!inRange(frameAtSec, 0, asset.durationSec) ||
									(directClip && !inRange(frameAtSec, frameWindow.fromSec, frameWindow.toSec)) ||
									!step.times.includes(requestedAtSec) ||
									!frameRef ||
									!bytes?.length
								)
									continue;
								const priorFrame = [...frames.values()].find(
									(frame) =>
										sameSource(frame, asset) && frame.frameAtSec === frameAtSec,
								);
								returned.push({ id: priorFrame?.id ?? imageId, requestedAtSec, frameAtSec });
								if (!priorFrame)
									frames.set(imageId, {
										id: imageId++,
										...(v33 && { supplement }),
										assetId: asset.assetId,
										publishedRunId: asset.publishedRunId,
										frameAtSec,
										requestedAtSec,
										frameRef,
										bytes,
										mimeType: "image/jpeg",
									});
								accepted.add(requestedAtSec);
								if (!supplement) coarse.push(requestedAtSec, frameAtSec);
							}
							const missingTimes = step.times.filter((time) => !accepted.has(time));
							if (readScope) {
								const record = { ...readScope, requestedTimes: [...step.times], frames: returned, missingTimes };
								frameReads.push(record);
								const { targetId, publishedRunId, ...modelRead } = record;
								frameRead = { ...modelRead, adjacentRanges: adjacentRanges(asset.ranges, selectedRange) };
							} else frameRead = { assetId: asset.assetId, frames: returned };
							if (!supplement) coarseReads.set(asset.assetId, coarse);
							for (const time of accepted) frameFailures.delete(frameKey(time));
							if (missingTimes.length) {
								feedback = "部分或全部请求未能读取实际帧，请核对时码或换候选。";
								toolError = { code: "FRAMES_NOT_FOUND", detail: feedback, assetId: asset.assetId, times: missingTimes };
								for (const time of missingTimes) frameFailures.set(frameKey(time), toolError);
								rememberPosition({ times: missingTimes });
							} else {
								attempts.add(key);
								rememberPosition({ framesRead: true });
							}
							if (v33) checkpoint?.(makeReceipt());
							trace.push({
								targetId: target.id,
								tool: "get_frames",
								assetId: asset.assetId,
								publishedRunId: asset.publishedRunId,
								supplement,
								...(readScope && { ...readScope, requestedTimes: step.times, missingTimes }),
								frames: readScope ? returned : result.map(withoutPixels),
								...(feedback && { error: feedback }),
							});
						} catch (failure) {
							signal.throwIfAborted();
							if (["QUERY_CHANGED", "SCOPE_MISMATCH"].includes(problemCode(failure))) throw failure;
							feedback = failure.message;
							toolError = { code: problemCode(failure) ?? "FRAMES_NOT_FOUND", detail: feedback, assetId: asset.assetId, times: step.times };
							if (readScope) {
								frameReads.push({ ...readScope, requestedTimes: [...step.times], frames: [], missingTimes: [...step.times], error: feedback });
								checkpoint?.(makeReceipt());
							}
							for (const time of step.times) frameFailures.set(frameKey(time), toolError);
							trace.push({
								targetId: target.id,
								tool: "get_frames",
								assetId: asset.assetId,
								...(readScope && { ...readScope, requestedTimes: step.times }),
								error: feedback,
								code: toolError.code,
							});
						}
						continue;
					}
					if (step?.action !== "resolve")
						throw problem("请提交有效查片、取帧或目标结论。");
					const candidateDecisions = (Array.isArray(step.candidateDecisions) ? step.candidateDecisions : []).slice(0, 24).filter((entry) =>
						entry && Number.isFinite(entry.sourceIn) && Number.isFinite(entry.sourceOut) &&
						usableText(entry.reason, 500) && orderedFrames.some((frame) =>
							frame.assetId === entry.assetId &&
							inRange(frame.frameAtSec, entry.sourceIn, entry.sourceOut),
						),
					);
					const unresolved = blocker();
					if (resume.placement && ["partial", "missing"].includes(step.outcome) &&
						(resume.placement.priorStatus === "covered" || step.outcome === "missing"))
						throw problem(resume.placement.detail, "PLACEMENT_DURATION");
					if ((step.outcome === "missing" || step.outcome === "partial") && unresolved)
						throw problem(unresolved.detail, unresolved.code);
					if (v33 && (target.level === "must" || !matched.length && !pictures.length) && ["partial", "missing"].includes(step.outcome) && !rechecked(target.id))
						throw problem(projectSearch
							? "请先为当前目标换用不同的可见词项执行 clip_search，再依据回执说明缺口。"
							: "该必需目标仍缺匹配。请按 N3 的目标和检索条件改用其他可见词项，再调用 clip_search。", "RECHECK_REQUIRED");
					if (step.outcome === "blocked" || step.outcome === "missing") {
						if (!usableText(step.detail) || step.pictures?.length)
							throw problem("请说明本目标的阻断或缺片情况，画面列表应为空。");
						if (step.outcome === "blocked" && !unresolved)
							throw problem("当前目标没有工具返回的阻断原因。");
						coverage.set(target.id, step.outcome === "blocked"
							? { targetId: target.id, status: "blocked", code: unresolved.code, detail: unresolved.detail }
							: { targetId: target.id, status: "missing", detail: step.detail.trim() });
					} else {
						if (
							!Array.isArray(step.pictures) ||
							!step.pictures.length ||
							step.pictures.length > 8 ||
							(step.outcome !== "covered" &&
								!(step.outcome === "partial" && usableText(step.detail)))
						)
							throw problem(
								"覆盖结论需要逐条区间及可核对依据，部分覆盖需要说明缺口。",
							);
						const review = (source) =>
							reviewPicture({
								source: { ...source, publishedRunId: currentCandidate(source?.assetId, source?.evidenceIds).publishedRunId },
									frames: directClip ? new Map(eligibleFrames.map((frame) => [frame.id, frame])) : frames, v33,
								inspect: inspectUnused,
							});
						let selected = step.pictures.map(review);
						let detail = step.detail;
						const requiredSec = totalPictureSeconds(pictures, selected, v33);
						if (
							exceedsPlacement(requiredSec) &&
							turns < turnBudget
						) {
							turns++;
							const placementReview = {
								requiredSec,
								overBySec: requiredSec - maxPlacementDurationSec,
								pictures: step.pictures,
							};
							const record = {
								targetId: target.id,
								tool: "placement_review",
								windowSec: maxPlacementDurationSec,
								requiredSec,
								accepted: false,
							};
							try {
								const result = await decide({
									...request,
									instructions: request.instructions + "\n正在复核一个已通过画面证据检查但超出成片窗的选段。直接以 resolve 尝试在已读实帧中找同等覆盖、更短的播放范围，给出区间内的证据和实际描述。如果无法保留覆盖与证据，请原样返回。使用自主确定的原片起止点，保持此前已通过的目标区间。",
									context: {
										...request.context,
										remainingTurns: turnBudget - turns,
										feedback: "采用画面的合计时长超出当前成片窗，请在保留证据的前提下复核。",
										placementReview,
									},
								});
								if (
									result?.action === "resolve" &&
									result.outcome === step.outcome &&
									(result.outcome !== "partial" || usableText(result.detail)) &&
									Array.isArray(result.pictures) &&
									result.pictures.length > 0 &&
									result.pictures.length <= 8
								) {
									const recut = result.pictures.map(review);
									const duration = totalPictureSeconds(pictures, recut, v33);
									if (!exceedsPlacement(duration)) {
										selected = recut;
										detail = result.detail;
										record.accepted = true;
										record.revisedSec = duration;
									}
								}
							} catch (failure) {
								signal.throwIfAborted();
								if (failure.code === "QUERY_CHANGED" || failure.extra?.code === "QUERY_CHANGED")
									throw failure;
								record.error = failure.message;
							}
							trace.push(record);
						}
						if (fixedWindow) {
							const duration = totalPictureSeconds(pictures, selected, v33);
							const lastTarget = segment.targets.every(t => t.id === target.id || coverage.has(t.id));
							if ((lastTarget || duration > placementDurationSec) && playbackTick(duration) !== playbackTick(placementDurationSec))
								throw new Error(`${roughCut ? "本段分配时长为" : "整段原时间窗为"} ${placementDurationSec} 秒，已选区间合计 ${duration} 秒。请用已查证的区间调整起止点或补充实帧，保留该段时长。`);
							let cursor = window.startSec;
							for (const item of selected) {
								const end = cursor + item.source.sourceOut - item.source.sourceIn;
								const outside = item.evidence.find(frame => !frameFitsPlacement(frame, item.source, cursor, end));
								if (outside) throw new Error(`实帧 ${outside.frameAtSec} 秒在原生播放时码取整后落到采用区间之外。请换用确实在区间内的证据帧，或保持时长平移源区间。`);
								cursor = end;
							}
						}
						const ids = new Set();
						for (const item of selected) {
							const shared = matchingPlacement(pictures, item, v33);
							if (shared) {
								if (!shared.targetIds.includes(target.id)) {
									if (v33) {
										shared.startOffsetSec ??= item.startOffsetSec;
										shared.targetEvidence ??= shared.targetIds.map((id) => targetObservation(shared, id));
										shared.targetEvidence.push(targetObservation(item, target.id));
									}
									shared.targetIds.push(target.id);
								}
								ids.add(shared.id);
							} else {
								let id;
								do {
									id = `picture-${++pictureId}`;
								} while (pictures.some((picture) => picture.id === id));
								pictures.push({ ...item, id, targetIds: [target.id] });
								ids.add(id);
							}
						}
						coverage.set(target.id, {
							targetId: target.id,
							status: step.outcome,
							pictureIds: [...ids],
							...(step.outcome === "partial"
								? { detail: detail.trim() }
								: {}),
						});
					}
					if (coverage.has(target.id)) trace.push({
						tool: "candidate_decision",
						targetId: target.id,
						outcome: coverage.get(target.id).status,
						excluded: candidateDecisions,
							unread: (index?.candidates ?? []).flatMap((candidate) =>
							candidate.ranges.filter((range) => !orderedFrames.some((frame) =>
								sameSource(candidate, frame) && inRange(frame.frameAtSec, range.sourceIn, range.sourceOut),
							)).map(({ rangeId }) => ({ assetId: candidate.assetId, rangeId })),
						),
					});
				} catch (failure) {
					signal.throwIfAborted();
					const code = problemCode(failure);
					if (code === "QUERY_CHANGED" || code === "SCOPE_MISMATCH") throw failure;
					feedback = failure.message;
					toolError = { code: code ?? "INVALID_SELECTION", detail: feedback, ...failure.fields };
					trace.push({
						targetId: target.id,
						tool: "decision_validation",
						action: step?.action,
						code: toolError.code,
						error: feedback,
						...(step?.action === "get_frames" && {
							requested: {
								assetId: step.assetId,
								times: step.times,
								supplement: step.supplement,
									...(directClip && { rangeId: step.rangeId, direction: step.direction, reason: step.reason }),
							},
						}),
						...(step?.action === "resolve" &&
							Array.isArray(step.pictures) && {
								proposedRanges: step.pictures.map((picture) => ({
									assetId: picture?.assetId,
									sourceIn: picture?.sourceIn,
									sourceOut: picture?.sourceOut,
									evidenceIds: picture?.evidenceIds,
								})),
							}),
					});
				}
			}
			if (coverage.has(target.id)) {
				trace.push({ targetId: target.id, ...coverage.get(target.id) });
				queue.push(...reopenTiming());
				checkpoint?.(makeReceipt());
			} else if (turns >= turnBudget) {
				trace.push({
					targetId: target.id,
					status: "pending",
					code: "SELECTION_BUDGET",
					detail: "本段的查片轮次已用完。",
				});
			}
		}
		activeTarget = undefined;
		if (index && turns) await validateIndex(await readIndex({ signal }));
	} catch (failure) {
		const code = signal.aborted
			? "SELECTION_STOPPED"
			: (problemCode(failure) ?? "SELECTION_FAILED");
		const detail = signal.aborted
			? "查片已停止，可保留已核对结果后续查。"
			: failure?.message || "查片未能完成。";
		trace.push({ targetId: activeTarget?.id, code, detail });
		if (!signal.aborted && code !== "SELECTION_BUDGET") {
			const invalidated = code === "QUERY_CHANGED" || code === "SCOPE_MISMATCH" || !activeTarget;
			for (const target of segment.targets) {
				if (invalidated || !index || target.id === activeTarget?.id)
					coverage.set(target.id, {
						targetId: target.id,
						status: "blocked",
						code,
						detail,
					});
			}
			if (invalidated) {
				pictures.length = 0;
				resumePoints.clear();
				return {
					selection: makeReceipt(),
					trace,
					skillVersion: skill.version,
					invalidated: true,
				};
			}
		}
	}
	const selection = makeReceipt();
	checkpoint?.(selection);
	return { selection, trace, skillVersion: skill.version };
}
