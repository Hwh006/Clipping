// Run against a local Classic dev server. Only browser-local projects are created.
// The catalog and media endpoints below always use isolated fixtures.
import assert from "node:assert/strict";
import { verifyConditionFork } from "./ad-runtime/condition-fork.mjs";
import { verifyNativeRecovery } from "./ad-runtime/native-recovery.mjs";
import { verifyDuration, verifyHistoryScope, verifyVersions } from "./ad-runtime/v31-versions.mjs";
import { verifyNativeSubtitle, verifyNativeExport, verifyDraftCase, verifyExportOutcome, verifySplitReplacement, verifyManualEdits, verifyCompoundAndStaleOrder, verifyGenerationRecovery, verifyTargetedDraft, verifyDeniedGeneration } from "./ad-editor-native-checks.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const toolkit =
	process.env.OPENCUT_AD_TOOLKIT ??
	fileURLToPath(new URL("../../OpenFilm-Ads", import.meta.url));
const { chromium } = createRequire(
	resolve(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
const video = await readFile(
	new URL("../verification/ad-workbench/kitchen-scissors.mp4", import.meta.url),
);
const sku = { id: "ready-sku", name: "标准款" };
const product = {
	id: "test-product",
	name: "验收剪刀",
	skus: [sku],
	status: "active",
};
const clip = {
	id: "published-clip",
	sourceAssetId: "published-original",
	productId: product.id,
	skuId: sku.id,
	sourceName: "剪刀.mp4",
	label: "剪刀剪辣椒",
	tags: ["动作/剪辣椒"],
	sourceUrl: "/api/ad-library/media?ref=ready-original",
	previewUrl: "/api/ad-library/media?ref=ready-preview",
	sourceIn: 1.25,
	sourceOut: 2.75,
};
const plannedGap = 3.25;
const tasksDb = "opencut-ad-storyboards";
const projectsDb = "video-editor-projects";

function draftShot(id, visual, duration, candidates) {
	return {
		id,
		visual,
		evidenceVisual: visual,
		duration,
		candidateIds: candidates,
		selectedIds: null,
		productId: product.id,
		skuId: sku.id,
		section: "展示",
		subject: "剪刀",
		action: visual,
		shotSize: "近景",
		camera: "固定",
		transition: 0,
		subtitle: "",
		voiceover: "",
		keywords: [],
		tags: ["动作/" + visual],
		gap: "",
	};
}

// Seed an existing reviewed draft, then read the same durable records after the UI acts.
function record(page, database, storeName, key, value) {
	return page.evaluate(
		async ({ database, storeName, key, value }) => {
			if (value === undefined && !(await indexedDB.databases()).some((db) => db.name === database))
				return key === undefined ? [] : undefined;
			return new Promise((resolve, reject) => {
				const open = indexedDB.open(database);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains(storeName)) {
						db.close();
						if (value === undefined) resolve(key === undefined ? [] : undefined);
						else reject(Error(database + "/" + storeName + " is unavailable"));
						return;
					}
					const tx = db.transaction(
						storeName,
						value === undefined ? "readonly" : "readwrite",
					);
					const store = tx.objectStore(storeName);
					const request =
						value !== undefined
							? store.put(value)
							: key === undefined
								? store.getAll()
								: store.get(key);
					tx.oncomplete = () => {
						db.close();
						resolve(request.result);
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error);
					};
				};
			});
		},
		{ database, storeName, key, value },
	);
}

async function verifyChatCompatibility({ page, draftId, projectId, baseline, project, legacyDraft=false }) {
	const original = await record(page, "opencut-ad-conversations", "chats", "fixture-chat");
	const currentCard = page.getByRole("button",{name:"查看分镜脚本 V1",exact:true});
	for (let pass = 0; pass < 2; pass++) {
		await page.reload({waitUntil:"domcontentloaded"});
		await currentCard.waitFor();
		assert.equal(await currentCard.count(), 1);
		await currentCard.click();
		const dialog = page.getByRole("dialog",{name:"分镜脚本 V1", exact:true});
		await dialog.getByRole("table").waitFor();
		assert.equal(await dialog.locator("tbody tr").count(), baseline.shots.length);
		await page.keyboard.press("Escape");
		assert.deepEqual(await record(page,tasksDb,"tasks",draftId),baseline);
		assert.deepEqual((await record(page,projectsDb,"projects",projectId)).scenes,project.scenes);
	}
	const v1 = {
		id: original.id, projectId: original.projectId, updated: original.updated, title: original.title,
		messages: original.messages.filter((m) => !legacyDraft || !m.versionNumber).map(({ projectId, projectName, runId, intent, ...message }) => message),
	};
	const editorUrl = page.url();
	await page.route("**/__legacy-conversation", (route) => route.fulfill({ contentType: "text/html", body: "<title>Import V1 conversation</title>" }));
	await page.goto(new URL("/__legacy-conversation", editorUrl).href);
	await page.evaluate(async (record) => {
		await new Promise((yes,no) => { const r=indexedDB.deleteDatabase("opencut-ad-conversations");r.onsuccess=yes;r.onerror=()=>no(r.error);r.onblocked=()=>no(Error("legacy import blocked")); });
		await new Promise((yes,no) => {
			const r=indexedDB.open("opencut-ad-conversations",1);
			r.onupgradeneeded=()=>r.result.createObjectStore("chats",{keyPath:"id"}).createIndex("project","projectId");
			r.onsuccess=()=>{const db=r.result,tx=db.transaction("chats","readwrite");tx.objectStore("chats").put(record);tx.oncomplete=()=>{db.close();yes()};tx.onabort=()=>no(tx.error);};
		});
	}, v1);
	const legacyTask = structuredClone(baseline), legacyProject = structuredClone(project);
	if (legacyDraft) {
		// V0.2 tasks have an initial cut and receipt but no published Vx ledger.
		for (const field of ["versions","adjustments","unpublished","parentVersion","conditions","durationConstraint","conversationId"])
			delete legacyTask[field];
		for (const scene of legacyProject.scenes) {
			delete scene.tracks.main.adRollback;
			delete scene.tracks.main.adAdjustment;
			if (scene.tracks.main.adGeneration) delete scene.tracks.main.adGeneration.settings;
		}
		if (legacyTask.receipt?.generation) delete legacyTask.receipt.generation.settings;
		await page.evaluate(async ({ database, task }) => {
			// Import the old copy without any V3.1 snapshot or operation ledger.
			await new Promise((done, fail) => {
				const request = indexedDB.deleteDatabase(database);
				request.onsuccess = done;
				request.onerror = () => fail(request.error);
				request.onblocked = () => fail(Error("旧草稿副本正被占用"));
			});
			await new Promise((done, fail) => {
				const open = indexedDB.open(database,1);
				open.onupgradeneeded = () => open.result.createObjectStore("tasks",{keyPath:"id"}).createIndex("project","projectId");
				open.onsuccess = () => {
					const db = open.result, tx = db.transaction("tasks","readwrite");
					tx.objectStore("tasks").put(task);
					tx.oncomplete = () => { db.close(); done(); };
					tx.onabort = () => fail(tx.error);
				};
			});
		},{ database:tasksDb, task:legacyTask });
		await record(page,projectsDb,"projects",projectId,legacyProject);
	}
	await page.goto(editorUrl,{ waitUntil:"domcontentloaded" });
	for (let refresh=0; refresh<2; refresh++) {
		await page.reload({waitUntil:"domcontentloaded"});
		const open = page.getByRole("button",{name:"查看分镜脚本",exact:true}).first();
		await open.waitFor();
		await open.click();
		const dialog = page.getByRole("dialog",{name:/分镜脚本/});
		await dialog.getByRole("table").waitFor();
		assert.equal(await dialog.locator("tbody tr").count(), legacyTask.shots.length);
		await page.keyboard.press("Escape");
		if (legacyDraft) assert.equal(await currentCard.count(),0);
		await page.waitForFunction(({id,p,scene})=>new Promise(done=>{const r=indexedDB.open("opencut-ad-conversations");r.onsuccess=()=>{const db=r.result,q=db.transaction("chats").objectStore("chats").get(id);q.onsuccess=()=>{db.close();done(q.result?.bindings[p]?.sceneId===scene)};};}),{id:v1.id,p:projectId,scene:baseline.sceneId});
		const migrated=await record(page,"opencut-ad-conversations","chats",v1.id);
		assert.deepEqual(migrated.projectIds,[projectId]);assert.deepEqual(Object.keys(migrated.bindings),[projectId]);
		assert.equal(migrated.bindings[projectId].draftId,draftId);
		assert.deepEqual(migrated.messages.map((m)=>[m.id,m.text,m.projectId]),v1.messages.map((m)=>[m.id,m.text,projectId]));
		assert.deepEqual(await record(page,tasksDb,"tasks",draftId),legacyTask);
		assert.deepEqual((await record(page,projectsDb,"projects",projectId)).scenes, legacyProject.scenes);
	}
	console.log("C03.4", JSON.stringify({ chat:v1.id, project:projectId, draft:draftId, scene:baseline.sceneId, revision:baseline.revision, initialShots:baseline.initial.shots.length, currentReopens:2, legacyReopens:2, currentCards:1, legacyCards:legacyTask.versions?.length ?? 0 }));
}

async function checkReadOnlyChat(page, projectId, draftId) {
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const baseline = await record(page, tasksDb, "tasks", draftId);
	const project = await record(page, projectsDb, "projects", projectId);
	const exportJobs = async () => {
		const dbName = "opencut-confirmed-ad-exports";
		const exists = await page.evaluate(
			async (name) =>
				(await indexedDB.databases()).some((db) => db.name === name),
			dbName,
		);
		return exists ? record(page, dbName, "jobs") : [];
	};
	const previousJobs = await exportJobs();
	const playback = async () => ({
		position: await page.getByTitle("点击编辑时间", { exact:true }).first().innerText(),
		action: await page.getByRole("button", { name: /^(?:播放|暂停)时间线$/ }).getAttribute("aria-label"),
	});
	const initialPlayback = await playback();
	const replies = page.locator('[data-role="assistant"][data-state="done"]');
	for (const [message, expected] of [
		["第二镜换成剪肉，先给我看看", /待应用[\s\S]*第 2 镜：画面 → 剪肉/],
		["别重做，先看第二镜", /暂不支持/],
		...["查看第二镜","跳到第 3 秒","预览当前初剪","播放视频"].map((phrase) => [phrase, /暂不支持/]),
		["帮我导出", /点击编辑器顶部的「导出」/],
		[
			"这版可以导出吗",
			new RegExp("版本 " + baseline.receipt.revision + " 的 2 镜通过导出预检"),
		],
		// Neither named project exists in this fixture. Check only that the
		// mounted project was not used instead; a future dispatcher may ask for IDs.
		["帮我在 A 项目和 B 项目生成初剪"],
		["把 A 项目和 B 项目的第二镜字幕改成清洗"],
	]) {
		const index = await replies.count();
		await page.getByLabel("给剪辑 Agent 发消息").fill(message);
		await page.getByRole("button", { name: "发送消息" }).click();
		const reply = replies.nth(index);
		if (expected) await reply.getByText(expected).waitFor();
		else await reply.waitFor();
		assert.deepEqual(
			await record(page, tasksDb, "tasks", draftId),
			baseline,
			message,
		);
		const stored = await record(page, projectsDb, "projects", projectId);
		assert.deepEqual(stored.scenes, project.scenes, message);
		assert.equal(stored.currentSceneId, project.currentSceneId, message);
		assert.deepEqual(await exportJobs(), previousJobs, message);
		assert.deepEqual(await playback(), initialPlayback, message);
		assert.equal(
			await page
				.getByRole("button", { name: "导出", exact: true })
				.getAttribute("aria-expanded"),
			"false",
			message,
		);
	}
	await verifyChatCompatibility({ page, draftId, projectId, baseline, project });
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const originalCut = await record(page, tasksDb, "tasks", draftId);
	const originalScene = await record(page, projectsDb, "projects", projectId);
	const n = await replies.count();
	await page.getByLabel("给剪辑 Agent 发消息").fill("继续这条广告，按刚才卖点重起草");
	await page.getByRole("button",{name:"发送消息"}).click();
	const finalTurn = page.locator('[data-role="assistant"]:not([data-state="running"])').nth(n);
	await finalTurn.waitFor();
	assert.match(await finalTurn.innerText(),/已更新当前脚本/);
	const reworked = await record(page,tasksDb,"tasks",draftId);
	assert.equal(reworked.id,draftId);assert.ok(reworked.revision>originalCut.revision);
	assert.deepEqual(reworked.initial,originalCut.initial);
	assert.deepEqual(reworked.receipt,originalCut.receipt);
	assert.deepEqual((await record(page,projectsDb,"projects",projectId)).scenes,originalScene.scenes);
	console.log("C02.6 confirmed cut preserved", reworked.id,originalCut.revision,reworked.revision,originalCut.receipt.revision);
	const failedProject = structuredClone(project);
	const scene = failedProject.scenes.find((item) => item.id === baseline.sceneId);
	const gap = scene.tracks.overlay.flatMap((track) => track.elements).find((element) => element.ad?.role === "gap");
	gap.ad.queryFailed = true;
	gap.ad.reason = "本次查询连接中断";
	await record(page, projectsDb, "projects", projectId, failedProject);
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const count = await replies.count();
	await page.getByLabel("给剪辑 Agent 发消息").fill("这版可以导出吗");
	await page.getByRole("button", { name: "发送消息" }).click();
	await replies.nth(count).getByText(/版本 [0-9a-f]+ 暂无法导出.*第 2 镜查询失败.*本次查询连接中断/).waitFor();
	assert.deepEqual(await exportJobs(), previousJobs);
	console.log("C01.2 four requests preserved", initialPlayback, "C01.4 read both actual export states, no jobs");
}

async function installFixtures(page, hasReadyClip, includeMeat = false, includeAlternateSku = false) {
	const meat={...clip,id:"meat-clip",label:"剪肉",tags:["动作/剪肉"],sourceIn:0.4,sourceOut:1.9};
	const catalog = {
		products: includeAlternateSku ? [{...product,skus:[sku,{id:"test-white",name:"白柄"}]}] : [product],
		clips: hasReadyClip ? (includeMeat?[clip,meat]:[clip]) : [],
		coverage: [
			{
				skuId: sku.id,
				searchedAssetIds: hasReadyClip ? [clip.sourceAssetId] : [],
				unprocessedDetails: [{ assetId: "queued-original", status: "queued" }],
				refreshDetails: [],
			},
		],
	};
	await page.route("**/api/ad-library/**", async (route) => {
		const url = new URL(route.request().url());
		switch (url.pathname.split("/").at(-1)) {
			case "catalog":
				return route.fulfill({ json: catalog });
			case "select_shot": {
				const { taskId, shotId, queryId, criteriaRevision } = route.request().postDataJSON();
				return route.fulfill({ json: { protocol: "v3.1", projectId: url.searchParams.get("projectId"),
					taskId, shotId, queryId, criteriaRevision, publishRevision: "fixture", status: "missing",
					reason: "原片缺少所需画面。", searchedAssetIds: [clip.sourceAssetId], pendingAssetIds: [], selected: [],
					decidedAt: Date.now(), frames: [], trace: [], evidenceIds: [], ruleHash: "fixture", modelId: "fixture" } });
			}
			case "find_clips": {
				const request = route.request().postDataJSON();
				return route.fulfill({ json: { queryStatus: "succeeded", matches: /剪辣椒/.test(request.criteria.description) && hasReadyClip ? [{ segmentId: clip.id }] : (request.targetSkuId === sku.id && includeMeat && /剪肉/.test(request.criteria.description) ? [{ segmentId: meat.id }] : []), coverage: { searchedAssetIds: hasReadyClip ? [clip.sourceAssetId] : [] }, unprocessedAssetIds: ["queued-original"] } });
			}
			case "listAssets":
				return route.fulfill({ json: { assets: [] } });
			case "listProducts":
				return route.fulfill({ json: [] });
			case "getMediaProfile":
				return route.fulfill({ json: {} });
			case "media":
				assert.equal(url.searchParams.get("ref"), "ready-original");
				return route.fulfill({ contentType: "video/mp4", body: video });
			default:
				throw Error("意外访问素材接口 " + url.pathname);
		}
	});
}

async function run(browser, scenario) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	try {
		context.setDefaultTimeout(30000);
		await context.addInitScript(() => {
			localStorage.setItem("hasSeenOnboarding", "true");
			localStorage.setItem("opencut-storage-persist-dismissed", "true");
		});
		const page = await context.newPage();
		const pageErrors = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));
		const hasReadyClip = scenario !== "all-empty";
		await installFixtures(page, hasReadyClip, ["split","targeted-draft"].includes(scenario),scenario==="targeted-draft");
		await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: "创建第一个项目" }).click();
		await page.getByText("请开始对话", { exact: true }).waitFor();
		const projectId = new URL(page.url()).pathname.split("/").at(-1);
		if (scenario.startsWith("draft-")) {
			await verifyDraftCase({page,projectId,record,scenario});
			assert.deepEqual(pageErrors,[]);
			return;
		}
		const draft = {
			id: "reviewed-draft",
			projectId,
			revision: 1,
			updatedAt: Date.now(),
			productId: product.id,
			productName: product.name,
			skuId: sku.id,
			skuName: sku.name,
			query: "厨房剪刀演示",
			focus: "使用演示",
			focusSuggested: false,
			method: "实拍",
			engine: "local",
			clips: hasReadyClip ? { [clip.id]: clip } : {},
			failures: {},
			shots: [
				draftShot("picture", "剪辣椒", 1.5, hasReadyClip ? [clip.id] : []),
				draftShot("pending", "冲洗", plannedGap, []),
			],
		};
		if (scenario === "v31-duration" || scenario === "v31-condition-fork") {
			const original = { ...clip, outputKind: "clip_index", sourceDuration: 6.08, publishRevision: "r1", sourceFingerprint: "isolated-source" };
			draft.clips[clip.id] = original;
			draft.shots[0] = { ...draft.shots[0], chosenRange: { clipId: clip.id, skuId: sku.id, assetId: clip.sourceAssetId,
				sourceIn: 1, sourceOut: 4, sourceFingerprint: original.sourceFingerprint, publishedRunId: original.publishRevision },
				selection: { protocol: "v3.1", queryId: "q1", criteriaRevision: 1 } };
			draft.durationConstraint = { kind: "maximum", seconds: 5.25 };
			const catalogProduct = scenario === "v31-condition-fork" ? { ...product, skus: [sku,{ id:"alt",name:"白柄款" }] } : product;
			if (scenario === "v31-condition-fork") {
				draft.durationConstraint = { kind:"maximum",seconds:10 };
				draft.conditions = { defaults:{ skuId:{value:sku.id,messageId:"source-condition"} },overrides:{} };
			}
			await page.route("**/api/ad-library/catalog?**", (r) => r.fulfill({ json: { products: [catalogProduct], clips: [original] } }));
		}
		if (scenario === "v31-history-scope") for (const shot of draft.shots) shot.subtitle = "同一句";
		if (scenario === "all-excluded") draft.shots[0].selectedIds = [];
		if (scenario === "refresh-empty") draft.shots[0].candidateIds = [];
		if (scenario === "query-error") draft.failures.pending = { attempts:1, reason:"检索超时" };
		if (scenario === "button") {
			draft.query = "验收剪刀使用演示，主推卖点：方便清洗，文案：剪完冲洗、擦干收好。";
			draft.shots[0].subtitle = "剪完冲洗";
			draft.shots[1].subtitle = "擦干收好";
		}
		if (scenario === "reorder" || scenario === "manual" || scenario === "split" || scenario === "subtitle" || scenario.startsWith("export")) {
			draft.shots[0].subtitle = "XXXXXXXX";
			draft.shots.reverse();
		}
		if (scenario === "reorder") {
			const captioned = draft.shots[1];
			draft.shots = [{...captioned,id:"opening",subtitle:""},captioned,{...captioned,id:"trailing",subtitle:""}];
		}
		if (scenario === "ambiguous-cut") {
			const alternate = { ...draft, id: "different-draft", query: "备选稿，注意刀口", revision: 2 };
			await record(page, tasksDb, "tasks", draft.id, draft);
			await record(page, tasksDb, "tasks", alternate.id, alternate);
			const before = await record(page, projectsDb, "projects", projectId);
			await page.getByLabel("给剪辑 Agent 发消息").fill("按这版生成");
			await page.getByRole("button", { name: "发送消息" }).click();
			await page.getByText(/请选择要生成的分镜版本/).waitFor();
			const first = page.getByRole("button", { name: /厨房剪刀演示.*第 1 版/ });
			const second = page.getByRole("button", { name: /备选稿.*第 2 版/ });
			assert.equal(await first.count(), 1);
			assert.equal(await second.count(), 1);
			assert.deepEqual((await record(page, projectsDb, "projects", projectId)).scenes, before.scenes);
			assert.deepEqual(await record(page, tasksDb, "tasks", draft.id), draft);
			assert.deepEqual(await record(page, tasksDb, "tasks", alternate.id), alternate);
			await second.click();
			const reply = page.locator('[data-role="assistant"][data-state="done"]').last();
			await reply.getByText(/已选定分镜/).waitFor();
			await reply.getByRole("button", { name: "查看分镜脚本", exact: true }).click();
			await page.getByRole("dialog", { name: "分镜脚本" }).getByRole("button", { name: "生成", exact: true }).waitFor();
			assert.deepEqual((await record(page, projectsDb, "projects", projectId)).scenes, before.scenes);
			console.log("C11.3 two real drafts, selected the second without applying either");
			return;
		}
		await record(page, tasksDb, "tasks", draft.id, draft);
		await record(page, "opencut-ad-conversations", "chats", "fixture-chat", {
			id: "fixture-chat",
			projectId, projectIds: [projectId], selectedProjectId: projectId,
			bindings: { [projectId]: { projectId, draftId: draft.id } },
			updated: Date.now(),
			title: "初剪验收",
			messages: [
				{
					id: "fixture-message", projectId, runId: "fixture-run", intent: "script_generate",
					role: "assistant",
					state: "done",
					text: "请核对分镜。",
					taskId: draft.id,
				},
			],
		});
		await page.reload({ waitUntil: "domcontentloaded" });
		await page
			.getByRole("button", { name: "查看分镜脚本", exact: true })
			.click();
		const board = page.getByRole("dialog", { name: "分镜脚本" });
		await board.getByRole("table").waitFor();
		const projectBefore = await record(page, projectsDb, "projects", projectId);
		const generation = board.getByRole("button", { name: "生成", exact: true });
		if (scenario === "v31-condition-fork") {
			await verifyConditionFork({ page, projectId, draft, record, generation });
		} else if (scenario === "v31-duration") {
			await verifyDuration({ page, projectId, draft, record, generation, board });
		} else if (scenario === "v31-failed-generation") {
			await page.route("**/api/ad-library/media?**", (r) => r.fulfill({ status: 404, body: "missing source fixture" }));
			await generation.click();
			await board.getByText(/读取视频失败（404）/).first().waitFor();
			const saved = await record(page, tasksDb, "tasks", draft.id);
			assert.deepEqual(saved.shots.map((s) => [s.id, s.subtitle, s.visual, s.candidateIds]),
				draft.shots.map((s) => [s.id, s.subtitle, s.visual, s.candidateIds]));
			assert.equal(saved.versions?.length ?? 0, 0);
			assert.equal(await page.getByRole("button", { name: "查看分镜脚本 V1", exact: true }).count(), 0);
			assert.deepEqual((await record(page, projectsDb, "projects", projectId)).scenes, projectBefore.scenes);
			await page.unroute("**/api/ad-library/media?**");
			await generation.click();
			await page.getByRole("button", { name: "查看分镜脚本 V1", exact: true }).waitFor();
			const retried = await record(page, tasksDb, "tasks", draft.id);
			assert.equal(retried.versions.length, 1);
			assert.equal(retried.versions[0].sceneId, saved.sceneId);
		} else if (scenario === "v31-history-scope") {
			await verifyHistoryScope({ page, projectId, draft, record, generation, board });
		} else if (scenario === "v31-versions") {
			await verifyVersions({ page, projectId, draft, record, generation, board });
		} else if (scenario === "v31-compat") {
			await generation.click();
			await board.waitFor({state:"hidden"});
			await verifyChatCompatibility({ page, projectId, draftId:draft.id, baseline: await record(page,tasksDb,"tasks",draft.id),
				project:await record(page,projectsDb,"projects",projectId), legacyDraft:true });
		} else if (/^recover-(?:adjust|restore)-/.test(scenario)) {
			await verifyNativeRecovery({ page, projectId, draft, record, generation, board, scenario });
		} else if (scenario.startsWith("recover-")) {
			await verifyGenerationRecovery({page, projectId, draft, record, generation, projectBefore, scenario});
		} else if (scenario === "denied-generation") {
			await generation.click(); await board.waitFor({state:"hidden"});
			await verifyDeniedGeneration({page,context,projectId,draft,record,installFixtures});
		} else if (scenario === "targeted-draft") {
			await verifyTargetedDraft({page,projectId,draft,record});
		} else if (scenario === "reorder" || scenario === "manual" || scenario === "split" || scenario === "subtitle" || scenario.startsWith("export")) {
			await generation.click(); await board.waitFor({ state: "hidden" });
			if (scenario === "export-preflight") {
				const task = await record(page,tasksDb,"tasks",draft.id);
				const project = await record(page,projectsDb,"projects",projectId);
				const scene = project.scenes.find(item => item.id === task.sceneId);
				await page.getByRole("button",{ name:"导出",exact:true }).click();
				await page.getByText(/第 1 镜待补/).waitFor();
				await page.getByRole("button",{name:"确认版本并导出",exact:true}).waitFor();
				await page.keyboard.press("Escape");
				const gap = scene.tracks.overlay.flatMap(track => track.elements).find(element => element.ad?.rowId === "pending" && element.ad?.reason);
				assert.ok(gap, "the saved gap element must identify the missing shot");
				gap.ad = { ...gap.ad, queryFailed:true, reason:"验收故障：检索超时" };
				await record(page,projectsDb,"projects",projectId,project);
				await page.reload({waitUntil:"domcontentloaded"});
				await page.getByRole("button",{name:"导出",exact:true}).click();
				let downloads=0;
				page.on("download",()=>downloads++);
				await page.getByRole("button",{name:"确认版本并导出",exact:true}).click();
				try {
					await page.getByText(/第 [12] 镜查询失败[^。]*检索超时/).waitFor({timeout:10000});
				} catch (error) {
					console.error("Export preflight did not display query failure:", (await page.locator("body").innerText()).slice(-1600));
					throw error;
				}
				assert.equal(downloads,0);
				assert.equal(await record(page,"opencut-confirmed-ad-exports","jobs",[projectId,task.sceneId]),undefined);
				console.log("C20.4 pending shot described, failed query blocks new export job and download");
				return;
			}
			const test = scenario === "reorder" ? verifyCompoundAndStaleOrder : scenario === "manual" ? verifyManualEdits : scenario === "split" ? verifySplitReplacement : scenario === "subtitle" ? verifyNativeSubtitle : scenario === "export" ? verifyNativeExport : verifyExportOutcome;
			await test({ page, projectId, draft, record, context, installFixtures, scenario });
		} else if (scenario === "refresh-empty") {
			const row = board.locator("tbody tr").first();
			await row.getByRole("button", { name: "重新查片" }).click();
			await row.getByRole("button", { name: "1 段候选" }).waitFor();
			const saved = await record(page, tasksDb, "tasks", draft.id);
			assert.deepEqual(saved.shots[0].candidateIds, [clip.id]);
			assert.deepEqual(saved.shots[1], draft.shots[1]);
			assert.deepEqual((await record(page, projectsDb, "projects", projectId)).scenes, projectBefore.scenes);
		} else if (scenario === "query-error") {
			await generation.click();
			await board.getByText(/第 2 镜的候选查询失败/).waitFor();
			const unchanged=await record(page,tasksDb,"tasks",draft.id);assert.equal(unchanged.revision,1);
			await board.getByRole("button",{name:/重试/}).click();
			await board.getByText(/检索超时/).waitFor({state:"hidden"});
			const retried=await record(page,tasksDb,"tasks",draft.id);assert.equal(retried.failures.pending,undefined);assert.deepEqual(retried.shots[0],draft.shots[0]);
			await generation.click();await board.waitFor({state:"hidden"});assert.ok((await record(page,tasksDb,"tasks",draft.id)).sceneId);
		} else if (scenario === "all-empty" || scenario === "all-excluded") {
			await generation.click();
			await page
				.getByText(/整份分镜没有可用片段/)
				.first()
				.waitFor();
			assert.deepEqual(await record(page, tasksDb, "tasks", draft.id), draft);
			const stored = await record(page, projectsDb, "projects", projectId);
			assert.deepEqual(stored.scenes, projectBefore.scenes);
			assert.equal(stored.currentSceneId, projectBefore.currentSceneId);
		} else {
			if (scenario === "button") {
				await generation.click();
				await board.waitFor({ state: "hidden" });
			} else {
				await page.keyboard.press("Escape");
				await board.waitFor({ state: "hidden" });
				if (scenario === "stale-chat") {
					await record(page, tasksDb, "tasks", draft.id, {
						...draft,
						revision: 2,
						query: "另一处已更新",
					});
				}
				await page.getByLabel("给剪辑 Agent 发消息").fill("按当前这版生成");
				await page.getByLabel("给剪辑 Agent 发消息").press("Enter");
				await page.locator('[data-role="assistant"][data-state="done"]')
					.getByText(scenario === "stale-chat" ? /分镜已更新/ : /已按当前分镜生成初剪/).last().waitFor();
			}
			const saved = await record(page, tasksDb, "tasks", draft.id);
			const stored = await record(page, projectsDb, "projects", projectId);
			if (scenario === "stale-chat") {
				assert.deepEqual(saved, {
					...draft,
					revision: 2,
					query: "另一处已更新",
				});
				assert.deepEqual(stored.scenes, projectBefore.scenes);
				assert.equal(stored.currentSceneId, projectBefore.currentSceneId);
			} else {
				assert.equal(saved.receipt.shots.length, 2);
				assert.equal(saved.receipt.sceneId, stored.currentSceneId);
				const [, , ...sceneRevisions] = JSON.parse(stored.adCutRevision);
				const committedScene = sceneRevisions.find(
					([sceneId]) => sceneId === saved.receipt.sceneId,
				);
				assert.ok(committedScene, "generated scene must have a saved revision");
				const [, , , committedRevision] = committedScene;
				assert.ok(
					typeof committedRevision === "string" && committedRevision.length > 0,
				);
				assert.equal(saved.receipt.revision, committedRevision);
				assert.equal(stored.scenes.length, projectBefore.scenes.length + 1);
				const performed = (await record(page, "opencut-ad-runtime", "operations"))
					.filter(row => row.receipt.name === "timeline_generate");
				assert.equal(performed.length, 1);
				const [op] = performed;
				assert.equal(op.receipt.entry,scenario);
				assert.equal(op.receipt.status,"completed");
				assert.equal(op.receipt.confirmationSource.kind,scenario==="button"?"button":"user-message");
				assert.equal(op.operationId,"timeline_generate/"+op.receipt.confirmationSource.id);
				assert.equal(op.input.projectId,projectId);
				assert.equal(op.input.storyboardId,draft.id);
				assert.equal(op.input.storyboardRevision,draft.revision);
				assert.equal(op.input.sceneId,saved.sceneId);
				assert.deepEqual(op.input.allowed,draft.shots.map(s=>({shotId:s.id,candidateIds:s.candidateIds})));
				assert.equal(op.receipt.value.revision, committedRevision);
				if (scenario==="chat") {
					const conversation=await record(page,"opencut-ad-conversations","chats","fixture-chat");
					const user=conversation.messages.find(m=>m.id===op.receipt.confirmationSource.id);
					assert.equal(user.role,"user"); assert.equal(user.text,"按当前这版生成"); assert.equal(user.runId,op.receipt.runId);
				}
				console.log("C11.2",JSON.stringify({entry:scenario,source:op.receipt.confirmationSource,operationId:op.operationId,sceneId:saved.sceneId,sceneRevision:committedRevision}));
				const [ready, pending] = saved.receipt.shots;
				assert.equal(ready.id, "picture");
				assert.equal(ready.gap, false);
				assert.equal(ready.segments.length, 1);
				const [segment] = ready.segments;
				assert.equal(segment.clipId, clip.id);
				assert.equal(segment.sourceUrl, clip.sourceUrl);
				assert.equal(segment.sourceIn, clip.sourceIn);
				assert.equal(segment.sourceOut, clip.sourceOut);
				assert.equal(pending.id, "pending");
				assert.equal(pending.start, ready.duration);
				assert.equal(pending.duration, plannedGap);
				assert.equal(pending.gap, true);
				assert.equal(pending.queryFailed, false);
				assert.deepEqual(pending.segments, []);
				assert.match(pending.gapReason, /待解析/);
				const scene = stored.scenes.find((s) => s.id === saved.sceneId);
				const picture = scene.tracks.main.elements.find(
					(el) => el.id === segment.elementId,
				);
				assert.equal(picture.ad.clipId, clip.id);
				const gap = scene.tracks.overlay
					.flatMap((track) => track.elements)
					.find((el) => el.ad?.role === "gap");
				assert.equal(gap.ad.rowId, pending.id);
				assert.equal(gap.ad.reason, pending.gapReason);
				assert.equal(
					gap.duration / picture.duration,
					plannedGap / ready.duration,
				);
				if (scenario === "button")
					await checkReadOnlyChat(page, projectId, draft.id);
			}
		}
		assert.deepEqual(pageErrors, []);
		console.log("PASS", scenario);
	} finally {
		await context.close();
	}
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	for (const scenario of (process.argv.slice(2).length ? process.argv.slice(2) : ["all-empty", "button", "chat", "stale-chat", "subtitle", "export"])) {
		await run(browser, scenario);
	}
} finally {
	await browser.close();
}
