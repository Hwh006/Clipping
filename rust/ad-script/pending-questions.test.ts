import { describe, expect, test } from "bun:test";
import { acceptQuestion, bindAgentQuestionAction, captureQuestion, claimQuestionDecision, recordQuestionResult, routeQuestions, syncQuestions,
	type QuestionObservation, type QuestionLedger } from "./pending-questions";
const make = (id: string, segmentNumber: number): QuestionObservation => ({ id, projectId: id, taskId: "task-" + id, sourceId: "source-" + id,
	messageId: "prompt-" + id, segmentNumber, kind: "gap", prompt: `第 ${segmentNumber} 段要跳过还是改稿？`,
	gap: { segmentId: "s-" + segmentNumber, criteriaRevision: 1, reason: "缺少素材", canSkip: true } });
const a = make("A", 8), b = make("B", 3), c = make("C", 5);
const projects = [a,b,c].map(q => ({ id: q.projectId, name: q.projectId }));
const start = () => syncQuestions(undefined, [a,b]);
function send(ledger: QuestionLedger, id: string, text: string, cardQuestionId?: string) {
	const captured = captureQuestion(ledger, {id, text, shownQuestionId: ledger.questions.find(q => q.status === "asked")?.id, cardQuestionId});
	const route = routeQuestions(captured, id, projects);
	let updated = captured;
	const results = route.actions.map(action => {
		const result = acceptQuestion(updated, id, action);
		updated = result.ledger;
		return result;
	});
	return { ledger: updated, results, route };
}
const shown = (ledger: QuestionLedger) => ledger.questions.find(q => q.status === "asked")?.id;

test("an Agent can resume from natural language after reading a refreshed question", () => {
	const input = "刚放进来了几个手柄开合的镜头，应该可以用在最后那段。";
	const captured = captureQuestion(start(), { id:"reply", text:input });
	const updated = { ...a, id:"A-refreshed", gap:{ ...a.gap!, criteriaRevision:2 } };
	const live = syncQuestions(captured, [updated,b]);
	const stale = live.questions.find(q => q.id === a.id)!;
	const current = live.questions.find(q => q.id === updated.id)!;
	expect(bindAgentQuestionAction(stale, {type:"retry"})).toBeUndefined();
	const action = bindAgentQuestionAction(current, {type:"retry"})!;
	expect(() => acceptQuestion(live,"reply",action)).toThrow();
	expect(acceptQuestion(live,"reply",action,true).decision).toMatchObject({ type:"retry", taskId:a.taskId });
	expect(bindAgentQuestionAction(current,{type:"revise",text:"改用手柄开合的镜头"}))
		.toMatchObject({type:"revise",text:"改用手柄开合的镜头"});
});

describe("persisted workbench question ownership", () => {
	test("a replay after refresh keeps its sent question while an identical fresh message answers B", () => {
		const first = send(start(), "u1", "跳过");
		expect(first.results[0].decision.taskId).toBe("task-A");
		expect(shown(first.ledger)).toBe("B");
		const again = send(syncQuestions(structuredClone(first.ledger), [b,a]), "u1", "跳过");
		expect(again.results[0].dispatch).toBe(false);
		expect(again.results[0].decision.operationId).toBe(first.results[0].decision.operationId);
		expect(shown(again.ledger)).toBe("B");
		const clickedOld = send(again.ledger, "click-old", "跳过", "A");
		expect(clickedOld.results[0].decision.operationId).toBe(first.results[0].decision.operationId);
		expect(send(clickedOld.ledger, "u2", "跳过").results[0].decision.taskId).toBe("task-B");
	});
	test("explicit same-intent decisions share their source message and keep both task scopes", () => {
		const r = send(start(), "multi", "A 第 8 段和 B 第 3 段都跳过");
		expect(r.results.map(x => [x.decision.messageId, x.decision.taskId, x.dispatch])).toEqual([["multi","task-A",true],["multi","task-B",true]]);
		expect(shown(r.ledger)).toBeUndefined();
	});
	test("a project name quoted in a reply selects its queued question and leaves the shown one open", () => {
		const r = send(start(), "b-only", "项目「B」第 3 段重新查片。");
		expect(r.results.map(x => [x.decision.taskId, x.decision.type])).toEqual([["task-B", "retry"]]);
		expect(shown(r.ledger)).toBe("A");
	});
	test("one constrained task stays pending; unknown scope or negation cannot authorize a skip", () => {
		const constrained = { ...b, gap: { ...b.gap!, canSkip: false, impact: { retainSubtitles: true as const } } };
		const r = send(syncQuestions(undefined, [a, constrained]), "multi", "A 第 8 段和 B 第 3 段都跳过");
		expect(r.results.map(x => x.decision.taskId)).toEqual(["task-A"]);
		expect(r.route.clarifications.length).toBe(1);
		expect(shown(r.ledger)).toBe("B");
		expect(send(start(), "bad", "A 第 99 段跳过").results).toHaveLength(0);
		expect(send(start(), "no", "不跳过").results).toHaveLength(0);
	});
	test("waiting for footage preserves a constrained question; a partial waiver cannot issue a skip", () => {
		const q = { ...a, gap: { ...a.gap!, canSkip: false, impact: { duration: {kind: "exact" as const, seconds:10}, retainSubtitles:true as const } } };
		const ledger = syncQuestions(undefined,[q]);
		expect(send(ledger,"wait","先等补片").route.handled).toBe(false);
		expect(send(ledger,"short","跳过这段").route.clarifications[0]).toContain("需先处理其影响");
		expect(send(ledger,"partial","取消硬时长并跳过该段").route.clarifications[0]).toContain("逐项核对配音、字幕和时长");
		expect(send(ledger,"full","我同意省略本段字幕，取消时长要求，并跳过这段").results[0].dispatch).toBe(true);
	});
	test("text replies retry a missing segment, revise its copy, or resolve the actual production question", () => {
		const retry = send(start(), "retry", "我已经补了新素材，麻烦再查一次。");
		expect(retry.results.map(({ decision }) => [decision.type, decision.taskId])).toEqual([["retry", "task-A"]]);
		const pendingFootage = syncQuestions(undefined, [{...a, prompt:"补充这个动作的素材后可以重查。"}, b]);
		expect(send(pendingFootage, "ready", "素材补好了。").results[0].decision).toMatchObject({type:"retry", taskId:"task-A"});
		expect(send(start(), "ready", "素材补好了。").results).toEqual([]);
		const revise = send(start(), "revise", "把这段的口播换成：刀口一压就合上。\n松手自动回弹。");
		expect(revise.results[0].decision).toMatchObject({type:"revise", taskId:"task-A", text:"刀口一压就合上。\n松手自动回弹。"});
		expect(send(start(), "named-copy", "这段的新文案：松手自动回弹。").results[0].decision.text).toBe("松手自动回弹。");
		const { gap, ...base } = a;
		const approval = syncQuestions(undefined, [{ ...base, kind:"approval" }, b]);
		for (const text of ["可以开始生成了。", "确认"]) {
			expect(send(approval, text, text).results[0].decision).toMatchObject({type:"approve", taskId:"task-A"});
			expect(send(start(), text, text).results).toEqual([]);
		}
		const duration = syncQuestions(undefined, [{ ...base, kind:"duration" }]);
		expect(send(duration, "duration", "不用卡这个时长了，继续制作。").results[0].decision.type).toBe("relax-duration");
		for (const text of ["只有素材补齐之后才能重新查片", "这个能重新查片吗？", "暂时不用再查一次", "用 IMG_5753.MP4 重新查片"]) {
			expect(send(start(), text, text).results).toEqual([]);
		}
	});
	test("postponing A explicitly asks B ahead of C, survives a reload and closes a stale revision", () => {
		const r = send(syncQuestions(undefined, [a,c,b]), "defer", "A 先放着，先问 B");
		expect(shown(r.ledger)).toBe("B");
		expect(r.ledger.questions[0].status).toBe("deferred");
		const renewed = syncQuestions(structuredClone(r.ledger), [c,b, { ...a, id: "A-revision-2" }]);
		expect(renewed.questions[0].status).toBe("invalid");
		expect(renewed.questions[0].invalidReason).toBeTruthy();
		expect(shown(renewed)).toBe("B");
	});
	test("a reply cannot acquire a future target, and changing the text on resend fails", () => {
		const ledger = captureQuestion(syncQuestions(undefined, [a]), { id: "old", text: "B 第 3 段跳过", shownQuestionId: a.id });
		const updated = syncQuestions(ledger, [a,b]);
		expect(routeQuestions(updated, "old", projects).actions).toEqual([]);
		expect(() => captureQuestion(updated, { id: "old", text: "不同原话" })).toThrow();
	});
	test("a queued skip can be replaced before issue; after issue its operation must be reconciled", () => {
		const first = send(start(), "skip", "跳过");
		const op = first.results[0].decision.operationId;
		const undone = send(first.ledger, "undo", "刚才那段别跳了");
		expect(undone.results[0].dispatch).toBe(false);
		expect(claimQuestionDecision(undone.ledger, op).claimed).toBe(false);
		const inFlight = claimQuestionDecision(first.ledger, op);
		expect(inFlight.claimed).toBe(true);
		expect(claimQuestionDecision(inFlight.ledger, op).claimed).toBe(false);
		for (const status of ["unknown", "applied"] as const) {
			const recorded = recordQuestionResult(inFlight.ledger, op, status, "track-readback");
			const change = send(recorded, "undo", "A 第 8 段别跳了");
			expect(change.results[0].dispatch).toBe(true);
			expect(change.results[0].decision.previousOperationId).toBe(op);
		}
	});
});

test("the workbench derives ordinals and scoped pending cards from older saved conversations", async () => {
	const { syncChatQuestions, captureQuestionMessage, routeQuestionReply } = await import("../../apps/web/src/components/editor/ad-workbench/pending-questions");
	const chat = syncChatQuestions({ id: "chat", title: "制作", updated: 0, projectId: "A", selectedProjectId: "B", projectIds: ["A","B"], bindings: {},
		messages: [a,b].map(q => ({ id: q.messageId, role: "assistant", text: q.prompt, intent: "script_generate", state: "done", projectId: q.projectId,
			runId: q.sourceId, sourceMessageId: q.sourceId, semanticWaiting: true, semanticGap: q.gap, semanticTaskId: q.taskId })) });
	expect(chat.questionLedger.questions.map(q => [q.status,q.segmentNumber])).toEqual([["asked",8],["queued",3]]);
	const captured = captureQuestionMessage(chat, { id:"answer", text:"跳过这段", shownQuestionId:chat.questionLedger.questions[0].id });
	expect(routeQuestionReply(captured,"answer",projects).actions[0].questionId).toBe(chat.questionLedger.questions[0].id);
});

test("different explicit replies share one message without splitting a quoted replacement manuscript", () => {
	const mixed = send(start(),"mixed","A 第 8 段跳过，B 第 3 段改成用完挂好，收纳方便。");
	expect(mixed.results.map(r=>[r.decision.messageId,r.decision.taskId,r.decision.type])).toEqual([["mixed","task-A","skip"],["mixed","task-B","revise"]]);
	expect(mixed.results[1].decision.text).toBe("用完挂好，收纳方便。");
	expect(send(start(),"conditional","如果 A 第 8 段跳过，B 第 3 段改成新稿").route.handled).toBe(false);
	const quoted = send(start(),"quote","A 第 8 段改为「说明，B 第 3 段跳过」");
	expect(quoted.results.map(r=>r.decision.taskId)).toEqual(["task-A"]);
	expect(send(start(),"conflict","A 第 8 段跳过，A 第 8 段改成新的文案").results).toEqual([]);
});

test("fast reply rewrites keep both scopes in source order when only the second request can execute", async () => {
	const {rewriteQuestionReply} = await import("./question-rewrite");
	const constrained = {...a, gap:{...a.gap!, targetId:"a-target", queryId:"q2", canSkip:false, impact:{retainSubtitles:true as const}}};
	const mixed = send(syncQuestions(undefined,[constrained,b]),"mixed","A 第 8 段跳过，B 第 3 段改成新文案。");
	const rewrite = rewriteQuestionReply(mixed.ledger, "mixed", mixed.route.items, mixed.results.map(r=>r.decision), projects);
	expect(rewrite.originalQuery).toBe("A 第 8 段跳过，B 第 3 段改成新文案。");
	expect(rewrite.items.map(i => [i.sourceMessageId, i.questionId, i.projectId, i.taskId, i.segmentId, i.action, i.status])).toEqual([
		["mixed","A","A","task-A","s-8","skip","needs_clarification"],["mixed","B","B","task-B","s-3","revise","accepted"]]);
	expect(rewrite.items[0]).toMatchObject({criteriaRevision:1, targetId:"a-target", queryId:"q2", questionMessageId:"prompt-A", productionOperationId:"source-A"});
	expect(rewrite.items[0].decisionOperationId).toBeUndefined();
	expect(rewrite.items[1].rewrittenRequest).toContain("新文案。");
	expect(rewrite.items[1].decisionOperationId).toBe(mixed.results[0].decision.operationId);
	const conflicting = send(syncQuestions(undefined,[constrained,b]),"conflict","A 第 8 段跳过，A 第 8 段改成开场白。");
	expect(conflicting.results).toEqual([]);
	expect(conflicting.route.items.every(item => item.clarification?.includes("不同决定"))).toBe(true);
	const ambiguous = send(syncQuestions(undefined,[a,{...b,segmentNumber:8}]),"amb","第8段跳过");
	const [item] = rewriteQuestionReply(ambiguous.ledger,"amb",ambiguous.route.items,[],projects).items;
	expect(item.questionId).toBeUndefined();
	expect(item.candidates?.map(q => q.projectId)).toEqual(["A","B"]);
});
