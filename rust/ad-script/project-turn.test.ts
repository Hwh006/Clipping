import { expect, test } from "bun:test";
import { canStartManuscriptHandoff, clarifiedProjectStep, handoffInstruction, canVerifyPictureChange, namedChangeCondition, projectStepInstruction, hasProjectCondition, clarificationText, collectProjectRefs, creationApproval, handoffTask, manuscriptNamedProject, matchesProjectCandidate, narrowProjectAccess, projectAccess, persistedProjectFeedback, projectConflictFeedback, scopedTaskDetails } from "./project-turn";
import { intentDispatchGate } from "./multi-intent-dispatch";
import type { IntentRelation } from "./intent-recognition";
import { boundProjectTask, selectHandoffCheckpoint } from "./project-turn";
import { bindTaskContinuation, canRefreshTaskContinuation, supplementTarget } from "./task-continuation";

test("a source hint resumes the selected production even when its task ID was never written back", () => {
	const checkpoint = {projectId:"p",projectName:"A",productionId:"selected-production",taskId:"t",operationId:"op",
		messageId:"pause",stage:"index-or-frames",reason:"画面查证暂停",copyRevision:1,written:3,
		segmentId:"seg-4",targetId:"g4",criteriaRevision:2};
	const unrelated = {...checkpoint,productionId:"other",taskId:"other-task",operationId:"other-op"};
	const records = [unrelated,checkpoint];
	const taskId = boundProjectTask("p", { id:"selected-production" }, records);
	expect(taskId).toBe("t");
	expect(boundProjectTask("other-project", { id:"selected-production" }, records)).toBeUndefined();
	expect(boundProjectTask("p", { id:"selected-production", taskId:"earlier" }, records)).toBe("earlier");
	expect(boundProjectTask("p", { id:"selected-production" }, [...records,{...checkpoint,taskId:"ambiguous"}])).toBeUndefined();
	expect(selectHandoffCheckpoint(records, {})).toBeUndefined();
	const scoped = records.filter(item => item.taskId === taskId);
	expect(selectHandoffCheckpoint(scoped, {taskId:"other-task"})).toBeUndefined();
	expect(selectHandoffCheckpoint(records, {taskId,productionId:"other"})).toBeUndefined();
	expect(selectHandoffCheckpoint(scoped, {checkpointId:"other-op"})).toBeUndefined();
	const bound = selectHandoffCheckpoint(scoped, {});
	expect(bound).toEqual(checkpoint);
	const request = "可以用IMG_5753.MP4的内容";
	const task = handoffTask({action:"update_conditions",stepId:"supplement",request,taskId,checkpointId:bound?.operationId,
		terms:["IMG_5753.MP4"]}, request, records);
	expect(task.continuationCheckpoint).toEqual(checkpoint);
	expect(bindTaskContinuation(task, records, ["p"])).toEqual(checkpoint);
	const segment = {id:"seg-4",text:"自磨刃",range:{start:0,end:3},criteriaRevision:2,
		targets:[{id:"g4",description:"看清刀刃",level:"must" as const,tags:[]}]};
	const revised = supplementTarget(segment, {checkpoint,messageId:"reply",rawText:request,intent:"script_generate",
		action:"add_search_clue",terms:task.continuation?.terms});
	expect(revised).toMatchObject({text:"自磨刃",criteriaRevision:3,searchClues:[{targetId:"g4",terms:["IMG_5753.MP4"]}]});
});

test("a normalized source clue can refresh the same paused visual target", () => {
	const checkpoint = {projectId:"p",projectName:"A",taskId:"t",operationId:"op",messageId:"user",stage:"footage",reason:"wait",
		copyRevision:1,written:2,segmentId:"3",targetId:"visual",criteriaRevision:1};
	const request = "用 IMG5079 再查一次";
	const task = handoffTask({action:"update_conditions",stepId:"search",request,taskId:"t",checkpointId:"op",
		terms:["IMG_5079..MP4"]}, request, [checkpoint]);
	const latest = {...checkpoint, criteriaRevision:2};
	expect(bindTaskContinuation(task, [latest], ["p"])).toEqual(latest);
	expect(canRefreshTaskContinuation(task.continuation?.action, checkpoint, latest)).toBe(true);
	expect(canRefreshTaskContinuation(task.continuation?.action, checkpoint, {...latest, copyRevision:2})).toBe(true);
	expect(canRefreshTaskContinuation(task.continuation?.action, checkpoint, {...latest, segmentId:"4"})).toBe(false);
	expect(canRefreshTaskContinuation("resume", checkpoint, {...latest, segmentId:"4"})).toBe(true);
	expect(canRefreshTaskContinuation("resume", checkpoint, {...latest, operationId:"other"})).toBe(false);
	const segment = { id:"3", text:"开头", range:{start:0,end:2}, criteriaRevision:2,
		targets:[{ id:"visual", description:"实际开合", level:"must" as const, tags:[] }] };
	expect(supplementTarget(segment, { checkpoint, rawText:request, messageId:"m", intent:"script_generate",
		action:"add_search_clue", terms: task.continuation?.terms })).toMatchObject({
		criteriaRevision:3, searchClues:[{ targetId:"visual", previousRevision:2 }],
	});
});

test("production grants follow their project and production when an Agent normalizes the instruction", () => {
	const grant = { chatId:"c",projectId:"new",productionId:"production",parentId:"u",stepId:"create",request:"另做一条" };
	const run = { chatId:"c",projectId:"new",productionId:"production",sceneId:"scene",copyRevision:3,instruction:"另做一条" };
	expect(creationApproval(grant,run)).toEqual({eventId:"u/create/create",sceneId:"scene",copyRevision:3,arrangementRevision:1});
	for (const change of [{chatId:"other-chat"},{projectId:"old"},{productionId:"sibling"}])
		expect(creationApproval(grant,{...run,...change})).toBeUndefined();
	expect(creationApproval(grant,{...run,instruction:"另剪一条视频"})).toMatchObject({sceneId:"scene"});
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

test("a project constraint updates access only when it belongs to the whole turn", () => {
	const msg = "先把选择列给我，我来决定";
	expect(narrowProjectAccess("apply",{access:"propose",quote:"我来决定"},msg)).toBe("propose");
	expect(narrowProjectAccess("preview",{access:"propose",quote:"我来决定"},msg)).toBe("preview");
	expect(narrowProjectAccess("propose",{access:"apply",quote:msg},msg)).toBe("propose");
	expect(narrowProjectAccess("apply",{access:"preview",quote:"已授权"},msg)).toBe("apply");
	const scoped = "只动过开头就把它还原，别改其他地方。";
	expect(projectAccess(scoped)).toBe("apply");
	expect(narrowProjectAccess("apply",{access:"preview",quote:scoped},scoped)).toBe("apply");
	expect(projectAccess("字幕不要动，先让我看看方案")).toBe("preview");
	for (const text of ["请先不要导出。", "暂不上传这条", "先不要删除", "这条先别生成。"])
		expect(projectAccess(text)).toBe("preview");
	expect(projectAccess("先不要导出，换一个开头。")).toBe("apply");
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
	expect(projectAccess("可以开始生成了。", "propose")).toBe("apply");
	expect(projectAccess("现在可以开始生成了吗？", "propose")).toBe("propose");
	expect(projectAccess("等我确认后再执行")).toBe("propose");
});
test("an affirmative new change instruction releases the old preview, quoted text and questions do not", () => {
	expect(projectAccess("好，就照这个方案把第二段换成剪鸡的，保存成新版本。", "preview")).toBe("apply");
	expect(projectAccess("方案看过了。把第二段换成剪鸡的，保存新版本。", "propose")).toBe("apply");
	for (const text of ["那第二段呢？","「把第二段换成剪鸡的，保存成新版本」这句话是什么意思？","请问把第二段换成剪鸡的会怎样？","他在原稿里写了「确认执行」。"])
		expect(projectAccess(text, "preview")).toBe("preview");
	expect(projectAccess("把第二段换成剪鸡的，但不要保存。", "preview")).toBe("preview");
});

test("preserving the manuscript does not turn an authorized production into preview", () => {
	const request = "用当前素材库直接生成一条视频。请不要跳过段落，也不要改文案。";
	expect(projectAccess(request)).toBe("apply");
	expect(narrowProjectAccess("apply", { access: "preview", quote: "不要改文案" }, request)).toBe("apply");
	expect(projectAccess("原稿不要修改，先让我看看方案。")).toBe("preview");
	expect(projectAccess("开始制作。", "preview")).toBe("apply");
	expect(projectAccess("请直接生成一条视频。保留原文。", "preview")).toBe("apply");
	expect(projectAccess("请直接生成一条视频，但暂不保存。", "preview")).toBe("preview");
	expect(projectAccess("文案：请直接生成一条视频。", "preview")).toBe("preview");
});

test("independent operations retain their own complete source sentence and conditions", () => {
	const first = "先把第二段字幕改成「剪食材更省力」。";
	const second = "另比较 V1 和当前版，如果只有开头换过，就恢复开头。";
	const query = first + second;
	expect(hasProjectCondition("请把第一段字幕改成「如果要试试就今天来」。")).toBe(false);
	expect(projectStepInstruction(query, "把第二段字幕改成「剪食材更省力」")).toBe(first);
	expect(hasProjectCondition(projectStepInstruction(query, "恢复开头"))).toBe(true);
	expect(hasProjectCondition(projectStepInstruction(query.replace("另比较","比较"), "把第二段字幕改成「剪食材更省力」"))).toBe(false);
	expect(hasProjectCondition(projectStepInstruction("改第二段字幕。如果仅第一段的画面变化，就不要改字幕。","改第二段字幕"))).toBe(true);
	expect(hasProjectCondition(projectStepInstruction("如果 V2 不同。恢复开头。","恢复开头"))).toBe(true);
	expect(hasProjectCondition(projectStepInstruction("保存。前提是如果只有一处改动。","保存"))).toBe(true);
	expect(projectStepInstruction(query, "未逐字引用的指令")).toBe(query);
	const ordered = "先把第二段字幕改成「开头。不同」；另外检查画面，如果只变更了第2段，再恢复它。";
	expect(hasProjectCondition(projectStepInstruction(ordered,"把第二段字幕改成「开头。不同」"))).toBe(false);
	expect(hasProjectCondition(projectStepInstruction(ordered,"恢复它"))).toBe(true);
	expect(namedChangeCondition(second)?.ordinal).toBe(1);
	expect(namedChangeCondition("如果仅第二段变化才改。")?.ordinal).toBe(2);
});

test("a clarified target keeps both turns' conditions when search and edit quote different messages", () => {
	const original = "把讲剪食材更好用的那段换成产品特写。";
	const answer = "靠近结尾的那段";
	const expected = original + "\n用户补充：" + answer;
	for (const quote of [undefined, answer, original, expected, original + answer, original + "\n" + answer])
		expect(clarifiedProjectStep(original, answer, quote)).toBe(expected);

	const guarded = "如果只改了第一段，才把目标段换回。";
	const conditionalAnswer = "靠近结尾的那段，如果时长不够先别动。";
	for (const quote of [answer, "把目标段换回", guarded + conditionalAnswer])
		expect(clarifiedProjectStep(guarded, conditionalAnswer, quote)).toBe(guarded + "\n用户补充：" + conditionalAnswer);
	const multi = "查询素材来源。另把指定段换成特写。";
	expect(clarifiedProjectStep(multi, answer, "换成特写")).toBe("另把指定段换成特写。\n用户补充：" + answer);
	expect(clarifiedProjectStep(original, answer, "把整版恢复到 V1")).toBe(expected);
});

test("a picture comparison only proves a condition about actual picture changes", () => {
	for (const text of ["比较当前版和 V1。如果只有开头换过画面，就把开头换回 V1。",
		"整条片只动过第一个段落的话，就照老版还原这一段。","如果只有开头换过，就恢复开头。"])
		expect(canVerifyPictureChange(text)).toBe(true);
	for (const text of ["如果有三条实帧证据，就恢复开头。","如果第二段字幕改过，就恢复开头。","如果画面中有三次换刀动作，就恢复开头。",
		"如果开头镜头换过，而且有三条实帧证据，就恢复开头。","如果只有开头换过并且已经审核，就恢复开头。"])
		expect(canVerifyPictureChange(text)).toBe(false);
});

test("stored references retain source scope, revision and segment but omit large projections", () => {
	const ref = { taskId:"a", projectId:"p", version:1, sceneId:"s", revision:"r", segmentId:"x" };
	const run = { taskId:"a",projectId:"p",operationId:"op",copyRevision:1,criteriaRevision:3,segmentId:"x" };
	expect(collectProjectRefs({ rows:[{ ref, text:"copy" }, { ref }, { ref: { ...ref, projectId:"another" } }, { ref:run }] }, "p"))
		.toEqual([ref, run]);
});
test("handoff keeps the original message and accepts an Agent's normalized request", () => {
	const args = { action:"create_video", stepId:"new1", request:"再做一条" };
	expect(handoffTask(args, "看看这些差异，再做一条", []).intent).toBe("script_generate");
	expect(handoffTask(args, "另给我剪一条。", [])).toMatchObject({
		user_request: "另给我剪一条。", rewritten_request: args.request,
	});
	expect(handoffTask({action:"create_video"}, "再做一条", [])).toMatchObject({ query_task_id: expect.any(String) });
	expect(() => handoffTask({ ...args, action:"resume" }, args.request, [])).toThrow();
	for (const capability of ["script_adjust","fallback"])
		expect(() => handoffTask({...args,action:"legacy_operation",capability},args.request,[])).toThrow();
});

test("a follow-up change carries the interpreted target as a new edit and preserves the original request", () => {
	const message = "还是换成IMG5079吧";
	const editHandoff = { instruction:"把第一段的原镜头替换为 IMG_5079..MP4，保留原时长和字幕。", targets:[{
		ref:{projectId:"p",taskId:"t",version:3,sceneId:"scene",revision:"r3",segmentId:"first"}, elementId:"shot",
		sourceQueries:[{query:"IMG5079",role:"include"}],
	}] };
	const task = handoffTask({action:"edit_video",stepId:"swap",editHandoff}, message, []);
	expect(task).toMatchObject({ user_request:message, rewritten_request:message, editHandoff });
	expect(task.continuation).toBeUndefined();
	expect(handoffTask({action:"edit_video",stepId:"legacy",request:editHandoff.instruction}, message, []))
		.toMatchObject({ user_request:message, editHandoff:{instruction:editHandoff.instruction} });
});

test("a two-segment correction keeps both identified targets and the new instructions", () => {
	const message = "不是互换，用原第五段替换自磨刃那段，开合那段另外找操作演示。";
	const version = {projectId:"p",taskId:"t",version:2,sceneId:"scene",revision:"r2"};
	const editHandoff = { instruction:"用 V2 第五段的画面替换第四段，第五段另找连续开合的操作演示。保留两段字幕及时窗。",
		targets:[{ref:{...version,segmentId:"four"}}, {ref:{...version,segmentId:"five"}}] };
	expect(handoffTask({action:"edit_video",stepId:"fix-pair",editHandoff}, message, []).editHandoff).toEqual(editHandoff);
	const withPartialTarget = {...editHandoff, targets:[...editHandoff.targets,{ref:{segmentId:"missing-version"}}]};
	expect(handoffTask({action:"edit_video",editHandoff:withPartialTarget}, message, []).editHandoff).toEqual(editHandoff);
});
test("new production accepts the verbatim inline manuscript separately from the user instruction", () => {
	const text = "镜头在手里打开。\n饭后再把它挂好。";
	const message = "请采用「" + text + "」，用已有实拍剪一条。";
	const handoff = { action:"create_video",stepId:"produce",request:"用已有实拍剪一条。",manuscriptText:text };
	expect(handoffTask(handoff,message,[]).manuscriptText).toBe(text);
	expect(handoffTask({...handoff,manuscriptText:"镜头打开"},message,[]).manuscriptText).toBeUndefined();
	expect(handoffTask({...handoff,sourceDeliveryCallId:"earlier"},message,[]).manuscriptText).toBe(text);
	expect(() => handoffTask({...handoff,action:"resume"},message,[])).toThrow();
});
test("a manuscript revision from an earlier message does not need its body repeated in a handoff", () => {
	const request = "把之前发的那版文案给刚才那条。";
	const args = {action:"set_manuscript",stepId:"replace-copy",request,
		productionId:"old-production",manuscriptRef:{messageId:"earlier-source",revision:2}};
	expect(handoffTask(args,request,[])).toMatchObject({handoffAction:"set_manuscript",intent:"script_generate"});
	expect(handoffInstruction(request,request,args)).toBe(request);
	const grant = {chatId:"chat",projectId:"project",productionId:args.productionId,parentId:"message",
		stepId:args.stepId,request,continuationInstruction:"做一条 15 秒的短片"};
	const run = {...grant,sceneId:"scene",copyRevision:2,instruction:grant.continuationInstruction};
	expect(creationApproval(grant,run)?.copyRevision).toBe(2);
	expect(creationApproval(grant,{...run,productionId:"another-production"})).toBeUndefined();
	expect(creationApproval(grant,{...run,instruction:"剪一支 15 秒短视频"})).toMatchObject({copyRevision:2});
});
test("a transcript-only production handoff reaches generation using its bound user message", () => {
	const text = "如果剪鸡太费力，就换这把剪刀。\n打开给你看看。";
	const message = "文案是：\n" + text;
	const args = { action: "create_video", stepId: "make", request: message, manuscriptText: text };
	const instruction = handoffInstruction(message, args.request, args);
	expect(instruction).toBe("");
	expect(hasProjectCondition(instruction)).toBe(false);
	const task = handoffTask(args, message, []);
	const scope = { chatId: "chat", projectId: "project", productionId: "production" };
	const source = { id: "user-message", text: message };
	const grant = { ...scope, parentId: source.id, request: task.user_request, stepId: task.query_task_id, manuscriptText: task.manuscriptText };
	expect(canStartManuscriptHandoff(grant, scope, source)).toBe(true);
	expect(creationApproval(grant, { ...scope, instruction: task.user_request, sceneId: "scene", copyRevision: 1 }))
		.toMatchObject({ sceneId: "scene", copyRevision: 1 });
	expect(canStartManuscriptHandoff(undefined, scope, source)).toBe(false);
	expect(canStartManuscriptHandoff(grant, scope, { ...source, id: "different-message" })).toBe(false);
	expect(canStartManuscriptHandoff(grant, { ...scope, projectId: "different-project" }, source)).toBe(false);
	expect(handoffInstruction(message, message, { ...args, manuscriptText: "另一份文案" })).toBe("");
	expect(handoffInstruction(message, message, { ...args, action: "create_project" })).toBe("");
	const guarded = "如果确认了再制作。\n" + message;
	expect(hasProjectCondition(handoffInstruction(guarded, guarded, args))).toBe(true);
});

test("a handoff retains the supplied copy when some relationship metadata is incomplete", () => {
	const text = "如果上班太赶，就提前出门。";
	const message = "采用以下原稿剪一条短片。文案：" + text;
	const args = {action:"create_video",stepId:"make",request:message,manuscriptText:text};
	for (const dependency of ["ordered","delivery"])
		expect(handoffTask({...args, dependency},message,[]).manuscriptText).toBe(text);
	expect(handoffTask(args,message,[]).manuscriptText).toBe(text);
	expect(handoffTask({...args, dependency:"ordered", dependsOnStepId:"previous"},message,[]).manuscriptText).toBe(text);
	for (const source of [{dependency:"delivery",dependsOnStepId:"make-copy"},{dependsOnStepId:"make-copy"},{sourceDeliveryCallId:"saved"}])
		expect(handoffTask({...args,...source},message,[]).manuscriptText).toBe(text);
	expect(handoffTask({...args, manuscriptText:"另一份稿子"},message,[]).manuscriptText).toBe(text);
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

test("task prerequisites follow the quoted action, separately from supplied copy and independent requests", () => {
	const make = "请用以下原文制作一条视频。";
	const copy = "如果剪鸡太费力，就换这把剪刀。";
	const message = make + "文案：" + copy;
	const guarded = (text: string, quote: string) => hasProjectCondition(handoffInstruction(text, quote));
	expect(guarded(message, make)).toBe(false);
	expect(guarded(message, message)).toBe(false);
	expect(handoffInstruction(message, "换这把剪刀")).toBe(make);
	expect(handoffInstruction("解释「跳过本段」这一行字幕。", "跳过本段")).toBe("解释「跳过本段」这一行字幕。");
	expect(guarded("先新建春款项目。另外，如果 V1 只有开头不同，就告诉我。", "新建春款项目")).toBe(false);
	expect(guarded("如果没有合适画面。跳过本段继续。", "跳过本段继续")).toBe(true);
	expect(guarded("找不到就跳过本段继续。", "跳过本段继续")).toBe(true);
	expect(guarded("请新建春款项目。前提是如果仅开头不同。", "新建春款项目")).toBe(true);
});

test("a shared production command binds each inline manuscript to the named project's clause", () => {
	const projects = [{ id: "a", name: "验收项目甲" }, { id: "b", name: "验收项目乙" }];
	const text = "分别为验收项目甲和验收项目乙做一条短视频。项目「验收项目甲」采用原稿「剪蟹很顺手」。项目「验收项目乙」采用原稿「放回刀套」。";
	expect(manuscriptNamedProject(text, "剪蟹很顺手", projects)).toBe("a");
	expect(manuscriptNamedProject(text, "放回刀套", projects)).toBe("b");
	expect(manuscriptNamedProject(text, undefined, projects)).toBeUndefined();
});
