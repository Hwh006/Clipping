import { expect, test } from "bun:test";
import { clarificationText, collectProjectRefs, creationApproval, handoffTask, matchesProjectCandidate, narrowProjectAccess, projectAccess, persistedProjectFeedback, projectConflictFeedback, sameProjectCheckpoint, scopedTaskDetails } from "./project-turn";
import { intentDispatchGate } from "./multi-intent-dispatch";
import type { IntentRelation } from "./intent-recognition";

test("a prior resume receipt expires when task progress or target criteria change", () => {
	const checkpoint={projectId:"p",projectName:"A",taskId:"t",operationId:"op",messageId:"user",stage:"footage",reason:"wait",copyRevision:1,written:2,segmentId:"3",targetId:"visual",criteriaRevision:1};
	expect(sameProjectCheckpoint({...checkpoint},checkpoint)).toBe(true);
	for (const change of [{written:3},{segmentId:"4"},{criteriaRevision:2},{taskId:"another"}]) expect(sameProjectCheckpoint(checkpoint,{...checkpoint,...change})).toBe(false);
});

test("production grants bind original user step to the newly allocated project, task scene and revision", () => {
	const grant = { chatId:"c",projectId:"new",productionId:"production",parentId:"u",stepId:"create",request:"另做一条" };
	const run = { chatId:"c",projectId:"new",productionId:"production",sceneId:"scene",copyRevision:3,instruction:"另做一条" };
	expect(creationApproval(grant,run)).toEqual({eventId:"u/create/create",sceneId:"scene",copyRevision:3,arrangementRevision:1});
	for (const change of [{projectId:"old"},{productionId:"sibling"},{instruction:"另一个请求"}]) expect(creationApproval(grant,{...run,...change})).toBeUndefined();
	expect(creationApproval(undefined,run)).toBeUndefined();
});

test("a later answer preserves the actual working revision and independently saved steps", () => {
	const ref = { projectId:"p",taskId:"t",version:1,sceneId:"s",revision:"R1",segmentId:"seg-2" };
	const conflict = {name:"project_edit",status:"expired",value:{code:"working_revision_changed",targetRef:ref,segmentId:"seg-2",expectedRevision:"R1",actualRevision:"R2"}};
	const save = (segmentId:string) => ({name:"project_edit",status:"completed",value:{semanticCard:{taskId:"t"},text:"已保存独立操作",edit:{operationId:"saved",changes:[{after:{segmentId}}]}}});
	const feedback = projectConflictFeedback([conflict,save("seg-3")]);
	for (const part of ["seg-2","R1","R2","已保存独立操作"]) expect(feedback).toContain(part);
	expect(projectConflictFeedback([conflict,save("seg-2")])).toBeUndefined();
	expect(projectConflictFeedback([{name:"project_edit",status:"waiting",args:{targetRef:ref,mode:"apply"},value:{detail:"源素材不再可用"}}])).toContain("源素材不再可用");
});

test("Pi can narrow the host grant based only on a verbatim instruction and cannot widen it", () => {
	const msg = "先把选择列给我，我来决定";
	expect(narrowProjectAccess("apply",{access:"propose",quote:"我来决定"},msg)).toBe("propose");
	expect(narrowProjectAccess("preview",{access:"propose",quote:"我来决定"},msg)).toBe("preview");
	expect(() => narrowProjectAccess("propose",{access:"apply",quote:msg},msg)).toThrow();
	expect(() => narrowProjectAccess("apply",{access:"preview",quote:"已授权"},msg)).toThrow();
	const scoped = "只动过开头就把它还原，别改其他地方。";
	expect(projectAccess(scoped)).toBe("apply");
	expect(() => narrowProjectAccess("apply",{access:"preview",quote:scoped},scoped)).toThrow();
	expect(projectAccess("字幕不要动，先让我看看方案")).toBe("preview");
});

test("context details follow the selected project/task pair and separately verified deliveries", () => {
	const delivery = { projectId:"B", taskId:"t3", number:2, sceneId:"b", operationId:"saved" };
	const allowed = scopedTaskDetails("A", "t1", [delivery]);
	expect([{projectId:"A",taskId:"t1"},delivery].every(allowed)).toBe(true);
	for (const scope of [{projectId:"C",taskId:"t1"}, {projectId:"A",taskId:"t2"}, {projectId:"A"}, {projectId:"B",taskId:"t1"}])
		expect(allowed(scope)).toBe(false);
	expect(scopedTaskDetails("A")({projectId:"A",taskId:"t2"})).toBe(false);
});

test("plan restrictions survive a follow-up and require an explicit grant", () => {
	expect(projectAccess("先让我看看方案")).toBe("preview");
	expect(projectAccess("那第二段呢？", "preview")).toBe("preview");
	expect(projectAccess("确认应用这版修改", "preview")).toBe("apply");
	expect(projectAccess("等我确认后再执行")).toBe("propose");
});
test("stored references retain source scope, revision and segment but omit large projections", () => {
	const ref = { taskId:"a", projectId:"p", version:1, sceneId:"s", revision:"r", segmentId:"x" };
	const run = { taskId:"a",projectId:"p",operationId:"op",copyRevision:1,criteriaRevision:3,segmentId:"x" };
	expect(collectProjectRefs({ rows:[{ ref, text:"copy" }, { ref }, { ref: { ...ref, projectId:"another" } }, { ref:run }] }, "p"))
		.toEqual([ref, run]);
});
test("handoff consumes a source span and a verified checkpoint", () => {
	const args = { action:"create_video", stepId:"new1", request:"再做一条" };
	expect(handoffTask(args, "看看这些差异，再做一条", []).intent).toBe("script_generate");
	expect(() => handoffTask(args, "为什么这样剪？", [])).toThrow();
	expect(() => handoffTask({ ...args, action:"resume" }, args.request, [])).toThrow();
	for (const capability of ["script_adjust","fallback"])
		expect(() => handoffTask({...args,action:"legacy_operation",capability},args.request,[])).toThrow();
});
test("new production accepts the verbatim inline manuscript separately from the user instruction", () => {
	const text = "镜头在手里打开。\n饭后再把它挂好。";
	const message = "请采用「" + text + "」，用已有实拍剪一条。";
	const handoff = { action:"create_video",stepId:"produce",request:"用已有实拍剪一条。",manuscriptText:text };
	expect(handoffTask(handoff,message,[]).manuscriptText).toBe(text);
	for (const args of [{...handoff,manuscriptText:"镜头打开"}, {...handoff,manuscriptText:message},
		{...handoff,sourceDeliveryCallId:"earlier"}, {...handoff,action:"resume"}])
		expect(() => handoffTask(args,message,[])).toThrow();
});
test("a clarification can continue only an offered object at the same revision", () => {
	const ref = { projectId:"p",taskId:"t",version:1,sceneId:"s",revision:"r",segmentId:"second" };
	expect(matchesProjectCandidate({...ref}, [ref])).toBe(true);
	const row = {ref,ordinal:2,text:"这就是原句\n",timeline:{startSec:1.2,endSec:4}};
	const observed = [{rows:[row,{...row,text:"别的版本",ref:{...ref,revision:"stale"}}]}];
	expect(clarificationText(observed,[ref],"它指的是「这，就是原句」")).toBe("它指的是「这就是原句」");
	expect(clarificationText(observed,[ref],"这是哪个？")).toBe("这是哪个？\n本轮核对的候选原文\n第 2 段（1.2–4 秒）「这就是原句」");
	for (const unrelated of [{...ref,projectId:"other"}, {...ref,revision:"new"}, {...ref,segmentId:"first"}, {...ref,segmentId:undefined}])
		expect(matchesProjectCandidate(unrelated, [ref])).toBe(false);
});
test("a delivered film dependency requires a real saved version; ordered may proceed after acceptance", () => {
	const after: IntentRelation[] = [{type:"depends_on", from:"a", to:"b", condition:"完成",use_result:"deliveryRef"}];
	const delivery = {projectId:"p", taskId:"t", number:2, sceneId:"s", operationId:"w"};
	for (const state of ["running","waiting","succeeded"] as const)
		expect(intentDispatchGate({taskId:"b",relations:after,receipts:{a:{state,result:{projectId:"p"}}}}).state).toBe("waiting");
	expect(intentDispatchGate({taskId:"b",relations:after,receipts:{a:{state:"succeeded",result:{delivery}}}})).toEqual({state:"ready",delivery});
	expect(intentDispatchGate({taskId:"b",relations:[{type:"ordered",from:"a",to:"b"}],receipts:{a:{state:"waiting"}}}).state).toBe("ready");
});


test("a reopened or interrupted chat displays confirmed writes and the persisted clarification", () => {
	const clarification = { question: "当前已切换到 V1，确认选择此版第 3 段吗？" };
	const turn = { receipts: [{ status: "waiting" }], clarification };
	expect(persistedProjectFeedback(turn)).toBe(clarification.question);
	expect(persistedProjectFeedback({ ...turn, semanticCard: { number: 3 } })).toBe("已保存视频 V3。\n" + clarification.question);
	expect(persistedProjectFeedback(turn, "连接已中断。")).toBe("连接已中断。\n" + clarification.question);
	expect(persistedProjectFeedback({ receipts: turn.receipts })).toContain("尚未收到最终答复");
	expect(persistedProjectFeedback({ receipts: [] })).toBe("");
});
