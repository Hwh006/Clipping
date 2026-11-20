// Run after ad-v02-end-to-end in the same isolated test profile and published library.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const home = process.env.OPENCUT_AD_HOME;
assert.ok(home, "Set the isolated OPENCUT_AD_HOME used by the E2E test");
const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3118";
const { chromium } = createRequire(
	resolve(root, "../OpenFilm-Ads/packages/openfilm/package.json"),
)("playwright-core");
const ctx = await chromium.launchPersistentContext(
	join(home, "e2e-browser-profile"),
	{ channel: "chrome", headless: true, viewport: { width: 1500, height: 960 } },
);
const page = await ctx.newPage();
const {
	projectId: A,
	product,
	sku,
} = JSON.parse(await readFile(join(home, "e2e-editor-project.json"), "utf8"));
const url = (id) => origin + "/editor/" + id;
const evidence = join(root, "docs/v0.2/evidence/editor-e2e");
const result = { projectA: A, steps: [] };
function log(name, data) {
	console.log(name, JSON.stringify(data));
	result.steps.push({ name, ...data });
}
async function rows(database, storeName) {
	return page.evaluate(
		({ database, storeName }) =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open(database);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(storeName);
					const request = tx.objectStore(storeName).getAll();
					tx.oncomplete = () => {
						db.close();
						resolve(request.result);
					};
					tx.onabort = () => reject(tx.error);
				};
			}),
		{ database, storeName },
	);
}
const projects = () => rows("video-editor-projects", "projects");
const drafts = () => rows("opencut-ad-storyboards", "tasks");
const operations = () => rows("opencut-ad-runtime", "operations");
async function waitUntil(label, read, max = 40000) {
	const end = Date.now() + max;
	do {
		const value = await read();
		if (value) return value;
		await delay(125);
	} while (Date.now() < end);
	throw Error(label);
}
async function send(text) {
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill(text);
	await field.press("Enter");
}
try {
	await page.goto(url(A));
	await page.getByLabel("对话引擎").selectOption("local");
	const beforeA = (await projects()).find((p) => p.id === A);
	const draft = (await drafts()).find((t) => t.projectId === A);
	assert.ok(draft?.receipt);
	const other = await ctx.newPage();
	await other.goto(url(A));
	await other
		.getByRole("banner", { name: "项目栏" })
		.getByRole("button", { name: "新建项目", exact: true })
		.click();
	await other.waitForURL(
		(u) => u.pathname.startsWith("/editor/") && u.pathname !== "/editor/" + A,
	);
	const B = new URL(other.url()).pathname.split("/").at(-1);
	await other.close();
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByLabel("对话引擎").selectOption("local");
	const beforeB = (await projects()).find((p) => p.id === B);
	assert.ok(beforeB);
	const beforeDraftsB = (await drafts()).filter((t) => t.projectId === B);
	let releaseResponse, acknowledgeQuery;
	const released = new Promise((r) => (releaseResponse = r)),
		started = new Promise((r) => (acknowledgeQuery = r));
	const intercept = async (route) => {
		const request = route.request(),
			query = request.postDataJSON(),
			target = new URL(request.url()).searchParams.get("projectId");
		const actual = await route.fetch();
		if (target !== A) return route.fulfill({ response: actual });
		assert.ok(actual.ok());
		const payload = await actual.json();
		acknowledgeQuery({
			queryId: query.queryId,
			projectId: target,
			skuId: query.targetSkuId,
			count: payload.matches.length,
		});
		await released;
		await route.fulfill({ response: actual });
	};
	await page.route("**/api/ad-library/command/find_clips?**", intercept);
	await send("请查找" + product.name + " " + sku.name + "的素材");
	const query = await Promise.race([
		started,
		delay(21000).then(() => {
			throw Error("未进入真实素材查询");
		}),
	]);
	const select = page.getByLabel("当前对话项目");
	await select.focus();
	await select.selectOption(B);
	releaseResponse();
	await page
		.locator(
			'[data-role="assistant"][data-state="done"][data-project-id="' + A + '"]',
		)
		.getByText(/查到.*段/)
		.last()
		.waitFor();
	assert.equal(await select.inputValue(), B);
	assert.deepEqual(
		(await drafts()).filter((t) => t.projectId === B),
		beforeDraftsB,
	);
	log("delayed-query", { ...query, visibleProject: B, otherDraftWrites: 0 });
	await page.unroute("**/api/ad-library/command/find_clips?**", intercept);
	await select.selectOption(A);
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (value, ...args) {
			if (
				this.transaction.db.name === "opencut-ad-storyboards" &&
				this.name === "tasks" &&
				value.generationOperationId &&
				value.receipt &&
				value.sceneId !== window.__baselineRecoveryScene
			) {
				this.transaction.abort();
				throw new DOMException(
					"验收注入：原生场景已保存，分镜回执丢失",
					"AbortError",
				);
			}
			return put.call(this, value, ...args);
		};
	});
	await page.evaluate((id) => {
		window.__baselineRecoveryScene = id;
	}, draft.sceneId);
	const oldOps = new Set((await operations()).map((o) => o.operationId));
	await send("按当前这版生成");
	const unknown = await waitUntil("未观察到回执未知的原生写入", async () =>
		(await operations()).find(
			(o) =>
				o.projectId === A &&
				o.receipt.name === "timeline_generate" &&
				o.receipt.status === "unknown" &&
				!oldOps.has(o.operationId),
		),
	);
	const reserved = (await drafts()).find((t) => t.id === draft.id);
	assert.equal(reserved.generationOperationId, unknown.operationId);
	assert.equal(reserved.receipt, undefined);
	const savedProject = (await projects()).find((p) => p.id === A);
	assert.equal(savedProject.scenes.length, beforeA.scenes.length + 1);
	assert.ok(savedProject.scenes.some((s) => s.id === reserved.sceneId));
	log("lost-receipt", {
		runId: unknown.receipt.runId,
		operationId: unknown.operationId,
		storyboardId: draft.id,
		originalScene: draft.sceneId,
		newScene: reserved.sceneId,
		revisionBefore: draft.revision,
		reservedRevision: reserved.revision,
		sceneCount: savedProject.scenes.length,
	});
	await page.goto(url(B));
	await page.getByLabel("对话引擎").waitFor();
	const checkedB = (await projects()).find((p) => p.id === B);
	assert.deepEqual(checkedB.scenes, beforeB.scenes);
	assert.deepEqual(
		(await drafts()).filter((t) => t.projectId === B),
		beforeDraftsB,
	);
	assert.equal(
		(await operations()).find((o) => o.operationId === unknown.operationId)
			.receipt.status,
		"unknown",
	);
	await page.goto(url(A));
	await page.getByLabel("对话引擎").waitFor();
	const completed = await waitUntil("自动核对没有完成", async () =>
		(await operations()).find(
			(o) =>
				o.operationId === unknown.operationId &&
				o.receipt.status === "completed",
		),
	);
	const repaired = (await drafts()).find((t) => t.id === draft.id);
	const finalA = (await projects()).find((p) => p.id === A);
	assert.equal(finalA.scenes.length, savedProject.scenes.length);
	assert.deepEqual(finalA.scenes, savedProject.scenes);
	assert.equal(repaired.projectId, A);
	assert.equal(repaired.receipt.sceneId, reserved.sceneId);
	assert.equal(repaired.revision, reserved.revision + 1);
	assert.equal(repaired.receipt.revision, completed.receipt.value.revision);
	assert.deepEqual(
		(await projects()).find((p) => p.id === B).scenes,
		beforeB.scenes,
	);
	assert.equal(
		(await operations()).filter((o) => o.operationId === unknown.operationId)
			.length,
		1,
	);
	const event = await waitUntil("恢复事件缺失", async () =>
		(await rows("opencut-ad-runtime", "events")).find(
			(e) =>
				e.projectId === A &&
				e.runId === unknown.receipt.runId &&
				e.summary.includes("已核对原初剪"),
		),
	);
	const activity = page
		.locator("details")
		.filter({ hasText: event.summary })
		.first();
	await activity.waitFor({ state: "attached" });
	await activity.locator("summary").click();
	await activity.getByText(event.summary, { exact: true }).waitFor();
	log("recovered", {
		projectB: B,
		operationId: unknown.operationId,
		sceneId: repaired.sceneId,
		draftRevision: repaired.revision,
		sceneRevision: repaired.receipt.revision,
		event: event.summary,
		originalSceneCount: beforeA.scenes.length,
		finalSceneCount: finalA.scenes.length,
		otherProjectScenes: checkedB.scenes.length,
	});
	result.status = "passed";
} catch (error) {
	result.status = "failed";
	result.error = String(error);
	console.error(
		"UI",
		await page
			.locator("body")
			.innerText({ timeout: 1000 })
			.then((t) => t.slice(-1600))
			.catch(() => ""),
	);
	throw error;
} finally {
	await mkdir(evidence, { recursive: true });
	await writeFile(
		join(evidence, "recovery.json"),
		JSON.stringify(result, null, 2) + "\n",
	);
	await ctx.close();
}
