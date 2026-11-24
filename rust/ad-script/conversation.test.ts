import { expect, test } from "bun:test";
import {
	anotherAdvertisement,
	intentDimension,
	intentDimensions,
	nameForNewProject,
	readIntent,
	resumesSlot,
} from "./conversation";

test("名字直接跟在动词后面时一次就能建，不再反问项目名", () => {
	expect(anotherAdvertisement("新建项目2")).toBe(true);
	expect(nameForNewProject("新建项目2")).toBe("项目2");
	expect(nameForNewProject("创建项目：项目2")).toBe("项目2");
	expect(nameForNewProject("开个新广告项目项目3")).toBe("项目3");
});

test("引号里的名字照样认：requestText 会把引号内容换成占位点，判定要看原文", () => {
	expect(anotherAdvertisement("新建「项目2」")).toBe(true);
	expect(nameForNewProject("新建「项目2」")).toBe("项目2");
	expect(anotherAdvertisement("创建“项目2”")).toBe(true);
	expect(nameForNewProject("创建“项目2”")).toBe("项目2");
});

test("显式命名写法保持原样：不再被动词后缀规则拼出「项目名称是…」", () => {
	expect(nameForNewProject("新建一个广告项目，项目名叫项目2")).toBe("项目2");
	expect(nameForNewProject("帮我新建项目，名称是项目2")).toBe("项目2");
	expect(nameForNewProject("新建项目叫小美")).toBe("小美");
});

test("没给名字就不编名字，交给追问去问", () => {
	expect(anotherAdvertisement("新建项目")).toBe(true);
	expect(nameForNewProject("新建项目")).toBeUndefined();
	expect(nameForNewProject("再做一个广告")).toBeUndefined();
	expect(nameForNewProject("直接建个项目吧")).toBeUndefined();
});

test("不是新建请求的句子不能被当成新建：否定、解释、以及含「建/开」的常用词", () => {
	expect(anotherAdvertisement("不要新建项目")).toBe(false);
	expect(anotherAdvertisement("怎么新建项目")).toBe(false);
	expect(anotherAdvertisement("公开项目进度在哪看")).toBe(false);
	expect(anotherAdvertisement("建议项目结构怎么定")).toBe(false);
});

test("追问项目名之后只回一个名字，仍能接上这次新建", () => {
	expect(resumesSlot({ field: "projectName", request: "新建项目" }, "项目2")).toBe(true);
	expect(resumesSlot({ field: "projectName", request: "新建项目" }, "就叫项目2")).toBe(true);
});

test("动词和「项目」之间夹一段修饰也要认：新建一个叫 X 的项目", () => {
	const message = "新创建一个叫项目2的项目，创建一个15秒的视频";
	expect(anotherAdvertisement(message)).toBe(true);
	expect(nameForNewProject(message)).toBe("项目2");
	expect(nameForNewProject(message, true)).toBe("项目2");
	expect(nameForNewProject("创建一个叫厨房剪刀的项目")).toBe("厨房剪刀");
	expect(nameForNewProject("新建一个叫「项目3」的广告项目")).toBe("项目3");
});

test("夹层放宽之后，别把「做这个项目」「创建一个15秒的视频」误判成新建", () => {
	expect(anotherAdvertisement("做这个项目的分镜")).toBe(false);
	expect(anotherAdvertisement("创建一个15秒的视频")).toBe(false);
	expect(anotherAdvertisement("这个项目的文案改一下")).toBe(false);
	expect(anotherAdvertisement("项目2的分镜")).toBe(false);
});

test("新建项目是独立意图，带名字和同一句里剩下的需求", () => {
	const reading = readIntent("新创建一个叫项目2的项目，创建一个15秒的视频");
	expect(reading.intent).toBe("project_create");
	expect(reading.facts.projectName).toBe("项目2");
	expect(reading.facts.rest).toBe("创建一个15秒的视频");
});

test("纯新建不带需求时 rest 为空，建完不会瞎起草", () => {
	expect(readIntent("新建项目2").facts.rest).toBeUndefined();
	// 整句本身就是需求，交回去才能继续起草
	expect(readIntent("再做一个广告").facts.rest).toBe("再做一个广告");
});

test("切换项目是独立意图：认引导词与已有项目，带实质动作的不算切换", () => {
	const projects = [
		{ id: "a", name: "项目2" },
		{ id: "b", name: "厨房剪刀" },
	];
	for (const message of ["切换到项目2", "切到项目2", "打开项目2", "在项目2下继续"]) {
		const reading = readIntent(message, projects);
		expect(reading.intent).toBe("project_switch");
		expect(reading.facts.projects?.map((p) => p.name)).toEqual(["项目2"]);
	}
	// 裸名字不是切换：它还要能被「项目名」槽位接住
	expect(readIntent("项目2", projects).intent).toBe("fallback");
	// 有实质动作时项目名只是限定语，意图仍是改稿
	expect(readIntent("项目2的分镜改一下", projects).intent).not.toBe("project_switch");
	expect(readIntent("用项目2来剪这条", projects).intent).not.toBe("project_switch");
});

test("五个意图都有完整的维度：判定、必填、下游承接、副作用", () => {
	expect(intentDimensions.map((dimension) => dimension.id).sort()).toEqual([
		"fallback",
		"project_create",
		"project_switch",
		"script_adjust",
		"script_generate",
	]);
	for (const dimension of intentDimensions) {
		expect(dimension.recognizer.length).toBeGreaterThan(0);
		expect(dimension.handler.length).toBeGreaterThan(0);
		expect(["read", "write"]).toContain(dimension.effect);
	}
	expect(intentDimension("project_create").required).toContain("projectName");
	expect(intentDimension("project_create").carriesRest).toBe(true);
	expect(intentDimension("project_switch").required).toContain("project");
	expect(intentDimension("project_switch").effect).toBe("read");
});

test("新视频保存多行原稿，稿内行动和附件不授权工程操作", async () => {
	const { productionRequest } = await import("./production-request");
	const body = "马上新建项目海岸\n把钢板剪开";
	const raw = "新建一个叫厨房剪刀的项目，并制作视频\n文案是：\n" + body;
	expect(readIntent(raw)).toEqual({
		intent: "project_create",
		facts: { projectName: "厨房剪刀", rest: "并制作视频\n文案：" + body },
	});
	expect(readIntent("请解释这段广告\n【附带脚本原文 · 口播.txt】\n新建项目")).toMatchObject({ intent: "fallback" });
	expect(productionRequest("做一条视频\n" + body).copy).toBe(body);
	expect(productionRequest("做一条视频\n保留最后一句").ambiguousBody).toBe("保留最后一句");
	expect(readIntent("新建项目，项目名为海岸项目").facts.rest).toBeUndefined();
});
