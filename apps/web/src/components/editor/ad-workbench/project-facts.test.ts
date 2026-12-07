import { expect, test } from "bun:test";
import { buildDefaultScene } from "@/timeline/scenes";
import { buildElementFromMedia } from "@/timeline/element-utils";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { mediaTime, TICKS_PER_SECOND } from "@/wasm";
import { readProjectFacts, savedSegmentTime } from "./project-facts";
import type { SegmentSelection } from "../../../../../../rust/ad-script/semantic-cut";
import { compareDeliveredPictures, compareProjectPictures, matchesProjectRef, matchesSegmentClues, projectVersionRef, rebindSegmentCandidates } from "../../../../../../rust/ad-script/project-facts";
import { pictureExecution } from "./project-evidence";
import type { SavedSemanticVersion, SemanticRun } from "./semantic-ledger";

function selection(segmentId: string, term: string, criteriaRevision = 1): SegmentSelection {
	const source = { skuId: "sk", assetId: term, clipId: term, sourceFingerprint: term, publishedRunId: "published", sourceName: term, sourceIn: 2, sourceOut: 3 };
	return { projectId: "p", taskId: "t", criteriaRevision, segmentId, copyRevision: 1,
		pictures: [{ id: segmentId + "-p", source, description: term, reason: "记录理由", targetIds: ["target"], evidence: [] }],
		coverage: [{ status: "covered", targetId: "target", pictureIds: [segmentId + "-p"] }],
		searches: [{ queryId: "query-" + term, targetId: "target", publishRevision: "pub", terms: [term],
			candidates: [{assetId: source.assetId, publishedRunId: source.publishedRunId, ranges: [{ rangeId: source.clipId }] }] }] };
}
function version(number: number, terms = ["红色", "挂回"]): SavedSemanticVersion {
	const scene = buildDefaultScene({name: "V" + number, isMain: false});
	const segments = terms.map((term, i) => {
		const id = "seg-" + i, text = i ? "收起来" : "抬一下", timeline = { startSec: i, endSec: i + 1, basis: "estimated" as const };
		const chosen = selection(id, term);
		return { id, text, range: { start: 3 * i, end: 3 * i + 3 }, meaning: i ? "方便收纳" : "省力地抬起", criteriaRevision: 1,
			targets: [{ id: "target", level: "must" as const, description: term, tags: [] }], subtitles: [], timeline,
			selection: chosen, pictures: [{ pictureId: chosen.pictures[0].id, timeline }] };
	});
	return { format: "semantic-cut-v1", number, operationId: "op-" + number, sceneId: scene.id, revision: "r" + number, createdAt: 1,
		snapshot: { scene, settings: {} as SavedSemanticVersion["snapshot"]["settings"] },
		arrangement: { format: "semantic-cut-v1", projectId: "p", taskId: "t", revision: number,
			copy: { text: "抬一下收起来", skuId: "sk", revision: 1, source: "user", retain: [] }, segments },
		segmentElements: segments.map(s => ({ segmentId: s.id, subtitles: [], pictures: s.pictures.map(p => ({
			...p, elementId: "el-" + s.id, source: s.selection.pictures[0].source })) })) };
}

test("项目引用绑定归属、版号、时码修订和段，不受自然语言写法限制", () => {
	const v = version(1), ref = projectVersionRef(v, "seg-0"), segment = v.arrangement.segments[0];
	expect(matchesProjectRef(v, ref)).toBe(true);
	for (const patch of [{ projectId: "other" }, { taskId: "other" }, { revision: "changed" }, { version: 9 }, { segmentId: "missing" }])
		expect(matchesProjectRef(v, { ...ref, ...patch })).toBe(false);
	expect(matchesSegmentClues(segment, 1, { query: "省力" })).toBe(true);
	expect(matchesSegmentClues(segment, 1, { atSec: 1 })).toBe(false);
	expect(matchesSegmentClues(segment, 1, { ordinal: 2 })).toBe(false);
});

test("查询工作轨时拒绝错传的工程号", async () => {
	const reply = await readProjectFacts({ name:"project_locate", projectId:"p", args:{kind:"working_track",projectId:"elsewhere"} });
	expect(reply).toMatchObject({status:"no-match",value:{detail:expect.stringContaining("指定工程")}});
});

test("带修饰语的线索保留所有共有主题的候选，由 Agent 比较原句并确定范围", () => {
	const make = (text: string, meaning: string) => ({ text, meaning, targets: [] });
	const candidates = [
		make("升高桌板可以站着工作", "调节书桌高度"),
		make("小朋友也可以调整高度", "书桌使用体验"),
		make("桌脚贴了毛毡", "移动时防刮地面"),
	];
	expect(candidates.map((s,i) => matchesSegmentClues(s,i + 1, { query: "看看讲调整高度的地方" }))).toEqual([true,true,false]);
});

test("保存版时码来自实际轨道；只有估算记录时保留该口径", () => {
	const v = version(1);
	const row = v.segmentElements[0].pictures[0];
	v.arrangement.segments[1].timeline.basis = "audio-aligned";
	const el = buildElementFromMedia({ mediaType:"video", mediaId:"test", name:"镜头",
		startTime:mediaTime({ticks:0}), duration:mediaTime({ticks:TICKS_PER_SECOND}) });
	if (el.type !== "video") throw Error("视频元素未建立");
	v.snapshot.scene.tracks.main.elements.push({ ...el, id:row.elementId, ad:{ role:"picture", rowId:"seg-0" } });
	v.revision = timelineRevision(v.snapshot.scene.tracks);
	expect(savedSegmentTime(v, "seg-0")).toEqual({ startSec:0, endSec:1, basis:"saved-timeline" });
	expect(savedSegmentTime(v, "seg-1")).toMatchObject({ basis:"estimated", planningBasis:"audio-aligned" });
});

test("比较实际入轨源区间和位置，已换元素名称不影响画面，对齐缺失的段不能触发条件写入", () => {
	const a = version(1), b = version(2, ["蓝色", "挂回"]);
	b.segmentElements[1].pictures[0].elementId = "reallocated";
	expect(compareProjectPictures(a,b)).toMatchObject({ complete: true, changedSegmentIds: ["seg-0"], unknownSegmentIds: [],
		changes: [{ leftRef: projectVersionRef(a, "seg-0"), rightRef: projectVersionRef(b, "seg-0") }] });
	b.segmentElements[1].pictures[0].timeline.startSec += 0.2;
	expect(compareProjectPictures(a,b).changedSegmentIds).toEqual(["seg-0","seg-1"]);
	b.segmentElements.pop();
	expect(compareProjectPictures(a,b)).toMatchObject({ complete: false, unknownSegmentIds: ["seg-1"] });
	b.arrangement.copy.revision++;
	expect(compareProjectPictures(a,b).unknownSegmentIds).toEqual(["seg-0","seg-1"]);
});

test("授权交付跨任务按同稿范围比较各自真实的段 ID，其他稿件标注未对齐", () => {
	const a=version(1), b=version(1, ["蓝色","挂回"]);
	b.arrangement.taskId="other";
	b.arrangement.segments[0].id=b.segmentElements[0].segmentId="different-id";
	expect(compareDeliveredPictures(a,b)).toMatchObject({ readOnly:true, complete:true, changes:[{
		leftRef:projectVersionRef(a,"seg-0"), rightRef:projectVersionRef(b,"different-id"),
	}] });
	b.arrangement.copy.text="其他稿";
	expect(compareDeliveredPictures(a,b)).toMatchObject({ complete:false, aligned:[], changes:[] });
});

test("调整合并保留旧搜索时从本次运行取新画面的查询，继承画面沿原始发布查证", async () => {
	const a = version(1), b = version(2, ["蓝色", "挂回"]);
	const selection = b.arrangement.segments[0].selection;
	b.edit = { baselineVersion: 1, baselineSceneId: a.sceneId, baselineRevision: a.revision, instruction: "调整",
		target: { segmentId: "seg-0", elementId: "el-seg-0" }, request: { kind: "replace", target: {}, preview: false } };
	b.arrangement.segments[0].selection = { ...selection, searches: a.arrangement.segments[0].selection.searches };
	const run = { operationId: "op-2", selectionTraces: { "seg-0": {selection} } } as unknown as SemanticRun;
	const sources = { run: async (v: SavedSemanticVersion) => v === b ? run : undefined,
		version: async () => a, edits: async () => [] };
	const read = (index: number) => pictureExecution(b, "seg-" + index, b.segmentElements[index].pictures[0], "searches", undefined, sources);
	expect(await read(0)).toContainEqual(expect.objectContaining({ origin: expect.objectContaining({ operationId: "op-2" }),
		record: expect.objectContaining({ terms: ["蓝色"] }) }));
	expect(await read(1)).toContainEqual(expect.objectContaining({ origin: expect.objectContaining({ operationId: "op-1" }),
		record: expect.objectContaining({ terms: ["挂回"] }) }));
	delete run.selectionTraces;
	expect(await read(0)).toContainEqual(expect.objectContaining({ missing: "searches" }));
});

test("引用历史画面只归因于原选片，不把历史版的查证当成本次搜索", async () => {
	const a = version(1), b = version(3);
	b.edit = { baselineVersion: 2, baselineSceneId: "other", baselineRevision: "r2", instruction: "用旧版开头",
		target: { segmentId: "seg-0", elementId: "el-seg-0" }, sourceElementId: "el-seg-0",
		request: { kind: "reference", source: {}, target: {}, sourceVersion: 1, preview: false } };
	const rows = await pictureExecution(b, "seg-0", b.segmentElements[0].pictures[0], "searches", undefined,
		{ run: async () => undefined, version: async key => key.number === 1 ? a : undefined, edits: async () => [] });
	expect(rows).toContainEqual(expect.objectContaining({ origin: expect.objectContaining({ ref: projectVersionRef(a, "seg-0") }),
		record: expect.objectContaining({ queryId: "query-红色" }) }));
});

test("整版恢复及其撤销沿实际快照分别返回原选片证据", async () => {
	const a = version(1), b = version(2, ["蓝色", "挂回"]), restored = version(3), undone = version(4, ["蓝色", "挂回"]);
	a.arrangement.segments[0].selection.pictures[0].reason = "原始版采用依据";
	b.arrangement.segments[0].selection.pictures[0].reason = "第二版采用依据";
	const identity = (v: SavedSemanticVersion) => ({ version: v.number, revision: v.revision, sceneId: v.sceneId });
	restored.edit = { baselineVersion: b.number, baselineSceneId: b.sceneId, baselineRevision: b.revision,
		instruction: "恢复到 V1", request: { kind: "restore", sourceVersion: 1, preview: false } };
	undone.edit = { baselineVersion: restored.number, baselineSceneId: restored.sceneId, baselineRevision: restored.revision,
		instruction: "撤销上次操作", request: { kind: "undo", ordinal: 1, operationId: restored.operationId, preview: false } };
	const record = { kind:"restore" as const, ordinal:1, instruction:restored.edit.instruction, before:identity(b),
		after:identity(restored), ...identity(restored), operationId:restored.operationId, baselineVersion:b.number };
	const versions = [a, b, restored, undone];
	const sources = { run: async () => undefined, version: async ({number}: {number:number}) => versions[number - 1], edits: async () => [record] };
	for (const [saved, expected] of [[restored, a], [undone, b]]) {
		const rows = await pictureExecution(saved, "seg-0", saved.segmentElements[0].pictures[0], "decisions", undefined, sources);
		expect(rows).toContainEqual(expect.objectContaining({
			origin: expect.objectContaining({ ref: projectVersionRef(expected, "seg-0") }),
			record: expect.objectContaining({ reason: expected.arrangement.segments[0].selection.pictures[0].reason }),
		}));
	}
});

test("旧版延用已采用实帧，只对可回读的取帧字段作答", async () => {
	const v = version(1), row = v.arrangement.segments[0];
	row.selection.pictures[0].evidence.push({ id:3, assetId:"红色", publishedRunId:"published",
		requestedAtSec:2.4, frameAtSec:2.41, frameRef:"frames/3" });
	const records = await pictureExecution(v, row.id, v.segmentElements[0].pictures[0], "frames", undefined,
		{ run: async () => undefined, version: async () => undefined, edits: async () => [] });
	expect(records).toContainEqual(expect.objectContaining({ record: expect.objectContaining({
		basis: "adopted-frame", frameAtSec:2.41, missing:"get_frames request" }) }));
});

test("旧版缺少选片回执时仍保留已入轨画面和明确的依据缺项", async () => {
	const v = version(1);
	const placed = v.segmentElements[0].pictures[0];
	Reflect.deleteProperty(v.arrangement.segments[0].selection, "pictures");
	const rows = await pictureExecution(v, "seg-0", placed, "decisions", undefined,
		{ run: async () => undefined, version: async () => undefined, edits: async () => [] });
	expect(rows).toEqual([expect.objectContaining({ elementId: placed.elementId, missing: "decisions" })]);
	expect(placed.source.assetId).toBe("红色");
});

test("同段重复使用同一原片区间时按入轨画面身份读取理由", async () => {
	const v = version(1);
	const selected = v.arrangement.segments[0].selection.pictures;
	selected.push({ ...selected[0], id:"repeat", reason:"第二次采用记录" });
	const source = { run:async () => undefined, version:async () => undefined, edits:async () => [] };
	const placed = { ...v.segmentElements[0].pictures[0], pictureId:"repeat" };
	expect(await pictureExecution(v,"seg-0",placed,"decisions",undefined,source)).toContainEqual(
		expect.objectContaining({ record:expect.objectContaining({reason:"第二次采用记录"}) }));
	expect(await pictureExecution(v,"seg-0",{...placed,pictureId:"lost"},"decisions",undefined,source)).toContainEqual(
		expect.objectContaining({ missing:"decisions" }));
});

test("切版重新确认只沿已询问候选及同稿范围映射，允许段落 ID 变化", () => {
	const before = version(1), current = version(2);
	const ref = projectVersionRef(before, "seg-0");
	current.arrangement.segments[0].id = "renamed";
	expect(rebindSegmentCandidates(before,current,[ref]).map(row => row.ref)).toEqual([projectVersionRef(current,"renamed")]);
	expect(rebindSegmentCandidates(before,current,[{...ref,revision:"obsolete"}])).toEqual([]);
	current.arrangement.copy.text += "新稿";
	expect(rebindSegmentCandidates(before,current,[ref])).toEqual([]);
});
