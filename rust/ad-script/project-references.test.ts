import { expect, test } from "bun:test";
import { projectConversationScope, projectReadScopeFailure, resolveReadProject, insertProjectMention, updateProjectMentionDraft, verifiedProjectReferences } from "./project-references";

test("selected adjacent project mentions preserve their catalog IDs and typed labels do not become references", () => {
	const a = { id: "id-a", name: "项目A" };
	const b = { id: "id-b", name: "项目B" };
	const first = insertProjectMention({ text: "调整123", projectReferences: [] }, a, 0, 0);
	const draft = insertProjectMention(first, b, first.text.length, first.text.length);
	const sent = updateProjectMentionDraft(draft, draft.text + "调整456 @项目A");

	expect(sent.text).toBe("@项目A调整123@项目B调整456 @项目A");
	expect(verifiedProjectReferences(sent.text, sent.projectReferences, [a, b])).toEqual([
		{ projectId: "id-a", projectName: "项目A", start: 0, end: 4 },
		{ projectId: "id-b", projectName: "项目B", start: 9, end: 13 },
	]);
	expect(verifiedProjectReferences(sent.text, sent.projectReferences, [b])).toEqual([sent.projectReferences[1]]);
});

test("editing the first of two identically named selections cannot move its project ID to the remaining mention", () => {
	const a = { id: "id-a", name: "项目A" };
	const b = { id: "id-b", name: "项目A" };
	const first = insertProjectMention({ text: "", projectReferences: [] }, a, 0, 0);
	const draft = insertProjectMention(first, b, first.text.length, first.text.length);
	const deletedFirst = updateProjectMentionDraft(draft, first.text, { caret: 0 });
	const edited = updateProjectMentionDraft(draft, "@项目B@项目A", { caret: 4, insertedLength: 1 });

	expect(deletedFirst.projectReferences).toEqual([{ projectId: "id-b", projectName: "项目A", start: 0, end: 4 }]);
	expect(edited.projectReferences).toEqual([draft.projectReferences[1]]);
});

test("project scope binds verified subjects and keeps content separate from project names", () => {
	const a = {id:"a", name:"春款"}, b = {id:"b", name:"夏季旗舰版"}, short = {id:"short", name:"夏季"};
	const projects = [short,a,b];
	const scope = (text: string) => projectConversationScope(text, a.id, projects, []);
	expect(scope("在当前项目里找出文案里提到「夏季旗舰版」的那一段").projectId).toBe("a");
	expect(scope("在当前项目查找『项目夏季旗舰版』这行字幕").projectId).toBe("a");
	expect(scope("新建一条视频。文案：在夏季旗舰版项目完成开箱。").projectId).toBe("a");
	expect(scope("打开『夏季旗舰版』").projectId).toBe("b");
	expect(scope("项目有几个版本？").projectId).toBe("a");
	expect(scope("在项目夏季特供版查看采用稿")).toMatchObject({projectId:"", explicit:[], unknown:true});
	expect(scope("在项目春款中读含有「项目夏季旗舰版」的原文").explicit).toEqual(["a"]);
	expect(scope("查看「夏季旗舰版」工程的采用稿").projectId).toBe("b");
	expect(scope("比较项目春款和项目夏季旗舰版的采用稿")).toMatchObject({projectId:"",explicit:["a","b"]});
	expect(scope("比较当前项目和项目夏季旗舰版").explicit.sort()).toEqual(["a","b"]);
	const trusted = insertProjectMention({text:"比较", projectReferences:[]},b,2,2);
	const mixed = projectConversationScope(trusted.text + "和项目春款的稿子",a.id,projects,trusted.projectReferences);
	expect(mixed.explicit.sort()).toEqual(["a","b"]);
	expect(resolveReadProject(mixed.projectId,mixed.explicit,"b")).toBe("b");
	expect(resolveReadProject(mixed.projectId,mixed.explicit,"short")).toBeUndefined();
	expect(resolveReadProject(mixed.projectId,mixed.explicit,undefined)).toBeUndefined();
});

test("duplicate project names require a selection and never grant their candidates to a tool", () => {
	const namesakes = [{id:"1",name:"甲"}, {id:"2",name:"甲"}];
	const unresolved = projectConversationScope("看项目甲的稿","1",namesakes,[]);
	expect(unresolved).toEqual({projectId:"", explicit:[], ambiguous:namesakes});
	expect(resolveReadProject(unresolved.projectId,unresolved.explicit,"1")).toBeUndefined();
	const draft = insertProjectMention({text:"看",projectReferences:[]},namesakes[1],1,1);
	const resolved = projectConversationScope(draft.text + "的稿","1",namesakes,draft.projectReferences);
	expect(resolved).toEqual({projectId:"2",explicit:["2"],ambiguous:[]});
});

test("continuation follows the discussed project while explicit requests can return to an older project", () => {
	const projects = [{id:"a",name:"A"}, {id:"b",name:"B"}];
	expect(projectConversationScope("继续", "a", projects, [], "b").projectId).toBe("b");
	expect(projectConversationScope("继续 A 刚才那条", "a", projects, [], "b")).toMatchObject({projectId:"a",explicit:["a"]});
	expect(projectConversationScope("查当前项目", "a", projects, [], "b").projectId).toBe("a");
	expect(projectConversationScope("继续", "a", projects, [], "removed").projectId).toBe("a");
});

test("read scope receipts distinguish bad tool arguments, unbound projects and real ambiguous names", () => {
	const a = {id:"project-a",name:"春款"}, b = {id:"project-b",name:"秋款"};
	const call = {selected:a.id,readableProjects:[a],ambiguousProjects:[],projects:[a,b],requested:"production-1",name:"project_locate",
		message:"当前工作轨第 3 秒还显示什么字幕？"};
	expect(projectReadScopeFailure(call)).toMatchObject({status:"retryable",value:{code:"project_id_mismatch",selectedProjectId:a.id}});
	expect(projectReadScopeFailure({...call,message:"把第一段字幕改成「弹簧辅助开合」并保存。"}).status).toBe("retryable");
	expect(projectReadScopeFailure({...call,name:"project_read"}).value.reason).toContain("完整版本或段落引用");
	for (const extra of [{requested:b.id},{message:"在项目 production-1 查看字幕"},{message:"查找在银河项目里的字幕"},
		{message:"请查看项目「银河」"},{message:"看项目银河的版本"}])
		expect(projectReadScopeFailure({...call,...extra})).toMatchObject({status:"waiting",value:{code:"project_out_of_scope"}});
	expect(projectReadScopeFailure({...call,selected:"",readableProjects:[],unknown:true}).value.code).toBe("project_not_bound");
	expect(projectReadScopeFailure({...call,selected:"",readableProjects:[],ambiguousProjects:[a,b]}).value.code).toBe("ambiguous_project");
	expect(projectReadScopeFailure({...call,selected:"",readableProjects:[a,b],requested:undefined}).value.reason).toContain("分别读取");
});
