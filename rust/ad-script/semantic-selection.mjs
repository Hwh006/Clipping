import { frameMatchesSourceWindow, sourceWindowsOverlap } from "./semantic-window.mjs";

const fields = {
	action: { type: "string", enum: ["clip_search", "get_frames", "resolve"] },
	terms: { type: "array", items: { type: "string" } },
	assetId: { type: "string" },
	publishedRunId: { type: "string" },
	times: { type: "array", items: { type: "number" } },
	supplement: { type: "boolean" },
	outcome: { type: "string", enum: ["", "covered", "partial", "missing"] },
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
			publishedRunId: { type: "string" },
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

const protocol = `当前轮只处理 activeTarget。已有相关候选时先读帧。候选不足时用 action=clip_search 提交简短可见线索 terms，由宿主沿用本目标标签和任务范围。
候选的 N1 描述和索引段用于定位。命中动作后，沿同一原片对照前后实帧，再确定可跨相邻索引段的 sourceIn/sourceOut。minPlacementDurationSec 是无配音段的最低画面时长，需要更长时可保留完整动作。maxPlacementDurationSec 有值时是配音或既有编辑窗的上限。null 表示未限制该端。
remainingPlacementSec 是以段窗计算的未覆盖时长参考。查询时给后续目标留位置，最后一个目标可用相容实帧补齐。采用区间连续放置，startOffsetSec 不能留下空档。没有必要的局部定位时填 null，由工作台连续顺排。usedSources 是其他文案段已占用的原片区间，采用区间不得和这些内容重叠。同一原片的其他无重叠区间可继续取帧和选用。
选择 get_frames 时复制候选 assetId、publishedRunId 和 1–4 个有效原片时码。若相关的起手、操作或结果分布在相邻索引段，粗读各相关段的内部时码，确认它们是否属于同一次动作。向动作前后扩大已读范围时，用 supplement=false 继续读取原片，包括命中索引段之外。已粗读窗口内需要更密的帧时用 supplement=true。实际图片按 context.images 顺序提供，以 frameAtSec 判断实际时码。粗读可能返回请求时码之后的索引帧。若要看边界前的动作却读到了边界后的帧，请向前调取帧时码，或在已粗读窗口内用 supplement=true 读取。目标要求包含准备动作时，须看到动作起效之前的实帧再确认完整。
repair 有值时，按 reason 修正空档或字幕错位，cues 是各目标相对本段起点的实际字幕时窗。以 resolve 返回当前目标的 covered、partial 或 missing。操作画面交 covered 前，在 reason 写明每次「起效前实帧 → 起效实帧」「完成前实帧 → 结果实帧」的实际时码与可见变化。缺相邻对照时继续读帧。covered/partial 交一条或多条按播放顺序排列的 pictures。evidenceIds 填同一原片及发布版本、实际时码位于采用区间 [sourceIn, sourceOut) 的实帧 id，至少两个不同时刻，覆盖每个采用的索引段。请求时码在入点和出点之间（含两端），实际时码因取帧偏差越界且与请求时码相差不超过 0.2 秒时，仍可引用并保留实际时码。主动请求的范围外对照帧留作上下文。partial 另填未覆盖详情。没有可用范围时提交 missing 加说明，仅可在核对过授权范围的可用候选后使用。candidateDecisions 记录看过但排除的重要候选及其时码和理由。宿主记录工具失败、预算和停止状态。startOffsetSec 表示相对本段起点的位置，暂不确定填 null。闲置字段使用空串、空数组或 false。`;

const sameSource = (a, b) =>
	a.assetId === b.assetId && a.publishedRunId === b.publishedRunId;
const samePlacement = (a, b) =>
	sameSource(a.source, b.source) &&
	a.source.sourceIn === b.source.sourceIn &&
	a.source.sourceOut === b.source.sourceOut &&
	(a.startOffsetSec ?? null) === (b.startOffsetSec ?? null);
const pictureSeconds = ({ source }) => source.sourceOut - source.sourceIn;

function totalPictureSeconds(accepted, proposed = []) {
	const distinct = [...accepted];
	for (const picture of proposed)
		if (!distinct.some((item) => samePlacement(item, picture)))
			distinct.push(picture);
	return distinct.reduce((total, picture) => total + pictureSeconds(picture), 0);
}
const inRange = (time, from, to) =>
	Number.isFinite(time) && time >= from && time < to;
const usableText = (value, max = 1600) =>
	typeof value === "string" && value.trim() && value.length <= max;
const withoutPixels = ({ bytes, mimeType, ...ref }) => ref;
const problem = (message, code = "INVALID_SELECTION") =>
	Object.assign(new Error(message), { code });

/** Resolve one proposed half-open interval against a freshly scoped published index. */
export function semanticSource({
	index,
	source,
	validateContinuousRange,
	current,
}) {
	const asset = index.candidates?.find((item) => sameSource(item, source));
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

function scopedCandidates(index) {
	return (index.candidates ?? []).map(
		({
			assetId,
			sourceName,
			publishedRunId,
			durationSec,
			summary,
			ranges,
		}) => ({
			assetId,
			sourceName,
			publishedRunId,
			durationSec,
			summary,
			ranges: ranges.map(
				({ rangeId, sourceIn, sourceOut, description, tags, ranking }) => ({
					rangeId,
					sourceIn,
					sourceOut,
					description,
					tags,
					ranking,
				}),
			),
		}),
	);
}

function reviewPicture({ source, frames, inspect }) {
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
		if (!frameMatchesSourceWindow(ref, source))
			throw problem(
				`实帧 #${id} 的实际时码 ${ref.frameAtSec} 秒超出采用区间 [${source.sourceIn}, ${source.sourceOut})，且请求时码 ${ref.requestedAtSec} 秒不满足 0.2 秒取帧容差。请引用区间内实帧或重新取帧。`,
			);
		refs.push(ref);
	}
	if (new Set(refs.map(({ frameAtSec }) => frameAtSec)).size < 2)
		throw problem("采用区间需要引用至少两个不同时码的实帧。");
	for (const range of inspected.asset.ranges) {
		if (
			inspected.rangeIds.includes(range.rangeId) &&
			!refs.some(({ frameAtSec }) =>
				inRange(frameAtSec, range.sourceIn, range.sourceOut),
			)
		)
			throw problem(
				`采用区间内 [${Math.max(source.sourceIn, range.sourceIn)}, ${Math.min(source.sourceOut, range.sourceOut)}) 缺少该索引段的实帧。请在此范围补读并引用实帧，或根据目标调整采用区间。`,
			);
	}
	return {
		source: inspected.identity,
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
	window,
	usedSources = [],
	repair,
	replaceSource,
	prior,
	signal,
	skill,
	decide,
	search,
	readFrames,
	inspect,
	checkpoint,
	frameBudget = 32,
	turnBudget = 24,
}) {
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
	const placementDurationSec = window ? window.endSec - window.startSec : null;
	const estimated = window?.basis === "estimated";
	const maxPlacementDurationSec = estimated ? null : placementDurationSec;
	const inspectUnused = (source) => {
		const inspected = inspect(index, source);
		const conflict = usedSources.find((used) => sourceWindowsOverlap(inspected.identity, used));
		if (conflict)
			throw problem(`该源区间与文案段 ${conflict.segmentId} 已采用的 ${conflict.sourceIn}–${conflict.sourceOut} 秒重叠，请换区间或候选。`);
		return inspected;
	};
	const makeReceipt = () => {
		const byOffset = [...pictures].sort(
			(a, b) => a.startOffsetSec - b.startOffsetSec,
		);
		let end = 0;
		const hasOffsets = byOffset.every((entry) => {
			const valid =
				Number.isFinite(entry.startOffsetSec) &&
				(estimated
					? Math.abs(entry.startOffsetSec - end) <= 1e-8
					: entry.startOffsetSec + 1e-6 >= end);
			end =
				entry.startOffsetSec + (entry.source.sourceOut - entry.source.sourceIn);
			return (
				valid && (maxPlacementDurationSec == null || end - 1e-8 <= maxPlacementDurationSec)
			);
		});
		const ordered = hasOffsets ? byOffset : pictures;
		const offsets = hasOffsets
			? ordered.map(({ id, startOffsetSec }) => ({
					pictureId: id,
					startSec: startOffsetSec,
				}))
			: [];
		return {
			projectId: scope.projectId,
			taskId: scope.taskId,
			copyRevision: scope.copyRevision,
			segmentId: segment.id,
			criteriaRevision: segment.criteriaRevision,
			publishRevision: index?.publishRevision,
			pictures: ordered.map(({ startOffsetSec, ...picture }) => picture),
			coverage: segment.targets.map(
				({ id }) => coverage.get(id) ?? { targetId: id, status: "pending" },
			),
			...(offsets.length ? { pictureOffsets: offsets } : {}),
		};
	};
	const searchIndex = async ({ targetId, terms = [], tags = [] }) => {
		const result = await search({ terms, tags, signal });
		if (
			!usableText(result?.publishRevision) ||
			result.queryStatus !== "succeeded"
		)
			throw problem("素材查询未返回可用发布索引。", "INDEX_UNAVAILABLE");
		trace.push({
			tool: "clip_search",
			targetId,
			terms,
			tags,
			queryId: result.queryId,
			publishRevision: result.publishRevision,
			assetIds: (result.candidates ?? []).map(({ assetId }) => assetId),
			matches: (result.candidates ?? []).flatMap(({ assetId, ranges }) =>
				ranges.filter(({ ranking }) => ranking?.score > 0)
					.map(({ rangeId, sourceIn, sourceOut, ranking }) => ({ assetId, rangeId, sourceIn, sourceOut, ranking })),
			),
			unprocessed: result.coverage?.unprocessedDetails ?? [],
		});
		if (
			index &&
			(index.publishRevision !== result.publishRevision ||
				JSON.stringify(index.productFacts) !==
					JSON.stringify(result.productFacts))
		)
			throw problem(
				"查片期间素材发布或访问范围已变化，请重新核对。",
				"QUERY_CHANGED",
			);
		index = result;
	};
	let activeTarget;
	try {
		await searchIndex({});
		if (prior) {
			const validPrior =
				prior.projectId === scope.projectId &&
				prior.taskId === scope.taskId &&
				prior.copyRevision === scope.copyRevision &&
				prior.criteriaRevision === segment.criteriaRevision &&
				prior.segmentId === segment.id;
			const validPictures = new Map();
			if (validPrior)
				for (const item of prior.pictures) {
					try {
						inspectUnused(item.source);
						validPictures.set(item.id, {
							...item,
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
					if (!segment.targets.some(({ id }) => id === item.targetId)) continue;
					if (
						(item.status === "covered" || item.status === "partial") &&
						item.pictureIds.every((id) => validPictures.has(id))
					) {
						if (
							item.status === "partial" &&
							prior.publishRevision !== index.publishRevision
						)
							continue;
						coverage.set(item.targetId, item);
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
			for (const item of validPictures.values())
				if (item.targetIds.length) pictures.push(item);
			trace.push({
				tool: "checkpoint_resume",
				publishRevision: index.publishRevision,
				targetIds: [...coverage.keys()],
			});
		}
		for (const target of segment.targets) {
			if (coverage.has(target.id)) continue;
			activeTarget = target;
			if (target.tags.length) await searchIndex({ targetId: target.id, tags: target.tags });
			if (turns >= turnBudget || remaining <= 0) {
				trace.push({
					targetId: target.id,
					status: "pending",
					code: "SELECTION_BUDGET",
					detail: "待完成目标可在下次查片时续接。",
				});
				break;
			}
			if (!index.candidates?.length) {
				coverage.set(
					target.id,
					index.unprocessedAssetIds?.length
						? {
								targetId: target.id,
								status: "blocked",
								code: "INDEX_INCOMPLETE",
								detail: "授权范围内有素材未解析或解析失败。",
							}
						: {
								targetId: target.id,
								status: "missing",
								detail: "当前授权范围没有已发布的可用区间。",
							},
				);
				continue;
			}
			let feedback = "";
			let frameFailure;
			let badDecisions = 0;
			let queryAttempts = 0;
			while (turns < turnBudget && !coverage.has(target.id)) {
				signal.throwIfAborted();
				turns++;
				const orderedFrames = [...frames.values()].sort(
					(a, b) =>
						a.assetId.localeCompare(b.assetId) || a.frameAtSec - b.frameAtSec,
				);
				const request = {
					instructions: skill.body + "\n" + protocol,
					outputSchema: object(fields),
					signal,
					context: {
						manuscript,
						segment,
						activeTarget: target,
						contextSegments,
						placementDurationSec,
						minPlacementDurationSec: estimated ? placementDurationSec : null,
						usedSources,
						repair,
						maxPlacementDurationSec,
						remainingPlacementSec:
							placementDurationSec == null
								? null
								: Math.max(0, placementDurationSec - totalPictureSeconds(pictures)),
						replaceSource,
						product: index.productFacts,
						candidates: scopedCandidates(index),
						unprocessed: index.coverage?.unprocessedDetails,
						retainedPictures: pictures.map(
							({ id, source, description, targetIds }) => ({
								id,
								source,
								description,
								targetIds,
							}),
						),
						images: orderedFrames.map(withoutPixels),
						remainingFrames: remaining,
						remainingTurns: turnBudget - turns,
						feedback,
					},
					frames: orderedFrames.map(({ bytes, mimeType }) => ({
						bytes,
						mimeType,
					})),
				};
				const step = await decide(request);
				signal.throwIfAborted();
				try {
					if (step?.action === "clip_search") {
						if (
							++queryAttempts > 3 ||
							!Array.isArray(step.terms) ||
							step.terms.length > 12 ||
							step.terms.some((term) => !usableText(term, 100))
						)
							throw problem(
								"每项目标按简短可见线索查片，请用现有候选继续取帧。",
							);
						await searchIndex({
							targetId: target.id,
							terms: step.terms,
							tags: target.tags,
						});
						feedback = "";
						continue;
					}
					if (step?.action === "get_frames") {
						const asset = index.candidates.find((item) =>
							sameSource(item, step),
						);
						if (!asset) {
							const candidate = index.candidates.find(({ assetId }) => assetId === step.assetId);
							throw problem(candidate
								? `原片 ${candidate.sourceName} 的当前 publishedRunId 是 ${candidate.publishedRunId}，请复制该发布版本。`
								: "assetId 未匹配当前候选。请复制 context.candidates 中的 assetId，保留其原片版本与时码。");
						}
						if (
							!Array.isArray(step.times) ||
							step.times.length < 1 ||
							step.times.length > 4
						)
							throw problem("每次 get_frames 接受 1–4 个原片时码。请拆成多次读取。");
						const outside = step.times.filter((time) => !inRange(time, 0, asset.durationSec));
						if (outside.length)
							throw problem(`取帧时码 ${outside.join("、")} 超出原片范围 [0, ${asset.durationSec}) 秒。`);
						if (step.times.length > remaining) {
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
						if (step.supplement && !coarse.length)
							throw problem("补帧前请先用 supplement=false 粗读同一候选。");
						const frameWindow = {
							fromSec: Math.max(0, Math.min(...coarse) - 0.5),
							toSec: Math.min(asset.durationSec, Math.max(...coarse) + 0.5),
						};
						const supplement = !!step.supplement && step.times.every(
							(time) => inRange(time, frameWindow.fromSec, frameWindow.toSec),
						);
						const expanded = step.supplement && !supplement;
						const key = JSON.stringify([
							asset.assetId,
							asset.publishedRunId,
							supplement,
							[...step.times].sort((a, b) => a - b),
						]);
						if (attempts.has(key))
							throw problem(
								"该候选的相同时码已核对，请调整时码或复用已有实帧。",
							);
						attempts.add(key);
						remaining -= step.times.length;
						try {
							const result = await readFrames({
								asset,
								times: step.times,
								supplement,
								window: supplement ? frameWindow : undefined,
								signal,
							});
							const accepted = new Set();
							const frameCount = frames.size;
							for (const {
								frameAtSec,
								requestedAtSec,
								frameRef,
								bytes,
							} of result) {
								if (
									!inRange(frameAtSec, 0, asset.durationSec) ||
									!step.times.includes(requestedAtSec) ||
									!frameRef ||
									!bytes?.length
								)
									continue;
								const priorFrame = [...frames.values()].find(
									(frame) =>
										sameSource(frame, asset) && frame.frameAtSec === frameAtSec,
								);
								if (!priorFrame)
									frames.set(imageId, {
										id: imageId++,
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
							if (!supplement) coarseReads.set(asset.assetId, coarse);
							if (frames.size > frameCount) badDecisions = 0;
							feedback =
								accepted.size === step.times.length
									? ""
									: "部分或全部请求未能读取实际帧，请核对时码或换候选。";
							if (feedback)
								frameFailure = { code: "FRAMES_NOT_FOUND", detail: feedback };
							trace.push({
								targetId: target.id,
								tool: "get_frames",
								assetId: asset.assetId,
								publishedRunId: asset.publishedRunId,
								supplement,
								...(expanded && { requestedSupplement: true }),
								frames: result.map(withoutPixels),
								...(feedback && { error: feedback }),
							});
							if (expanded && !feedback)
								feedback = "该请求超出已粗读窗口，已按同一原片时码先粗读。请以实际帧时码为准，必要时再补帧。";
						} catch (failure) {
							signal.throwIfAborted();
							if (
								failure.code === "QUERY_CHANGED" ||
								failure.extra?.code === "QUERY_CHANGED"
							)
								throw failure;
							frameFailure = {
								code: failure.extra?.code ?? failure.code ?? "FRAMES_NOT_FOUND",
								detail: failure.message,
							};
							feedback = frameFailure.detail;
							trace.push({
								targetId: target.id,
								tool: "get_frames",
								assetId: asset.assetId,
								error: feedback,
								code: frameFailure.code,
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
					if (step.outcome === "missing" && usableText(step.detail)) {
						if (index.unprocessedAssetIds?.length || frameFailure) {
							const failure = frameFailure ?? {
								code: "INDEX_INCOMPLETE",
								detail: "仍有授权素材未解析或解析失败。",
							};
							coverage.set(target.id, {
								targetId: target.id,
								status: "blocked",
								...failure,
							});
						} else {
							if (
								index.candidates.some((candidate) =>
									candidate.ranges.some(
										(range) =>
											!orderedFrames.some(
												(frame) =>
													sameSource(candidate, frame) &&
													inRange(
														frame.frameAtSec,
														range.sourceIn,
														range.sourceOut,
													),
											),
									),
								)
							)
								throw problem(
									"尚有可用索引区间没有读到实帧，不能确认缺片。请继续核对。",
								);
							coverage.set(target.id, {
								targetId: target.id,
								status: "missing",
								detail: step.detail.trim(),
							});
						}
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
						if (
							step.outcome === "partial" &&
							(frameFailure || index.unprocessedAssetIds?.length)
						) {
							const failure = frameFailure ?? {
								code: "INDEX_INCOMPLETE",
								detail: "仍有授权素材未解析或解析失败。",
							};
							coverage.set(target.id, {
								targetId: target.id,
								status: "blocked",
								...failure,
							});
							break;
						}
						const review = (source) =>
							reviewPicture({
								source,
								frames,
								inspect: inspectUnused,
							});
						let selected = step.pictures.map(review);
						let detail = step.detail;
						if (step.outcome === "partial" && !frameFailure && remaining > 0) {
							const otherMatches = index.candidates.filter((candidate) =>
								candidate.ranges.some(({ ranking }) => ranking?.score > 0) &&
								selected.every(({ source }) => source.assetId !== candidate.assetId),
							);
							const compared = otherMatches.some((candidate) =>
								candidate.ranges.some(({ ranking, sourceIn, sourceOut }) =>
									ranking?.score > 0 && orderedFrames.some((frame) =>
										sameSource(candidate, frame) && inRange(frame.frameAtSec, sourceIn, sourceOut),
									),
								),
							);
							const alternative = compared ? undefined : otherMatches[0];
							if (alternative)
								throw problem(`部分覆盖前请先核对另一条有检索命中的候选 ${alternative.sourceName}（${alternative.assetId}），优先查看缺失阶段或可辨认的位置。`);
						}
						const requiredSec = totalPictureSeconds(pictures, selected);
						if (
							maxPlacementDurationSec != null &&
							requiredSec > maxPlacementDurationSec + 1e-8 &&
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
									const duration = totalPictureSeconds(pictures, recut);
									if (duration <= maxPlacementDurationSec + 1e-8) {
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
						const ids = new Set();
						for (const item of selected) {
							const shared = pictures.find((picture) => samePlacement(item, picture));
							if (shared) {
								if (!shared.targetIds.includes(target.id))
									shared.targetIds.push(target.id);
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
						unread: (index.candidates ?? []).flatMap((candidate) =>
							candidate.ranges.filter((range) => !orderedFrames.some((frame) =>
								sameSource(candidate, frame) && inRange(frame.frameAtSec, range.sourceIn, range.sourceOut),
							)).map(({ rangeId }) => ({ assetId: candidate.assetId, rangeId })),
						),
					});
				} catch (failure) {
					signal.throwIfAborted();
					if (
						failure.code === "QUERY_CHANGED" ||
						failure.extra?.code === "QUERY_CHANGED"
					)
						throw failure;
					feedback = failure.message;
					trace.push({
						targetId: target.id,
						tool: "decision_validation",
						action: step?.action,
						error: feedback,
						...(step?.action === "get_frames" && {
							requested: {
								assetId: step.assetId,
								publishedRunId: step.publishedRunId,
								times: step.times,
								supplement: step.supplement,
							},
						}),
						...(step?.action === "resolve" &&
							Array.isArray(step.pictures) && {
								proposedRanges: step.pictures.map((picture) => ({
									assetId: picture?.assetId,
									publishedRunId: picture?.publishedRunId,
									sourceIn: picture?.sourceIn,
									sourceOut: picture?.sourceOut,
									evidenceIds: picture?.evidenceIds,
								})),
							}),
					});
					if (++badDecisions >= 3)
						coverage.set(target.id, {
							targetId: target.id,
							status: "blocked",
							...(frameFailure ?? {
								code: "INVALID_SELECTION",
								detail: feedback,
							}),
						});
				}
			}
			if (coverage.has(target.id)) {
				trace.push({ targetId: target.id, ...coverage.get(target.id) });
				checkpoint?.(makeReceipt());
			} else if (frameFailure) {
				coverage.set(target.id, {
					targetId: target.id,
					status: "blocked",
					...frameFailure,
				});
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
		await searchIndex({});
	} catch (failure) {
		const code = signal.aborted
			? "SELECTION_STOPPED"
			: (failure.extra?.code ?? failure.code ?? "SELECTION_FAILED");
		const detail = signal.aborted
			? "查片已停止，可保留已核对结果后续查。"
			: failure.message || "查片未能完成。";
		trace.push({ targetId: activeTarget?.id, code, detail });
		if (!signal.aborted) {
			const invalidated = code === "QUERY_CHANGED" || !activeTarget;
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
