import { expect, test } from "bun:test";
import { collectProjectRefs, handoffTask, matchesProjectCandidate, narrowProjectAccess, projectAccess, scopedTaskDetails } from "./project-turn";
import { intentDispatchGate } from "./multi-intent-dispatch";
import type { IntentRelation } from "./intent-recognition";

test("Pi can narrow the host grant based only on a verbatim instruction and cannot widen it", () => {
	const msg = "先把选择列给我，我来决定";
	expect(narrowProjectAccess("apply",{access:"propose",quote:"我来决定"},msg)).toBe("propose");
	expect(narrowProjectAccess("preview",{access:"propose",quote:"我来决定"},msg)).toBe("preview");
	expect(() => narrowProjectAccess("propose",{access:"apply",quote:msg},msg)).toThrow();
	expect(() => narrowProjectAccess("apply",{access:"preview",quote:"已授权"},msg)).toThrow();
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
});
test("a clarification can continue only an offered object at the same revision", () => {
	const ref = { projectId:"p",taskId:"t",version:1,sceneId:"s",revision:"r",segmentId:"second" };
	expect(matchesProjectCandidate({...ref}, [ref])).toBe(true);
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
