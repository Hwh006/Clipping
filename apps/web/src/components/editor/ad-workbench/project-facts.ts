import type { EditorCore } from "@/core";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { readSceneElements, timelineRevision } from "@/lib/ad-timeline/receipt";
import { TICKS_PER_SECOND } from "@/wasm";
import { readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { compareDeliveredPictures, compareProjectPictures, executionRows, isProjectObjectRef, matchesProjectRef, matchingSegmentTerms, matchesSegmentClues, projectVersionRef,
	sameProjectSource, segmentTargetRows, targetExecutionRows, type ProjectObjectRef } from "../../../../../../rust/ad-script/project-facts";
import { semanticSubtitleText, type SemanticSegment, type TimelineWindow } from "../../../../../../rust/ad-script/semantic-cut";
import { canVerifyPictureChange, namedChangeCondition } from "../../../../../../rust/ad-script/project-turn";
import { readSemanticEdits } from "./semantic-edit-history";
import { readLatestSemanticVersion, readSemanticRun, readSemanticVersion, readSemanticVersionRun, type SavedSemanticVersion, type SemanticCard, type SemanticRun } from "./semantic-ledger";
import { storyboardDatabase } from "./task-store";
import { pictureExecution } from "./project-evidence";

type Options = { name: string; args: Record<string, unknown>; projectId: string; taskId?: string;
	cards?: readonly SemanticCard[]; editor?: EditorCore; signal?: AbortSignal; instruction?: string };
type Page = { offset: number; limit: number };
const success = (value: unknown): PiWorkbenchReply => ({ status: "completed", value });
const absent = (detail: string, extra?: object): PiWorkbenchReply => ({ status: "no-match", value: { detail, ...extra } });
const expired = (detail: string): PiWorkbenchReply => ({ status: "expired", value: { detail } });
const invalid = (detail: string): PiWorkbenchReply => ({ status: "retryable", value: { detail } });

function page(rows: unknown[], { offset, limit }: Page, metadata: object) {
	const next = offset + limit;
	return { ...metadata, total: rows.length, rows: rows.slice(offset, next), ...(next < rows.length && { nextOffset: next }) };
}

async function indexKeys(prefix: IDBValidKey[]) {
	const db = await storyboardDatabase();
	return new Promise<IDBValidKey[]>((resolve, reject) => {
		const req = db.transaction("storyboardWrites").objectStore("storyboardWrites")
			.getAllKeys(IDBKeyRange.bound(prefix, [...prefix, []], false, true));
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

async function listTaskIds(projectId: string) {
	const keys = await indexKeys(["semantic-copy-revision", projectId]);
	return keys.flatMap(key => Array.isArray(key) && typeof key[2] === "string" ? [key[2]] : []);
}

/** Work checkpoints have no task index in V3.4.1. Walk this project's records without collecting full runs in memory. */
async function listRuns(projectId: string, taskId: string) {
	const db = await storyboardDatabase();
	type Summary = { ref: RunRef; sceneId: string; status: string; detail?: string };
	return new Promise<Summary[]>((resolve, reject) => {
		const rows: Summary[] = [];
		const key = ["semantic-run", projectId];
		const cursor = db.transaction("storyboardWrites").objectStore("storyboardWrites")
			.openCursor(IDBKeyRange.bound(key, [...key, []], false, true));
		cursor.onerror = () => reject(cursor.error);
		cursor.onsuccess = () => {
			const entry = cursor.result;
			if (!entry) return resolve(rows);
			const run = entry.value as SemanticRun;
			if (run.projectId === projectId && run.taskId === taskId) rows.push({
				ref: runRef(run), sceneId: run.sceneId, status: run.workbenchWait?.reason ?? (run.edit ? "edit-checkpoint" : "production-checkpoint"),
				...(run.workbenchWait && { detail: run.workbenchWait.detail }),
			});
			entry.continue();
		};
	});
}

async function load(scope: { projectId: string; taskId: string }, number: number) {
	const v = await readSemanticVersion({ ...scope, number });
	return v && v.number === number && v.arrangement.projectId === scope.projectId && v.arrangement.taskId === scope.taskId &&
		v.sceneId === v.snapshot.scene.id ? v : undefined;
}

async function getVersion(ref: ProjectObjectRef, opts: Options) {
	if (ref.projectId !== opts.projectId || (opts.taskId && ref.taskId !== opts.taskId)) return;
	const version = await load(ref, ref.version);
	return version && matchesProjectRef(version, ref) ? version : undefined;
}

function verifiedSnapshot(version: SavedSemanticVersion) {
	const receipt = readSemanticTimeline({ scene: version.snapshot.scene, arrangement: version.arrangement, operationId: version.operationId });
	return receipt.revision === version.revision && JSON.stringify(receipt.segmentElements) === JSON.stringify(version.segmentElements);
}

type SegmentTime = TimelineWindow & { basis: "saved-timeline" | "estimated"; planningBasis?: "estimated" | "audio-aligned" };
const savedTimes = new WeakMap<SavedSemanticVersion, Map<string, SegmentTime>>();

/** Report actual saved cut times separately from the timing method N3 used to plan the segment. */
export function savedSegmentTime(version: SavedSemanticVersion, segmentId: string): SegmentTime | undefined {
	const cached = savedTimes.get(version);
	if (cached) return cached.get(segmentId);
	const times = new Map<string, SegmentTime>();
	const { scene } = version.snapshot;
	const verifiedRevision = scene.id === version.sceneId && timelineRevision(scene.tracks) === version.revision;
	const elements = new Map([scene.tracks.main, ...scene.tracks.overlay].flatMap(track => track.elements.map(el => [el.id, el] as const)));
	const placements = new Map(version.segmentElements.map(row => [row.segmentId, row]));
	for (const segment of version.arrangement.segments) {
		const plan = segment.timeline;
		times.set(segment.id, { ...plan, basis: "estimated", planningBasis: plan.basis });
		const placement = placements.get(segment.id);
		if (!placement || !verifiedRevision) continue;
		const rows = [...placement.pictures, ...placement.subtitles];
		if (!rows.length || rows.length !== segment.pictures.length + segment.subtitles.length) continue;
		let startSec = Infinity, endSec = -Infinity;
		for (const row of rows) {
			const el = elements.get(row.elementId);
			if (!el || el.ad?.rowId !== segment.id || el.ad.role !== ("pictureId" in row ? "picture" : "subtitle") ||
				el.startTime !== Math.round(row.timeline.startSec * TICKS_PER_SECOND) || el.duration <= 0 ||
				el.startTime + el.duration !== Math.round(row.timeline.endSec * TICKS_PER_SECOND)) {
				startSec = Infinity;
				break;
			}
			startSec = Math.min(startSec, el.startTime / TICKS_PER_SECOND);
			endSec = Math.max(endSec, (el.startTime + el.duration) / TICKS_PER_SECOND);
		}
		if (Number.isFinite(startSec)) times.set(segment.id, { startSec, endSec, basis: "saved-timeline" });
	}
	savedTimes.set(version, times);
	return times.get(segmentId);
}

export function compareVerifiedDeliveries(left: SavedSemanticVersion, right: SavedSemanticVersion, instruction?: string): PiWorkbenchReply {
	try {
		if (!verifiedSnapshot(left) || !verifiedSnapshot(right)) return expired("保存快照与入轨回执不符，无法核实比较条件。");
	} catch { return expired("保存快照的实际轨道无法核实，无法确认比较条件。"); }
	const sameTask = left.arrangement.projectId === right.arrangement.projectId && left.arrangement.taskId === right.arrangement.taskId;
	if (!sameTask) return success(compareDeliveredPictures(left, right));
	const diff = compareProjectPictures(left, right);
	const condition = instruction && canVerifyPictureChange(instruction) && namedChangeCondition(instruction);
	const segments = right.arrangement.segments;
	if (!condition || !diff.complete || !segments[condition.ordinal - 1]) return success(diff);
	const matched = diff.changedSegmentIds.length === 1 && diff.changedSegmentIds[0] === segments[condition.ordinal - 1].id;
	const changed = segments.flatMap((s, i) => diff.changedSegmentIds.includes(s.id) ? [i + 1] : []);
	return success({ ...diff, changeCondition: { quote: condition.quote, matched, expectedOrdinal: condition.ordinal, changed,
		detail: `比较 V${left.number} 与 V${right.number} 的全部画面，${changed.length ? "第 " + changed.join("、") + " 段发生变化" : "各段画面一致"}。用户限定只变更第 ${condition.ordinal} 段的条件${matched ? "成立" : "未成立，对应调整应跳过"}。` } });
}

interface RunRef { projectId: string; taskId: string; operationId: string; copyRevision: number; segmentId?: string; criteriaRevision?: number }
function runRef(run: SemanticRun, segment?: SemanticSegment): RunRef {
	return { projectId: run.projectId, taskId: run.taskId, operationId: run.operationId,
		copyRevision: run.prepared?.copy.revision ?? run.arrangement?.copy.revision ?? run.manuscript?.copy.revision ?? run.copyRevision,
		...(segment && { segmentId: segment.id, criteriaRevision: segment.criteriaRevision }) };
}

function queryClues(args: Options["args"]) {
	if (args.query !== undefined && (typeof args.query !== "string" || !args.query.trim()) ||
		args.atSec !== undefined && (typeof args.atSec !== "number" || !Number.isFinite(args.atSec) || args.atSec < 0) ||
		args.ordinal !== undefined && (!Number.isSafeInteger(args.ordinal) || Number(args.ordinal) < 1)) return;
	return { query: args.query as string | undefined, ordinal: args.ordinal as number | undefined, atSec: args.atSec as number | undefined };
}

function segmentRows(segments: readonly (SemanticSegment & { timeline?: TimelineWindow })[], args: Options["args"],
	ref: (segment: SemanticSegment) => ProjectObjectRef | RunRef) {
	const clues = queryClues(args);
	if (!clues) throw new Error("查询线索、段落顺序或时码无效。");
	const rows = [...segments].sort((a, b) => (a.timeline?.startSec ?? a.range.start) - (b.timeline?.startSec ?? b.range.start))
		.flatMap((segment, index) => {
			const ordinal = index + 1;
			if (!matchesSegmentClues(segment, ordinal, { ordinal: clues.ordinal, atSec: clues.atSec })) return [];
			const matchedTerms = clues.query ? matchingSegmentTerms(segment, clues.query) : undefined;
			if (matchedTerms && !matchedTerms.length) return [];
			return [{ ref: ref(segment), ordinal, text: segment.text, meaning: segment.meaning, timeline: segment.timeline,
				...(matchedTerms && { matchedTerms }) }];
		});
	// An entire quoted manuscript sentence identifies its actual occurrences even when other segments share words with it.
	const exact = clues.query?.trim() && rows.filter(row => row.text.trim() === clues.query!.trim());
	return exact && exact.length ? exact : rows;
}

async function locate(opts: Options, paging: Page) {
	const { projectId, taskId, args, editor } = opts;
	if (args.projectId !== undefined && args.projectId !== projectId)
		return absent("指定工程与本轮已绑定工程不符。请先核对工程引用。");
	if (args.taskId !== undefined && (typeof args.taskId !== "string" || taskId && taskId !== args.taskId))
		return absent("指定任务超出本轮范围。");
	const requested = taskId ?? (args.taskId as string | undefined);
	const kind = args.kind;
	if (kind === "working_track") {
		const active = editor?.project.getActiveOrNull();
		const scene = active?.metadata.id === projectId && editor ? editor.scenes.getActiveSceneOrNull() : undefined;
		if (!scene || !editor) return absent("请先打开该工程以读取实际工作轨。");
		const owner = scene.tracks.main.adSemanticGeneration?.taskId ?? opts.cards?.find(c => c.sceneId === scene.id)?.taskId;
		if (requested && owner !== requested) return absent("当前工作场景与指定任务无可复核关联。");
		const { shots, subtitles } = readSceneElements(scene, editor.media.getAssets());
		const revision = timelineRevision(scene.tracks);
		const clues = queryClues(args);
		if (!clues) return invalid("工作轨查询时码无效。");
		const { atSec, ordinal } = clues;
		const version = owner ? await readLatestSemanticVersion({ projectId, taskId: owner }) : undefined;
		const baseline = version?.sceneId === scene.id ? version : undefined;
		const segments = new Map(baseline?.arrangement.segments.map(({ id }, index) => [id, index + 1]));
		const rows = [
			...[...shots.values()].flatMap(({ id, segments, gap, gapReason, start, duration }) => [
				...segments.map(({ sourceUrl: _url, ...el }) => ({ type: "picture", segmentId: id, ...el })),
				...(gap ? [{ type: "gap", segmentId: id, start, duration, gapReason }] : []),
			]),
			...subtitles.map(el => ({ type: "subtitle", ...el })),
		].map(row => {
			const ordinal = segments.get(row.segmentId);
			return ordinal && baseline ? { ...row, ordinal, ref: projectVersionRef(baseline, row.segmentId) } : row;
		}).sort((left, right) => left.start - right.start);
		const visible = rows.filter(el => (atSec === undefined || el.start <= atSec && atSec < el.start + el.duration) &&
			(ordinal === undefined || "ordinal" in el && el.ordinal === ordinal));
		return success(page(visible, paging, { kind, basis: "live-editor", projectId, taskId: owner, sceneId: scene.id, revision }));
	}
	const tasks = requested ? [requested] : await listTaskIds(projectId);
	if (kind === "tasks") {
		const ids = requested ? (await listTaskIds(projectId)).filter(id => id === requested) : tasks;
		return success(page(ids.map(taskId => ({ projectId, taskId })), paging, { kind }));
	}
	if (tasks.length !== 1) return absent(tasks.length ? "请从这些制作任务中明确目标。" : "此项目尚无制作记录。", { tasks });
	const scope = { projectId, taskId: tasks[0] };
	if (kind === "runs") return success(page(await listRuns(projectId, scope.taskId), paging, { kind, ...scope }));
	if (kind !== "versions" && kind !== "segments") return invalid("可定位 tasks、runs、versions 或 segments。");
	if (args.operationId !== undefined) {
		if (kind !== "segments" || typeof args.operationId !== "string" || args.selector !== undefined || args.version !== undefined)
			return invalid("运行段落请使用 operationId，保存版请使用 selector。");
		const run = await readSemanticRun({ projectId, operationId: args.operationId });
		if (!run || run.taskId !== scope.taskId || run.projectId !== projectId) return absent("当前任务无此运行。");
		const segments = run.prepared?.segments ?? run.arrangement?.segments ?? [];
		return success(page(segmentRows(segments, args, segment => runRef(run, segment)), paging, { kind, basis: "working-run", ...scope }));
	}
	const keys = await indexKeys(["semantic-version", projectId, scope.taskId]);
	const numbers = keys.flatMap(key => Array.isArray(key) && typeof key[3] === "number" ? [key[3]] : []);
	const selector = args.selector ?? (args.version !== undefined ? "version" : kind === "versions" ? "all" : "current");
	let selected = numbers;
	if (selector === "version") {
		if (!Number.isSafeInteger(args.version) || Number(args.version) < 1) return invalid("请给出正整数版号。");
		selected = numbers.filter(n => n === args.version);
	} else if (args.version !== undefined) return invalid("版号需要与 version 选择器一起使用。");
	else if (selector === "current") {
		const scene = editor?.project.getActiveOrNull()?.metadata.id === projectId ? editor.scenes.getActiveSceneOrNull() : undefined;
		if (!scene) return absent("该工程未打开保存版，可查询 versions 或明确指定 latest。");
		const marker = scene.tracks.main.adSemanticGeneration;
		const candidates = (opts.cards ?? []).filter(c => c.taskId === scope.taskId && c.sceneId === scene.id);
		let version: SavedSemanticVersion | undefined;
		// A chat may lack the publication card after re-opening an existing project.
		for (const number of [...new Set([...candidates.map(c => c.number), ...numbers.toReversed()])]) {
			const v = await load(scope, number);
			if (v?.sceneId === scene.id && (!marker || v.operationId === marker.operationId)) { version = v; break; }
		}
		if (!version) return absent("当前场景未对应此任务的保存版本。可指定历史版或读取工作轨。");
		selected = [version.number];
	} else if (selector === "latest") selected = numbers.slice(-1);
	else if (selector !== "all" || kind !== "versions") return invalid("成片选择器无效。");
	if (kind === "versions") {
		const { rows: range, ...metadata } = page(selected, paging, { kind, selector, ...scope });
		const versions = await Promise.all((range as number[]).map(n => load(scope, n)));
		return success({ ...metadata, rows: versions.flatMap(v => v ? [{ ref: projectVersionRef(v), operationId: v.operationId, createdAt: v.createdAt }] : []) });
	}
	if (!selected.length) return absent("未找到指定的保存版。可查询尚未发布的 runs。", scope);
	const v = await load(scope, selected[0]);
	if (!v) return absent("该版本缺少可核实的工程记录。");
	const rows = segmentRows(v.arrangement.segments.map(s => ({ ...s, timeline: savedSegmentTime(v, s.id) })),
		args, s => projectVersionRef(v, s.id));
	const resolution = typeof args.query === "string" ? {
		query: args.query, status: rows.length > 1 ? "ambiguous" : rows.length ? "unique" : "unresolved",
		basis: "text-meaning-target-words", candidates: rows.map(row => row.ref),
		...(rows.length > 1 && { detail: "候选共享词面线索。可先读取目标或已采用画面的记录，核对哪些符合用户所说的事实。写入前需要确定唯一作用范围。" }),
	} : undefined;
	const value = page(rows, paging, { kind, selector, ref: projectVersionRef(v), ...(resolution && { resolution }) });
	if (!rows.length && args.query) return absent("未匹配此线索，可省略 query 查阅段落原文与段意后判断。", value);
	return success(value);
}

async function readWorking(opts: Options, paging: Page, raw: Record<string, unknown>) {
	if (raw.projectId !== opts.projectId || typeof raw.taskId !== "string" || opts.taskId && raw.taskId !== opts.taskId ||
		typeof raw.operationId !== "string" || !Number.isSafeInteger(raw.copyRevision)) return absent("运行引用不在本轮项目与任务范围。");
	const run = await readSemanticRun({ projectId: opts.projectId, operationId: raw.operationId });
	if (!run || run.taskId !== raw.taskId || run.projectId !== opts.projectId) return absent("此运行无法复核。");
	const segments = run.prepared?.segments ?? run.arrangement?.segments ?? [];
	const segment = segments.find(s => s.id === raw.segmentId);
	const ref = runRef(run, segment);
	if (ref.copyRevision !== raw.copyRevision || ref.segmentId !== raw.segmentId || ref.criteriaRevision !== raw.criteriaRevision)
		return expired("该运行的稿件、段落或条件修订已变化，请重新定位。");
	const copy = run.prepared?.copy ?? run.arrangement?.copy ?? run.manuscript?.copy;
	const { field, targetId } = opts.args;
	const target = typeof targetId === "string" ? targetId : undefined;
	let rows: unknown[] = [];
	if (field === "text") rows = segment ? [{ text: segment.text, range: segment.range }] :
		segments.length ? segments.map(s => ({ ref: runRef(run, s), text: s.text, range: s.range })) : copy ? [{ text: copy.text }] : [];
	else if (field === "rules") rows = ruleRows(run);
	else if (segment && field === "targets") rows = segmentTargetRows(segment, target);
	else if (segment && (field === "searches" || field === "frames" || field === "decisions" || field === "pictures")) {
		const selection = run.selections?.find(s => s.segmentId === segment.id && s.copyRevision === ref.copyRevision && s.criteriaRevision === ref.criteriaRevision);
		if (selection && selection.projectId === ref.projectId && selection.taskId === ref.taskId) {
			if (field === "searches" || field === "frames") rows = targetExecutionRows(field, selection,
				segment.targets.filter(t => !target || t.id === target).map(t => t.id));
			else rows = selection.pictures.filter(p => !target || p.targetIds.includes(target)).flatMap(p => field === "pictures"
				? [{ pictureId: p.id, source: p.source, targetIds: p.targetIds }] : executionRows("decisions", selection, p, target));
		}
	} else return absent("此运行或字段需要指定已准备的段落。");
	return success(page(rows, paging, { ref, field, basis: "working-run", ...(!rows.length && { missing: "此检查点未保存所问字段。" }) }));
}

function ruleRows(run?: SemanticRun) {
	if (!run) return [];
	return [...(run.prepared?.skills ?? run.manuscript?.skills ?? []),
		...(run.n4SkillVersion ? [{ name: "clip-selection", version: run.n4SkillVersion, fingerprint: run.n4SkillFingerprint }] : [])];
}

async function readFacts(opts: Options, paging: Page) {
	const { args } = opts;
	const { ref, field } = args;
	if (!isProjectObjectRef(ref)) return ref && typeof ref === "object" && !Array.isArray(ref) ? readWorking(opts, paging, ref as Record<string, unknown>) : invalid("缺少可复核的工程引用。");
	const version = await getVersion(ref, opts);
	if (!version) return expired("项目、任务、保存版、段落或修订与所给引用不符，请重新定位。");
	if (args.targetId !== undefined && typeof args.targetId !== "string") return invalid("画面目标引用无效。");
	const target = args.targetId as string | undefined;
	const segment = version.arrangement.segments.find(row => row.id === ref.segmentId);
	const actual = version.segmentElements.find(row => row.segmentId === ref.segmentId);
	let rows: unknown[] = [];
	if (field === "history") rows = (await readSemanticEdits(ref)).filter(row => row.version <= ref.version &&
		(!ref.segmentId || row.target?.segmentId === ref.segmentId));
	else if (field === "text") rows = segment ? [{ text: segment.text, range: segment.range, timeline: savedSegmentTime(version, segment.id) }] :
		(version.arrangement.sourceSegments ?? version.arrangement.segments).map(s => ({ segmentId: s.id, text: s.text, range: s.range }));
	else if (field === "rules") {
		const run = await readSemanticVersionRun(version);
		if (run && (!run.prepared || run.prepared.copy.revision === version.arrangement.copy.revision)) rows = ruleRows(run);
	} else if (!segment) return invalid("请先用 project_locate 定位段落，再读取所问字段。");
	else if (field === "targets") {
		rows = segmentTargetRows(segment, target).map(row => ({ ...row,
			...(version.edit?.target?.segmentId === segment.id && version.edit.requestedVisual &&
				{ adjustment: { requestedVisual: version.edit.requestedVisual, elementId: version.edit.target.elementId, operationId: version.operationId } }),
		}));
	}
	else if (!actual) return absent("该保存版缺少此段的入轨映射。");
	else if (field === "subtitles") rows = actual.subtitles.map(s => ({ ...s, text: semanticSubtitleText(version.arrangement.copy, s) }));
	else if (field === "pictures") rows = actual.pictures.flatMap(p => {
		const matched = segment.selection?.pictures?.find(s => s.id === p.pictureId && sameProjectSource(s.source, p.source));
		if (target && !matched?.targetIds.includes(target)) return [];
		const sourceName = matched?.source.sourceName ?? ("sourceName" in p.source ? p.source.sourceName : undefined);
		return [{ ...p, sourceName, targetIds: matched?.targetIds }];
	});
	else if (field === "searches" || field === "frames" || field === "decisions") {
		// A target can have real search attempts without a placed picture. Keep those records attributed to the target.
		if (!version.edit && segment.selection && (field === "searches" || field === "frames")) {
			const uncovered = segment.targets.filter(t => (!target || t.id === target) && !segment.selection.pictures?.some(p => p.targetIds.includes(t.id)));
			for (const t of uncovered) {
				const unplaced = targetExecutionRows(field, segment.selection, [t.id]);
				rows.push(...unplaced.map(record => ({ targetId: t.id, placement: "no-picture", origin: {
					ref, operationId: version.sourceOperationId ?? version.operationId, criteriaRevision: segment.criteriaRevision,
				}, record })));
			}
		}
		for (const p of actual.pictures) {
			const known = segment.selection?.pictures?.find(item => item.id === p.pictureId && sameProjectSource(item.source, p.source));
			if (target && known && !known.targetIds.includes(target)) continue;
			rows.push(...await pictureExecution(version, segment.id, p, field, target));
			opts.signal?.throwIfAborted();
		}
	} else return invalid("未登记的工程字段。");
	return success(page(rows, paging, { ref, field, basis: "saved-version", ...(!rows.length && { missing: "该版本未保存匹配字段或记录。" }) }));
}

export async function readProjectFacts(opts: Options): Promise<PiWorkbenchReply> {
	const { name, args, signal } = opts;
	signal?.throwIfAborted();
	if (!opts.projectId) return absent("请先指定可访问的工程。");
	const offset = args.offset ?? 0, limit = args.limit ?? 12;
	if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
		typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
		return invalid("分页 offset 为非负整数，limit 范围为 1 到 100。");
	const paging = { offset, limit };
	let result: PiWorkbenchReply;
	if (name === "project_locate") result = await locate(opts, paging);
	else if (name === "project_read") result = await readFacts(opts, paging);
	else if (name === "project_compare") {
		const { left, right } = args;
		if (!isProjectObjectRef(left) || !isProjectObjectRef(right) || left.segmentId || right.segmentId || left.taskId !== right.taskId)
			return invalid("需要同一任务的两个保存版引用，比较覆盖全部段落。");
		const [a, b] = await Promise.all([getVersion(left, opts), getVersion(right, opts)]);
		if (!a || !b) return expired("比较所用版本或修订已失效。");
		result = compareVerifiedDeliveries(a, b, opts.instruction);
	} else return invalid("未登记的工程读取工具。");
	signal?.throwIfAborted();
	return result;
}
