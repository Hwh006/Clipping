import { rankSegmentCandidates } from "../../rust/ad-script/segment-ranking.mjs";
import { mediaRoute } from "../../rust/ad-script/codex-model.mjs";
import { randomUUID, createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import {
	basename,
	dirname,
	extname,
	join,
	resolve,
} from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { firstFrame } from "./thumbnail.mjs";
import { initializeHome } from "./seed.mjs";
import { verifiedSelection } from "./verified-selection.mjs";
import { shotSelections } from "./shot-selections.mjs";
import { legacySelectionPrompt, clipSelectionSkill, activateDialogueSkill } from "../../skills/registry.mjs";
import { loadVideoPreprocessingRules } from "./video-preprocessing/load-rules.mjs";
import { semanticSource, selectSemanticSegment } from "../../rust/ad-script/semantic-selection.mjs";
import { aiRouteForRequest, deepseekCredential, resolveRunProfile } from "../ad-runtime/ai-settings.mjs";
import { appendModelLog } from "../ad-runtime/model-log.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const fixture = resolve(
	process.env.OPENCUT_AD_FIXTURE ||
		join(repo, "../../OpenFilm实拍测试数据/瑞士力康磁吸厨房剪刀"),
);
const home = resolve(
	process.env.OPENCUT_AD_HOME ||
		join(homedir(), "Library/Application Support/OpenCut/AdLibrary"),
);
const error = (message, status) =>
	Object.assign(new Error(message), { status });
const mediaUrl = (ref, projectId) =>
	"/api/ad-library/media?ref=" + encodeURIComponent(ref) +
	(projectId ? "&projectId=" + encodeURIComponent(projectId) : "");
const mediaTypes = {
	".mp4": "video/mp4",
	".m4v": "video/mp4",
	".mov": "video/quicktime",
	".webm": "video/webm",
	".mkv": "video/x-matroska",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
};
const sessionCommands = new Set([
	"getMediaProfile",
	"saveMediaProfile",
	"getAsset",
	"bindAsset",
	"process_footage",
	"setOpeningTags",
	"job_status",
	"job_cancel",
]);

const modelCommands = new Set([
	"getMediaProfile", "saveMediaProfile", "find_clips", "select_shot", "select_semantic_segment", "verifyAuthorizedTrim",
	"bindAsset", "asset_bind", "process_footage", "asset_process", "listAffectedAssets", "refreshAffectedAssets",
]);

async function aiProfileFor(request) {
	const route = mediaRoute(await aiRouteForRequest(request));
	if (route.legacyMedia) return undefined;
	return {
		providerRef: route.provider === "codex" ? "openai" : "deepseek",
		transport: route.provider === "codex" ? "codex" : "api",
		modelId: route.mediaModel,
		reasoningEffort: route.reasoningEffort,
		aiRevision: route.revision,
		credentialRef: route.credentialRef,
		configured: true,
	};
}

function filterCoverage(coverage, visible) {
	return {
		...coverage,
		searchedAssetIds: coverage.searchedAssetIds.filter(visible),
		unprocessedDetails: coverage.unprocessedDetails.filter(asset => visible(asset.assetId)),
		refreshDetails: coverage.refreshDetails.filter(asset => visible(asset.assetId)),
	};
}

function filterSearchResult(result, excluded, allowed) {
	if (!excluded.size && !allowed) return result;
	const visible = assetId => !excluded.has(assetId) && (!allowed || allowed.has(assetId));
	const matches = result.matches.filter(clip => visible(clip.sourceAssetId));
	const unprocessedAssetIds = result.unprocessedAssetIds.filter(visible);
	return {
		...result,
		matches,
		candidates: result.candidates?.filter(candidate => visible(candidate.assetId)),
		outcome: matches.length ? "matched" : unprocessedAssetIds.length ? "incomplete" : "empty",
		unprocessedAssetIds,
		coverage: filterCoverage(result.coverage, visible),
	};
}

function stringList(value, field) {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim()))
		throw error(field + "应为文本列表，每项须有内容。", 422);
	return [...new Set(value.map((item) => item.trim()))];
}

async function openLibrary() {
	process.env.OPENFILM_AD_LUNA_TRANSPORT ||= "codex";
	const [
		{ openCatalog },
		{ createMediaService },
		{ inside, kindOf },
		{ validateSelection, validateContinuousRange },
		{ requestLunaStructured },
	] = await Promise.all([
		import("./engine/catalog.mjs"),
		import("./engine/media.mjs"),
		import("./engine/files.mjs"),
		import("./engine/selection-rules.mjs"),
		import("./engine/media-analysis.mjs"),
	]);
	const { projectId: id } = await initializeHome(
		home,
		fixture,
		Boolean(process.env.OPENCUT_AD_FIXTURE),
	);
	const catalog = openCatalog(home);
	const media = createMediaService(catalog, {
		preprocessingSkill: loadVideoPreprocessingRules, resolveRunProfile, legacySelectionSkill: legacySelectionPrompt, outputKind: "clip_index",
		resolveDeepSeekKey: async (reference) => (await deepseekCredential(reference)).key,
		onModelEvent: ({ assetId, runId }, event) => appendModelLog({
			projectId: assetId, runId, taskId: assetId, node: "N1 素材解析",
		}, event),
	});
	const library = { id, path: join(home, "media") };
	const { db } = catalog;
	media.recover(library);

	db.exec(`
		CREATE TABLE IF NOT EXISTS opencut_project_asset_exclusion (
			projectId TEXT NOT NULL, assetId TEXT NOT NULL REFERENCES ad_asset(assetId),
			PRIMARY KEY (projectId, assetId)
		);
		CREATE TABLE IF NOT EXISTS opencut_asset_cleanup (
			assetId TEXT PRIMARY KEY, paths TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS opencut_semantic_selection (
			projectId TEXT NOT NULL, taskId TEXT NOT NULL, segmentId TEXT NOT NULL, inputHash TEXT NOT NULL,
			receipt TEXT NOT NULL, PRIMARY KEY (projectId, taskId, segmentId, inputHash)
		);
	`);
	const currentSelectionRange = db.prepare(`
		SELECT 1 FROM ad_asset a WHERE a.projectId=? AND a.assetId=? AND a.publishedRunId=?
		AND NOT EXISTS (
			SELECT 1 FROM opencut_project_asset_exclusion e WHERE e.assetId=a.assetId AND e.projectId=?
		)
	`);
	const factsForSku = db.prepare(`
		SELECT p.productId, p.name AS productName, p.basicInfo, p.functions, p.sellingPoints,
			p.revision AS productRevision, s.skuId, s.name AS skuName, s.description AS skuDescription,
			s.revision AS skuRevision
		FROM sku s JOIN product p ON p.productId=s.productId
		WHERE s.skuId=? AND p.status='active'
	`);
	const selectionWrites = shotSelections({
		db,
		validateSelection,
		browse: ({ projectId, targetSkuId, signal }) =>
			command("browseClips", { targetSkuId }, projectId, signal),
		isCurrent: (projectId, range) =>
			!!currentSelectionRange.get(id, range.assetId, range.publishRevision, projectId),
	});
	const authorizedFrameRead = Symbol("本镜已受理的补抽请求");
	async function readSelectionFrames(body, projectId, signal) {
		const result = await command("get_frames", { ...body, [authorizedFrameRead]: true }, projectId, signal);
		if (result.assetId !== body.assetId || result.publishedRunId !== body.publishedRunId)
			throw Object.assign(error("读帧期间素材索引已更新。", 409), { extra: { code: "QUERY_CHANGED" } });
		return Promise.all(result.frames.map(async (frame) => {
			if (!frame.frameRef) return frame;
			const ref = new URL(frame.frameRef, "http://localhost").searchParams.get("ref");
			return { ...frame, bytes: await readFile(inside(library.path, ref), { signal }).catch((failure) => {
				if (body.protocol === "v3.2" && failure.code === "ENOENT") return undefined;
				throw failure;
			}) };
		}));
	}
	const verified = verifiedSelection({
		db, validateContinuousRange, skill: clipSelectionSkill,
		current: (projectId, clip) => !!currentSelectionRange.get(id, clip.assetId, clip.publishRevision, projectId),
		browse: (projectId, targetSkuId, signal) => command("clip_search", { targetSkuId }, projectId, signal),
		model: (args, profile) => requestLunaStructured({ ...args, profile, schemaName: "shot_selection_step",
			resolveDeepSeekKey: async (credentialRef) => (await deepseekCredential(credentialRef)).key }),
		getFrames: ({ asset, times, supplement, window, signal }, projectId, skuId) =>
			readSelectionFrames({ assetId: asset.assetId, publishedRunId: asset.publishedRunId, times, supplement, skuId, window }, projectId, signal),
	});
	const loadSemanticSelection = db.prepare("SELECT receipt FROM opencut_semantic_selection WHERE projectId=? AND taskId=? AND segmentId=? AND inputHash=?");
	const saveSemanticSelection = db.prepare("INSERT INTO opencut_semantic_selection VALUES (?,?,?,?,?) ON CONFLICT(projectId,taskId,segmentId,inputHash) DO UPDATE SET receipt=excluded.receipt");
	const runningSemanticSelections = new Set();
	const inspectSemanticSource = (index, source, projectId) => semanticSource({ index, source, validateContinuousRange,
		current: (clip) => !!currentSelectionRange.get(id, clip.assetId, clip.publishRevision, projectId),
	});
	const sourceForReview = db.prepare(`SELECT 1 FROM ad_asset WHERE projectId=? AND assetId=?
		AND boundSkuId=? AND publishedRunId=?`);
	const frameForReview = db.prepare("SELECT ref FROM ad_frame WHERE runId=? AND atSec=?");
	// Private to the local Pi host. Never pass a model-supplied file path to readFile.
	function rollingMedia(body, projectId) {
		const scope = semanticScope(body, projectId);
		const validateSource = ({ assetId, publishedRunId }) => {
			const task = mediaTask.get(projectId, scope.taskId);
			return task?.status === "resolved" && task.targetSkuId === scope.skuId &&
				(!scope.allowedAssetIds || scope.allowedAssetIds.includes(assetId)) &&
				!scope.excludedAssetIds.includes(assetId) && !excludedAssets(projectId).has(assetId) &&
				!!sourceForReview.get(id, assetId, scope.skuId, publishedRunId);
		};
		const framePath = (frame) => {
			if (!validateSource(frame)) return;
			const stored = frameForReview.get(frame.publishedRunId, frame.frameAtSec);
			if (stored && mediaUrl(stored.ref, projectId) === frame.frameRef) return inside(library.path, stored.ref);
		};
		return {
			validateSource,
			validateFrame: frame => !!framePath(frame),
			async restore(frame, signal) {
				const path = framePath(frame);
				if (!path) return;
				const bytes = await readFile(path, { signal }).catch(failure => {
					if (failure.code !== "ENOENT") throw failure;
				});
				if (framePath(frame) === path) return bytes;
			},
			index: signal => command("browseClips", scope, projectId, signal),
			search: (terms, tags, signal) => command("clip_search", { ...scope, terms, tags, rankedOnly: true }, projectId, signal),
			inspect: (index, source) => inspectSemanticSource(index, source, projectId),
			read: ({ assetId, publishedRunId, durationSec }, times, signal) => readSelectionFrames({
				...scope, assetId, publishedRunId, times, supplement: true, recoverFrames: true,
				window: { fromSec: 0, toSec: durationSec },
			}, projectId, signal),
		};
	}
	async function purgeCopies(assetIds) {
		const pending = db.prepare("SELECT paths FROM opencut_asset_cleanup WHERE assetId=?");
		const forget = db.prepare("DELETE FROM opencut_asset_cleanup WHERE assetId=?");
		for (const assetId of assetIds) {
			const item = pending.get(assetId);
			if (!item) continue;
			for (const path of JSON.parse(item.paths)) {
				await rm(inside(library.path, path), { force: true, recursive: true });
			}
			forget.run(assetId);
		}
	}
	await purgeCopies(db.prepare("SELECT assetId FROM opencut_asset_cleanup").all().map((row) => row.assetId))
		.catch((cause) => console.error("素材副本清理待重试", cause.message));

	async function deleteLibraryAssets(editorProject, body) {
		if (!editorProject.trim() || body.confirmed !== true ||
			!Array.isArray(body.assetIds) || !body.assetIds.length ||
			body.assetIds.some((id) => typeof id !== "string" || !/^[\w-]+$/.test(id)))
			throw error("请确认要永久删除的素材。", 422);
		const assetIds = [...new Set(body.assetIds)];
		const runs = db.prepare("SELECT runId, status FROM ad_run WHERE assetId=?");
		const assets = db.prepare("SELECT mediaRef FROM ad_asset WHERE projectId=? AND assetId=?");
		db.exec("BEGIN IMMEDIATE");
		try {
			for (const assetId of assetIds) {
				const asset = assets.get(id, assetId);
				if (!asset) continue;
				const jobs = runs.all(assetId);
				if (jobs.some(({ status }) => ["queued", "running", "cancel_requested"].includes(status)))
					throw error("素材正在解析，请等作业结束后再删除。", 409);
				const originals = "assets/ad-library/originals/" + assetId;
				const paths = [
					...(asset.mediaRef.startsWith(originals + "/") ? [originals] : []),
					"assets/ad-library/frames/" + assetId,
					...jobs.filter(({ runId }) => /^[\w-]+$/.test(runId))
						.map(({ runId }) => "assets/ad-library/segments/" + runId),
				];
				paths.forEach((path) => inside(library.path, path));
				db.prepare("INSERT INTO opencut_asset_cleanup VALUES (?, ?)").run(assetId, JSON.stringify(paths));
				db.prepare("DELETE FROM opencut_project_asset_exclusion WHERE assetId=?").run(assetId);
				db.prepare(`DELETE FROM ad_opening_override WHERE segmentId IN (
					SELECT s.segmentId FROM ad_segment s JOIN ad_run r USING(runId) WHERE r.assetId=?)`).run(assetId);
				for (const table of [
					"ad_segment", "ad_attempt", "ad_frame", "ad_clip_index",
					"ad_asset_opening_override", "ad_asset_index",
				])
					db.prepare(`DELETE FROM ${table} WHERE runId IN (SELECT runId FROM ad_run WHERE assetId=?)`).run(assetId);
				db.prepare("DELETE FROM ad_run WHERE assetId=?").run(assetId);
				db.prepare("DELETE FROM ad_asset WHERE projectId=? AND assetId=?").run(id, assetId);
			}
			db.exec("COMMIT");
		} catch (cause) {
			db.exec("ROLLBACK");
			throw cause;
		}
		await purgeCopies(assetIds);
		return { assetIds };
	}
	const exclusions = db.prepare(
		"SELECT assetId FROM opencut_project_asset_exclusion WHERE projectId=?",
	);
	function excludedAssets(editorProject) {
		return new Set(
			editorProject
				? exclusions.all(editorProject).map((entry) => entry.assetId)
				: [],
		);
	}

	function setProjectAssetsExcluded(editorProject, body) {
		if (!editorProject.trim()) throw error("需要当前 OpenCut 项目编号", 422);
		if (
			typeof body.excluded !== "boolean" ||
			!Array.isArray(body.assetIds) ||
			!body.assetIds.length ||
			body.assetIds.some((assetId) => typeof assetId !== "string" || !assetId)
		)
			throw error("请选择要更新的素材", 422);

		const assetIds = [...new Set(body.assetIds)];
		const exists = db.prepare(
			"SELECT 1 FROM ad_asset WHERE projectId=? AND assetId=?",
		);
		const update = db.prepare(
			body.excluded
				? "INSERT INTO opencut_project_asset_exclusion (projectId, assetId) VALUES (?, ?) ON CONFLICT DO NOTHING"
				: "DELETE FROM opencut_project_asset_exclusion WHERE projectId=? AND assetId=?",
		);
		db.exec("BEGIN IMMEDIATE");
		try {
			for (const assetId of assetIds) {
				if (!exists.get(id, assetId)) throw error("素材不存在", 404);
				update.run(editorProject, assetId);
			}
			db.exec("COMMIT");
		} catch (cause) {
			db.exec("ROLLBACK");
			throw cause;
		}
		return { assetIds, excluded: body.excluded };
	}

	const mediaTask = db.prepare("SELECT status,targetSkuId FROM task WHERE projectId=? AND taskId=?");
	function requireTaskScope(editorProject, taskId, skuId) {
		const task = mediaTask.get(editorProject, taskId);
		if (task?.status !== "resolved" || task.targetSkuId !== skuId)
			throw Object.assign(error("制作任务和素材查询的规格不一致", 409), {
				extra: { code: "SCOPE_MISMATCH" },
			});
	}

	const scopedFiles = db.prepare("SELECT assetId, filename FROM ad_asset WHERE projectId=? AND boundSkuId=? AND publishedRunId IS NOT NULL");
	function semanticScope(body, projectId) {
		const { taskId, skuId } = body;
		if (![projectId, taskId, skuId].every((value) => typeof value === "string" && value.trim() && value.length <= 256))
			throw error("语义查片需要当前项目、制作任务和商品规格。", 422);
		requireTaskScope(projectId, taskId, skuId);
		const excludedAssetIds = stringList(body.excludedAssetIds, "排除素材");
		const allowedAssetIds = stringList(body.allowedAssetIds, "指定原片");
		return { protocol: "v3.2", taskId, skuId, excludedAssetIds, ...(allowedAssetIds.length && {allowedAssetIds}) };
	}
	async function selectSegment(body, projectId, signal, aiProfile, orchestration) {
		const scope = semanticScope(body, projectId);
		const { segment, manuscript, copyRevision, contextSegments, window, replaceSource, usedSources = [], repair } = body;
		const visualMemory = orchestration ? body.visualMemory : undefined;
		const sourceHints = stringList(body.sourceHints, "素材名检索词");
		if (sourceHints.length > 12 || sourceHints.some(hint => hint.length > 256))
			throw error("素材名检索词长度或数量超出范围。", 422);
		const sourceTerms = [...sourceHints];
		if (scope.allowedAssetIds) {
			const hidden = excludedAssets(projectId);
			const visible = new Map(scopedFiles.all(id, scope.skuId).filter(a => !hidden.has(a.assetId)).map(a => [a.assetId, a.filename]));
			for (const assetId of scope.allowedAssetIds) {
				if (!visible.has(assetId) || scope.excludedAssetIds.includes(assetId)) throw error("指定原片已不在该项目及规格的已发布范围内。", 409);
				sourceTerms.push(visible.get(assetId));
			}
		}
		const taskId = body.productionTaskId ?? scope.taskId;
		const mode = body.selectionMode ?? (window?.basis === "estimated" ? "generate" : "adjust");
		if (!["generate", "adjust"].includes(mode)) throw error("查片用途无效。", 422);
		if (typeof taskId !== "string" || !taskId.trim() || taskId.length > 256 ||
			!Number.isSafeInteger(copyRevision) || copyRevision < 0 ||
			typeof manuscript !== "string" || manuscript.length > 20000 ||
			!segment || typeof segment.id !== "string" || !segment.id.trim() || segment.id.length > 256 ||
			!Number.isSafeInteger(segment.criteriaRevision) || segment.criteriaRevision < 0 ||
			typeof segment.text !== "string" || !segment.text.trim() || typeof segment.meaning !== "string" || !segment.meaning.trim() ||
			!Number.isSafeInteger(segment.range?.start) || !Number.isSafeInteger(segment.range?.end) ||
			segment.range.start < 0 || segment.range.end <= segment.range.start || segment.range.end > manuscript.length ||
			manuscript.slice(segment.range.start, segment.range.end) !== segment.text ||
			!Array.isArray(segment.targets) || !segment.targets.length || segment.targets.length > 100 ||
			segment.targets.some((target) => !target || typeof target.id !== "string" || !target.id.trim() || target.id.length > 256 ||
				typeof target.description !== "string" || !target.description.trim() || target.description.length > 2000 ||
				!["must", "support", "flexible"].includes(target.level) || !Array.isArray(target.tags) || target.tags.length > 4 ||
				target.tags.some((tag) => typeof tag !== "string" || !tag.trim()) ||
				(target.searchTerms !== undefined && (!Array.isArray(target.searchTerms) || target.searchTerms.length > 8 ||
					target.searchTerms.some((term) => typeof term !== "string" || !term.trim() || term.length > 100)))) ||
			new Set(segment.targets.map(({ id }) => id)).size !== segment.targets.length ||
			(contextSegments != null && (!Array.isArray(contextSegments) || contextSegments.length > 150)) ||
			(!Array.isArray(usedSources) || usedSources.length > 1200 ||
				usedSources.some((source) => !source ||
					typeof source.assetId !== "string" || !source.assetId.trim() ||
					typeof source.segmentId !== "string" || !source.segmentId.trim() || source.segmentId === segment.id ||
					typeof source.sourceFingerprint !== "string" ||
					!Number.isFinite(source.sourceIn) || source.sourceIn < 0 ||
					!Number.isFinite(source.sourceOut) || source.sourceOut <= source.sourceIn)) ||
			(repair != null && (typeof repair.reason !== "string" || repair.reason.length > 1000 ||
				!Array.isArray(repair.cues) || repair.cues.length > 100 ||
				repair.cues.some((cue) => !cue || !segment.targets.some(({ id }) => id === cue.targetId) ||
					!Number.isFinite(cue.startSec) || cue.startSec < 0 ||
					!Number.isFinite(cue.endSec) || cue.endSec <= cue.startSec))) ||
			(window != null && (!Number.isFinite(window.startSec) || !Number.isFinite(window.endSec) || window.startSec < 0 || window.endSec <= window.startSec ||
				(window.requireFullCoverage !== undefined && (window.requireFullCoverage !== true || (mode !== "adjust" && !(mode === "generate" && window.basis)))) || (window.basis != null && !["estimated", "audio-aligned"].includes(window.basis)))) ||
			(replaceSource != null && (typeof replaceSource.assetId !== "string" || !replaceSource.assetId.trim() ||
				!Number.isFinite(replaceSource.sourceIn) || !Number.isFinite(replaceSource.sourceOut) ||
				replaceSource.sourceIn < 0 || replaceSource.sourceOut <= replaceSource.sourceIn)))
			throw error("采用稿范围、段修订或画面目标不完整。", 422);
		if (segment.searchClues !== undefined && (!Array.isArray(segment.searchClues) || segment.searchClues.some(clue =>
			!clue || !segment.targets.some(t => t.id === clue.targetId) || !Number.isSafeInteger(clue.previousRevision) ||
			!Array.isArray(clue.terms) || !clue.terms.length || clue.terms.length > 8 ||
			clue.terms.some(term => typeof term !== "string" || !term.trim() || term.length > 100))))
			throw error("待办的查片线索与段目标不匹配。", 422);
		const key = [projectId, taskId, segment.id];
		const activeKey = JSON.stringify(key);
		if (runningSemanticSelections.has(activeKey)) throw error("本段查片仍在执行中。", 409);
		runningSemanticSelections.add(activeKey);
		try {
			const skill = orchestration?.skill ?? activateDialogueSkill("clip-selection", "v3.2");
			const profile = await media.execute(library, "getMediaProfile", {}, { aiProfile });
			const hashFor = subject => createHash("sha256").update(JSON.stringify([scope, copyRevision, manuscript, subject, contextSegments, window, replaceSource, usedSources, repair,
				skill.version, skill.body, profile.modelId, profile.aiRevision,
				...(visualMemory ? [visualMemory] : []),
				...(sourceHints.length ? [sourceHints] : []),
				...(window?.requireFullCoverage ? ["native-playback-window-v1"] : []),
				...(orchestration ? [orchestration.decisionIdentity, "v3.3", mode] : [])])).digest("hex");
			const inputHash = hashFor(segment);
			const past = loadSemanticSelection.get(...key, inputHash);
			let prior = past && JSON.parse(past.receipt);
			const clue = segment.searchClues?.at(-1);
			if (!prior && orchestration && clue && clue.previousRevision + 1 === segment.criteriaRevision) {
				const previous = { ...segment, criteriaRevision: clue.previousRevision, searchClues: segment.searchClues.slice(0,-1) };
				if (!previous.searchClues.length) delete previous.searchClues;
				const stored = loadSemanticSelection.get(...key, hashFor(previous));
				if (stored) {
					const receipt = JSON.parse(stored.receipt);
					// Only unaffected targets may keep prior search eligibility. Frames still pass the normal publication checks.
					prior = { ...receipt, criteriaRevision: segment.criteriaRevision, placementBaseline: undefined,
						searches: receipt.searches?.filter(q => q.targetId !== clue.targetId),
						frameReads: receipt.frameReads?.filter(r => r.targetId !== clue.targetId),
						resume: receipt.resume?.filter(r => r.targetId !== clue.targetId),
						coverage: receipt.coverage.filter(c => c.targetId !== clue.targetId),
						pictures: receipt.pictures.map(p => ({...p, targetIds: p.targetIds.filter(id => id !== clue.targetId),
							targetEvidence:p.targetEvidence?.filter(e => e.targetId !== clue.targetId)})).filter(p => p.targetIds.length) };
				}
			}
			const run = (decide, activeSignal = signal) => selectSemanticSegment({
				scope: { projectId, taskId, copyRevision, ...(orchestration && { protocol: "v3.3", directClip: true, skuId: scope.skuId, mode, storyboardVersion: orchestration.storyboardVersion }) }, segment, manuscript, contextSegments, window, replaceSource, usedSources, repair, sourceTerms, signal: activeSignal, skill,
				prior, visualMemory,
				checkpoint: (receipt) => saveSemanticSelection.run(...key, inputHash, JSON.stringify(receipt)),
				search: ({ terms, tags, signal }) => command("clip_search", { ...scope, terms, tags, rankedOnly: Boolean(orchestration) }, projectId, signal),
				readIndex: ({ signal }) => command("browseClips", scope, projectId, signal),
				readFrames: ({ asset, times, supplement, window, signal }) => readSelectionFrames({ ...scope,
					assetId: asset.assetId, publishedRunId: asset.publishedRunId, times, supplement, window }, projectId, signal),
				restoreFrame: async (frame, signal) => {
					const ref = new URL(frame.frameRef, "http://localhost").searchParams.get("ref");
					if (!ref) return undefined;
					return readFile(inside(library.path, ref), { signal }).catch((failure) => {
						if (failure.code !== "ENOENT") throw failure;
					});
				},
				inspect: (index, source, { readingFrames } = {}) => {
					if (!readingFrames && replaceSource && source.assetId === replaceSource.assetId &&
						Math.abs(source.sourceIn - replaceSource.sourceIn) < 1e-6 && Math.abs(source.sourceOut - replaceSource.sourceOut) < 1e-6)
						throw Object.assign(error("请采用不同于待替换区间的画面。", 422), { code: "INVALID_SELECTION" });
					return inspectSemanticSource(index, source, projectId);
				},
				decide,
			});
			const result = orchestration
				? await orchestration.drive(run)
				: await run((args) => requestLunaStructured({ ...args, profile, schemaName: "semantic_segment_step",
					resolveDeepSeekKey: async (reference) => (await deepseekCredential(reference)).key }));
			return { ...result, mediaModel: { id: profile.modelId, revision: profile.aiRevision,
				provider: profile.transport === "codex" ? "codex" : profile.providerRef } };
		} finally {
			runningSemanticSelections.delete(activeKey);
		}
	}

	async function command(name, body, editorProject, signal, aiProfile) {
		if (name === "select_semantic_segment") return selectSegment(body, editorProject, signal, aiProfile);
		if (name === "inspect_semantic_picture") {
			const scope = semanticScope(body, editorProject);
			const source = body.source;
			if (!source || source.skuId !== scope.skuId || ![source.clipId, source.assetId, source.sourceFingerprint, source.publishedRunId]
				.every((value) => typeof value === "string" && value.trim())) throw error("采用片段的规格或原片身份不完整。", 422);
			const index = await command("clip_search", scope, editorProject, signal);
			try {
				const { clip, asset, identity } = inspectSemanticSource(index, source, editorProject);
				return { clip: { id: clip.segmentId, skuId: clip.skuId, productId: clip.productId ?? index.productFacts?.productId,
					label: clip.description, sourceName: asset.sourceName, sourceAssetId: asset.assetId, sourceUrl: asset.sourceUrl,
					previewUrl: "", outputKind: "clip_index", sourceIn: identity.sourceIn, sourceOut: identity.sourceOut, tags: clip.tags } };
			} catch (failure) {
				const code = failure.extra?.code ?? failure.code ?? "INVALID_SELECTION";
				throw Object.assign(error(failure.message, code === "QUERY_CHANGED" ? 409 : 422), { extra: { code } });
			}
		}
		if (name === "clip_search" && body.verifyVisual === true) {
			const profile = await media.execute(library, "getMediaProfile", {}, { aiProfile });
			return verified.query(editorProject, body, signal, profile);
		}
		if (name === "select_shot") {
			const profile = await media.execute(library, "getMediaProfile", {}, { aiProfile });
			return verified.select(editorProject, body, signal, profile);
		}
		const segmentRequest = body.protocol === "v3.2" && ["clip_search", "get_frames", "browseClips"].includes(name);
		if (segmentRequest) {
			if (![editorProject, body.taskId, body.skuId].every((value) => typeof value === "string" && value.trim()))
				throw error("查片或取帧需要当前项目、制作任务和商品规格。", 422);
			requireTaskScope(editorProject, body.taskId, body.skuId);
			if (name === "get_frames") {
				if (typeof body.assetId !== "string" || !body.assetId.trim() ||
					typeof body.publishedRunId !== "string" || !body.publishedRunId.trim())
					throw error("取帧需要候选原片和发布索引编号。", 422);
				body = { ...body, assetId: body.assetId.trim(), publishedRunId: body.publishedRunId.trim() };
			}
		}
		if (name === "clip_search" || (name === "browseClips" && segmentRequest))
			body = { ...body, targetSkuId: body.skuId ?? body.targetSkuId };
		if (name === "asset_get") return command("getAsset", body, editorProject);
		if (name === "asset_list")
			return command("listAssets", body, editorProject);
		if (name === "asset_bind" || name === "asset_process")
			return command(
				name === "asset_bind" ? "bindAsset" : "process_footage",
				{
					...body,
					expectedBindingRevision:
						body.expectedBindingRevision ?? body.bindingRevision,
					requestId: body.requestId ?? body.operationId,
				},
				editorProject, signal, aiProfile,
			);
		const projectExclusions = excludedAssets(editorProject);
		const taskExclusions = segmentRequest ? stringList(body.excludedAssetIds, "排除素材") : [];
		const excluded = new Set([...projectExclusions, ...taskExclusions]);
		const allowed = segmentRequest && body.allowedAssetIds?.length ? new Set(stringList(body.allowedAssetIds, "指定原片")) : undefined;
		if (allowed && body.assetId && !allowed.has(body.assetId)) throw error("该原片不在本次指定来源范围内", 404);
		if (body.assetId && excluded.has(body.assetId))
			throw error("原片不在本项目可用范围内", 404);
		if (name === "asset_usage_get") {
			if (!editorProject || typeof body.assetId !== "string" || !body.assetId.trim()) throw error("需要项目和素材身份。", 422);
			const exists = !!db.prepare("SELECT 1 FROM ad_asset WHERE projectId=? AND assetId=?").get(id, body.assetId);
			const cleanupPending = !!db.prepare("SELECT 1 FROM opencut_asset_cleanup WHERE assetId=?").get(body.assetId);
			return { assetId: body.assetId, exists, cleanupPending };
		}
		if (name === "setOpeningTags" && body.assetId == null && typeof body.segmentId === "string") {
			const legacy = db.prepare(`SELECT a.assetId FROM ad_asset a
				JOIN ad_segment s ON s.runId=a.publishedRunId
				WHERE a.projectId=? AND s.segmentId=?`).get(id, body.segmentId);
			if (legacy && excluded.has(legacy.assetId))
				throw error("片段不在本项目可用范围内", 404);
		}
		if (name === "job_status" || name === "job_cancel" || name === "job_get") {
			const job = await media.execute(library, "job_status", body);
			if (excluded.has(job.assetId))
				throw error("原片不在本项目可用范围内", 404);
			return name === "job_cancel" ? media.execute(library, name, body) : job;
		}
		if (name === "verifyAuthorizedTrim") {
			return verified.trim(editorProject, body, signal, aiProfile ?? await media.execute(library, "getMediaProfile", {}));
		}
		if (name === "clip_inspect") {
			const clip = body.protocol === "v3.1" ? await verified.inspect(editorProject, body, signal)
				: await media.execute(library, name, body);
			if (excluded.has(clip.assetId))
				throw error("片段不在本项目可用范围内", 404);
			return clip;
		}
		if (name === "listAffectedAssets") {
			const result = await media.execute(library, name, body, { aiProfile });
			return { assets: result.assets.filter((a) => !excluded.has(a.assetId)) };
		}
		if (name === "refreshAffectedAssets") {
			if (body.assets?.some((a) => excluded.has(a.assetId)))
				throw error("原片不在本项目可用范围内", 404);
			return media.execute(library, name, body, { aiProfile });
		}
		switch (name) {
			case "deleteLibraryAssets":
				return deleteLibraryAssets(editorProject, body);
			case "listProducts":
				return catalog.listProducts(body);
			case "saveProduct":
				return catalog.saveProduct(body);
			case "saveSku":
				return catalog.saveSku(body);
			case "setProductStatus":
				return catalog.setProductStatus(body);
			case "lookup_product":
			case "setDefaultSku": {
				if (!editorProject) throw error("需要当前 OpenCut 项目编号", 422);
				return name === "lookup_product"
					? catalog.lookupProduct(editorProject, body)
					: catalog.setDefaultSku(editorProject, body);
			}
			case "get_frames": {
				if (body.supplement && !body[authorizedFrameRead]) throw error("补抽需由当前镜头的选段或裁剪操作发起。", 422);
				if (!editorProject.trim()) throw error("需要当前 OpenCut 项目编号", 422);
				const response = await media.execute(library, name, body, { signal });
				if (segmentRequest) requireTaskScope(editorProject, body.taskId, body.skuId);
				if (excludedAssets(editorProject).has(response.assetId))
					throw error("原片不在本项目可用范围内", 404);
				return {
					...response,
					frames: response.frames.map((frame) => ({
						...frame,
						frameRef: frame.frameRef ? mediaUrl(frame.frameRef, editorProject) : null,
					})),
				};
			}
			case "setProjectAssetsExcluded":
				return setProjectAssetsExcluded(editorProject, body);
			case "listAssets": {
				const { assets } = await media.execute(library, name, body);
				const excluded = excludedAssets(editorProject);
				return {
					assets: assets.filter((asset) => !excluded.has(asset.assetId)),
				};
			}
			case "find_clips":
			case "browseClips":
			case "clip_search": {
				if (!segmentRequest && body.taskId) requireTaskScope(editorProject || "", body.taskId, body.targetSkuId);
				const terms = segmentRequest ? stringList(body.terms, "画面词项") : [];
				const tags = segmentRequest ? stringList(body.tags, "画面标签") : [];
				const input = segmentRequest ? { targetSkuId: body.targetSkuId } : {
					...body, taskId: undefined,
					...(name === "find_clips" && body.shotId && body.selection && !body.queryId
						? { queryId: randomUUID() } : {}),
				};
				const query = name === "find_clips" ? selectionWrites.begin(editorProject, input) : null;
				const result = await media.execute(library, name === "clip_search" ? "browseClips" : name, input, {
				excludedAssetIds: [...excluded], signal, aiProfile,
				});
				if (segmentRequest) requireTaskScope(editorProject, body.taskId, body.skuId);
				const after = excludedAssets(editorProject);
				if (after.size !== projectExclusions.size || [...after].some((id) => !projectExclusions.has(id)))
					throw Object.assign(error("查找期间项目可见范围已更新，请重新查片。", 409), {
						extra: { code: "QUERY_CHANGED" },
					});
				const response = filterSearchResult(
					{
						...result,
						projectId: editorProject,
						taskId: body.taskId,
						candidates: result.candidates?.map((candidate) => ({
							...candidate,
							sourceUrl: mediaUrl(candidate.sourceRef, editorProject),
						})),
					},
					excluded,
					allowed,
				);
				selectionWrites.complete(query, response);
				if (name === "clip_search" || segmentRequest)
					return {
						...response,
						...(segmentRequest && { queryId: response.queryId || randomUUID(),
							candidates: rankSegmentCandidates(response.candidates ?? [], terms, tags)
								.filter((item) => !body.rankedOnly || !terms.length && !tags.length || item.ranking.score > 0) }),
						productFacts: factsForSku.get(body.targetSkuId) ?? null,
					};
				return response;
			}
			case "applyShotSelection":
				return selectionWrites.apply(editorProject, body, signal);
			default:
				if (!sessionCommands.has(name)) throw error("未知素材操作", 404);
			return media.execute(library, name, aiProfile && name === "saveMediaProfile" ? { ...body, ...aiProfile } : body, { aiProfile });
		}
	}
	async function snapshot(editorProject, legacyIds = []) {
		const all = catalog.listProducts();
		const { assets } = await media.execute(library, "listAssets");
		const byId = new Map(assets.map((a) => [a.assetId, a]));
		const products = [],
			clips = [],
			coverage = [];
		function catalogClip(c, a, productId) {
			return {
				id: c.segmentId,
				category: c.category,
				publishRevision: c.publishRevision,
				ruleId: c.ruleId,
				selection: c.selection,
				productId,
				skuId: c.skuId,
				label: c.description,
				tags: c.tags,
				assetTags: c.assetTags,
				sourceName: a.filename,
				sourceAssetId: a.assetId,
				sourceUrl: mediaUrl(c.sourceRef, c.outputKind === "clip_index" ? editorProject : undefined),
				previewUrl: c.previewRef ? mediaUrl(c.previewRef) : "",
				outputKind: c.outputKind,
				sourceFingerprint: c.sourceFingerprint,
				representativeAtSec: c.representativeAtSec,
				...(c.outputKind === "clip_index" && c.category === "操作演示" ? {
					actionIn: c.sourceInSec, actionOut: c.sourceOutSec,
				} : {}),
				sourceIn: c.sourceInSec,
				sourceOut: c.sourceOutSec,
				duration: c.sourceOutSec - c.sourceInSec,
				sourceDuration: a.durationSec,
				width: a.width,
				height: a.height,
				fps: a.fps,
		};
		}
		for (const p of all) {
			const preferred =
				editorProject &&
				db
					.prepare(
						"SELECT selectedSkuId FROM project_product_default WHERE projectId=? AND productId=?",
					)
					.get(editorProject, p.productId);
			products.push({
				...p,
				id: p.productId,
				defaultSkuId: preferred?.selectedSkuId ?? null,
				skus: p.skus.map((s) => ({ ...s, id: s.skuId })),
			});
			for (const sku of p.skus) {
				const result = await media.execute(library, "browseClips", {
					targetSkuId: sku.skuId,
					criteria: {},
				});
				coverage.push({ skuId: sku.skuId, ...result.coverage });
				for (const c of result.matches) {
					const a = byId.get(c.sourceAssetId);
					if (!a || a.boundSkuId !== sku.skuId)
						throw error("查询期间素材归属已变化，请重试", 409);
					clips.push(catalogClip(c, a, p.productId));
				}
			}
		}
		const excluded = excludedAssets(editorProject);
		for (const clipId of new Set(legacyIds)) {
			if (!/^[a-f0-9-]{36}$/.test(clipId)) continue;
			const clip = await media.execute(library, "clip_inspect", { clipId }).catch((cause) => {
				if (cause.status === 404 || cause.extra?.code === "PRODUCT_UNAVAILABLE") return null;
				throw cause;
			});
			if (!clip || excluded.has(clip.assetId)) continue;
			const asset = byId.get(clip.sourceAssetId);
			const owner = all.find((product) => product.skus.some((sku) => sku.skuId === clip.skuId));
			if (asset && owner) clips.push(catalogClip(clip, asset, owner.productId));
		}
		const searchable = new Set(coverage.flatMap((entry) => entry.searchedAssetIds));
		return {
			products,
			...(process.env.OPENCUT_AD_LEGACY_INDEX_MATCHING === "1" ? { legacyIndexMatching: true } : {}),
			clips: clips.filter((clip) => !excluded.has(clip.sourceAssetId)),
			sources: db.prepare(`SELECT assetId, boundSkuId, mediaRef, filename, contentHash,
        json_extract(metadata, '$.durationSec') AS durationSec FROM ad_asset WHERE projectId=? AND mediaKind='video'`)
				.all(id)
				.filter((row) => row.boundSkuId && searchable.has(row.assetId) && !excluded.has(row.assetId))
				.map((row) => ({
					assetId: row.assetId, skuId: row.boundSkuId, sourceName: row.filename,
					sourceUrl: mediaUrl(row.mediaRef, editorProject), durationSec: row.durationSec, fingerprint: row.contentHash,
				})),
			coverage: excluded.size ? coverage.map(item => filterCoverage(item, assetId => !excluded.has(assetId))) : coverage,
		};
	}

	// A relative reference must identify a registered file, including historical
	// selections saved into an existing edit. A caller cannot pass a filesystem path.
	async function mediaFile(request, ref, editorProject) {
		const row = db
			.prepare(
				`SELECT assetId, 0 AS frame FROM ad_asset WHERE projectId=? AND mediaRef=?
      UNION ALL SELECT a.assetId, 0 FROM ad_segment s JOIN ad_run r ON r.runId=s.runId JOIN ad_asset a ON a.assetId=r.assetId
      WHERE a.projectId=? AND s.previewRef=?
      UNION ALL SELECT a.assetId, 1 FROM ad_frame f JOIN ad_run r ON r.runId=f.runId JOIN ad_asset a ON r.assetId=a.assetId
      WHERE a.projectId=? AND f.ref=? LIMIT 1`,
			)
			.get(id, ref, id, ref, id, ref);
		if (!row || (row.frame && !editorProject) || excludedAssets(editorProject).has(row.assetId))
			throw error("未登记的媒体引用或当前项目不可访问", 404);
		return streamFile(
			request,
			inside(library.path, ref),
			mediaTypes[extname(ref).toLowerCase()] || "application/octet-stream",
		);
	}
	async function thumbnail(request, assetId) {
		const row = db
			.prepare(
				"SELECT assetId, mediaRef FROM ad_asset WHERE projectId=? AND assetId=?",
			)
			.get(id, assetId);
		if (!row) throw error("素材不存在", 404);
		const file = await firstFrame({
			cacheDir: join(home, "thumbnails"),
			assetId: row.assetId,
			source: inside(library.path, row.mediaRef),
		});
		return streamFile(request, file, "image/jpeg", {
			"cache-control": "private, max-age=31536000, immutable",
		});
	}

	async function upload(request, name, attachment, skuId, uploadCategory) {
		if (
			!request.body ||
			!name ||
			name.length > 255 ||
			/[\\/\x00-\x1f\x7f]/.test(name) ||
			[".", ".."].includes(name)
		)
			throw error("请选择文件", 422);
		if (!attachment && !["video", "image"].includes(kindOf(name)))
			throw error("请选择视频或图片", 422);
		if (!attachment) {
			const active = catalog
				.listProducts()
				.filter((product) => product.status === "active");
			const skus = active.flatMap((product) => product.skus);
			if (skuId && !skus.some((sku) => sku.skuId === skuId))
				throw error("所选商品规格已不可用，请重新选择。", 422);
			if (!skuId && !uploadCategory && skus.length === 1) skuId = skus[0].skuId;
		}
		const aiProfile = skuId && !attachment ? await aiProfileFor(request) : undefined;
		const folder = attachment
			? join(home, "ad-attachments")
			: join(library.path, "assets", "uploads", randomUUID());
		await mkdir(folder, { recursive: true });
		const temp = join(folder, ".upload-" + randomUUID());
		const hash = createHash("sha256");
		try {
			await pipeline(
				Readable.fromWeb(request.body),
				new Transform({
					transform(chunk, encoding, done) {
						hash.update(chunk);
						done(null, chunk);
					},
				}),
				createWriteStream(temp, { flags: "wx", mode: 0o600 }),
			);
			if (attachment) {
				const digest = hash.digest("hex");
				await rename(temp, join(folder, digest));
				return { ref: digest + "/" + encodeURIComponent(name), name };
			}
			await rename(temp, join(folder, name));
			const asset = await media.execute(library, "registerAsset", {
				uploadCategory,
				mediaRef: "assets/uploads/" + basename(folder) + "/" + name,
			});
			if (!skuId) return asset;
			await media.execute(library, "bindAsset", {
				assetId: asset.assetId,
				skuId,
				expectedBindingRevision: asset.bindingRevision,
				requestId: randomUUID(),
			}, { aiProfile });
			return media.execute(library, "getAsset", { assetId: asset.assetId });
		} finally {
			// registerAsset has retained a verified managed source before this cleanup.
			if (attachment) await rm(temp, { force: true });
			else await rm(folder, { recursive: true, force: true });
		}
	}
	return { command, snapshot, mediaFile, thumbnail, upload, selectSegment, rollingMedia };
}

async function streamFile(request, file, type, extra = {}) {
	const info = await stat(file).catch(() => null);
	if (!info?.isFile()) throw error("媒体文件已丢失", 404);
	const size = info.size;
	const range = request.headers.get("range");
	let start = 0,
		end = size - 1;
	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(range);
		if (!match || (!match[1] && !match[2]))
			return new Response(null, {
				status: 416,
				headers: { "content-range": "bytes */" + size },
			});
		start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
		end =
			match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
		if (
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(end) ||
			start > end ||
			start >= size
		)
			return new Response(null, {
				status: 416,
				headers: { "content-range": "bytes */" + size },
			});
	}
	const headers = {
		"accept-ranges": "bytes",
		"content-type": type,
		"content-length": String(end - start + 1),
		"x-content-type-options": "nosniff",
		...extra,
	};
	if (range)
		headers["content-range"] = "bytes " + start + "-" + end + "/" + size;
	// Pull from a lazy iterator so a canceled download cannot enqueue late bytes
	// or open the file before the client reads it.
	async function* chunks() {
		yield* createReadStream(file, { start, end });
	}
	const body =
		request.method === "HEAD" || size === 0
			? null
			: ReadableStream.from(chunks());
	return new Response(body, { status: range ? 206 : 200, headers });
}

let opening;
function openedLibrary() {
	opening ??= openLibrary().catch((error) => {
		opening = undefined;
		throw error;
	});
	return opening;
}

// Node workbench adapter. The public material command keeps the existing executor.
export async function selectSegmentWithOrchestration({ request, body, projectId, signal, orchestration }) {
	const lib = await openedLibrary();
	return lib.selectSegment(body, projectId, signal, await aiProfileFor(request), orchestration);
}

export async function openRollingMedia(body, projectId) {
	return (await openedLibrary()).rollingMedia(body, projectId);
}

export async function handle(request, parts) {
	try {
		const host = request.headers.get("host")?.toLowerCase();
		if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host))
			throw error("广告素材库仅供本机工作台使用", 403);
		if (
			request.method === "POST" &&
			request.headers.has("origin") &&
			new URL(request.headers.get("origin")).host.toLowerCase() !== host
		)
			throw error("请在本机工作台完成此操作", 403);
		const lib = await openedLibrary();
		const url = new URL(request.url);
		const param = (key) => url.searchParams.get(key) || "";
		const [action, sub, filename] = parts;
		if (request.method === "POST") {
			if (action === "upload" || action === "attachment")
				return Response.json(
					await lib.upload(
						request,
						param("name"),
						action === "attachment",
						param("skuId"),
						param("uploadCategory"),
					),
				);
			if (
				action === "command" &&
				sub &&
				request.headers.get("content-type")?.includes("application/json")
			) {
				const body = await request.json();
				if (!body || typeof body !== "object" || Array.isArray(body))
					throw error("无效的操作参数", 422);
				const frozenRetry = (sub === "process_footage" || sub === "asset_process") && body.retryOf;
				const readsImages = sub === "clip_search" && body.verifyVisual === true;
				const aiProfile = (modelCommands.has(sub) || readsImages) && !frozenRetry ? await aiProfileFor(request) : undefined;
				return Response.json(await lib.command(sub, body, param("projectId"), request.signal, aiProfile));
			}
		} else if (action === "catalog") {
			return Response.json(await lib.snapshot(param("projectId"), url.searchParams.getAll("legacyId").slice(0, 180)), {
				headers: { "cache-control": "no-store" },
			});
		} else if (action === "thumbnail") {
			return await lib.thumbnail(request, param("assetId"));
		} else if (action === "media") {
			return await lib.mediaFile(request, param("ref"), param("projectId"));
		} else if (
			action === "attachment" &&
			/^[a-f\d]{64}$/.test(sub || "") &&
			filename
		) {
			const type = mediaTypes[extname(filename).toLowerCase()];
			const preview = param("preview") === "1" && type?.startsWith("image/");
			return await streamFile(
				request,
				join(home, "ad-attachments", sub),
				preview ? type : "application/octet-stream",
				{
					"content-disposition":
						(preview ? "inline" : "attachment") +
						"; filename*=UTF-8''" + encodeURIComponent(filename),
				},
			);
		}
		throw error("素材库接口不存在", 404);
	} catch (cause) {
		const status = cause.status || 500;
		return Response.json({ error: cause.message, ...(cause.code?.startsWith("AI_") && { code: cause.code }), ...cause.extra }, { status });
	}
}
