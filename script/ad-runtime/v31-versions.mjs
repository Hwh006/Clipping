import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export async function verifyVersions({ page, projectId, draft, record, generation, board }) {
	await page.route("**/api/ad-script", (route) => route.fulfill({ status: 503, json: { error: "fixture: no model" } }));
	await page.route("**/api/ad-runtime/turn", (route) => route.fulfill({ status: 503, json: { error: "fixture: no model" } }));
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const getProject = () => record(page, "video-editor-projects", "projects", projectId);
	const button = (name) => page.getByRole("button", { name, exact: true });
	const steps = [];
	async function send(message, expected) {
		const replies = page.locator('[data-role="assistant"][data-state="done"]').getByText(expected);
		const prior = await replies.count();
		await page.getByLabel("给剪辑 Agent 发消息").fill(message);
		await button("发送消息").click();
		try { await replies.nth(prior).waitFor({ timeout: 12000 }); }
		catch (cause) { throw Error(message + " / " + (await page.locator('[data-role="assistant"]').allTextContents()).join(" | "), { cause }); }
	}
	await generation.click();
	await board.waitFor({ state: "hidden" });
	await button("查看分镜脚本 V1").waitFor();
	const v1 = await read();
	assert.equal(v1.versions.length, 1);
	const first = (await getProject()).scenes.find((s) => s.id === v1.sceneId).tracks.main.elements[0];
	steps.push({ version: 1, revision: v1.versions[0].revision, trackDuration: first.duration });
	await send("先预览把第1镜的倍速改为2倍", /调整方案为/);
	await send("恢复到上次叫停的调整之前", /没有找到.*叫停.*修订/);
	assert.equal((await read()).revision, v1.revision);
	assert.deepEqual((await getProject()).scenes.find((s) => s.id === v1.sceneId).tracks.main.elements[0], first);
	steps.push({ previewKeptRevision: v1.revision, missingRollbackReported: true });
	await send("把第1镜的倍速改为2倍", /已保存时间线调整/);
	await send("把第1镜的缩放改为80%", /已保存时间线调整/);
	const adjusted = await read();
	assert.equal(adjusted.adjustments.length, 2);
	const beforeUndo = (await getProject()).scenes.find((s) => s.id === v1.sceneId).tracks.main.elements[0];
	assert.equal(beforeUndo.retime.rate, 2);
	assert.equal(beforeUndo.duration, first.duration / 2);
	await send("只恢复第1镜的倍速", /已保存时间线调整/);
	const afterUndo = (await getProject()).scenes.find((s) => s.id === v1.sceneId).tracks.main.elements[0];
	assert.equal(afterUndo.retime.rate, 1);
	assert.equal(afterUndo.duration, first.duration);
	assert.equal(afterUndo.params["transform.scaleX"], 0.8);
	assert.equal((await read()).versions.length, 1);
	steps.push({ adjustmentCount: (await read()).adjustments.length, restoredSpeed: afterUndo.retime.rate, retainedScale: afterUndo.params["transform.scaleX"] });
	const canvasBefore = (await getProject()).settings.canvasSize;
	await send("把当前视频的画面尺寸改为720×1280", /已保存时间线调整/);
	const resized = await read();
	assert.deepEqual((await getProject()).settings.canvasSize, { width: 720, height: 1280 });
	assert.notEqual(resized.adjustments.at(-1).beforeRevision, resized.adjustments.at(-1).afterRevision);
	await send("只恢复当前视频原来的画面尺寸", /已保存时间线调整/);
	assert.deepEqual((await getProject()).settings.canvasSize, canvasBefore);
	assert.equal((await read()).versions.length, 1);
	steps.push({ canvasBefore, canvasAfter: resized.adjustments.at(-1).canvas.after, canvasRestored: true });
	await send("回到V1重新生成", /已依据 V1/);
	await button("查看分镜脚本 V2").waitFor();
	const restored = await read();
	assert.equal(restored.versions.length, 2);
	assert.notEqual(restored.sceneId, v1.sceneId);
	const full = (await getProject()).scenes.find((s) => s.id === restored.sceneId).tracks.main.elements[0];
	assert.equal(full.params["transform.scaleX"], first.params["transform.scaleX"]);
	await send("把当前视频的画面尺寸改为720×1280", /有 2 个使用画布的场景/);
	assert.deepEqual((await getProject()).settings.canvasSize, canvasBefore);
	await send("把整个项目的画布尺寸改为720×1280", /已保存时间线调整/);
	assert.deepEqual((await getProject()).settings.canvasSize, { width: 720, height: 1280 });
	const countBeforeRestore = (await read()).versions.length;
	await send("回到V1重新生成", /恢复会影响其他场景/);
	assert.equal((await read()).versions.length, countBeforeRestore);
	steps.push({ multipleScenes: true, expandedScopeConfirmed: true });
	await button("查看分镜脚本 V1").click();
	await page.getByRole("dialog", { name: "分镜脚本 V1" }).getByRole("table").waitFor();
	await button("以此版本编辑").click();
	await button("删除第 2 镜").click();
	await button("保存").click();
	await page.getByRole("heading", { name: /未生成新版本/ }).waitFor();
	const edited = await read();
	assert.equal(edited.parentVersion, 1);
	assert.deepEqual(edited.shots.map((s) => s.id), ["picture"]);
	await button("生成").click();
	await button("查看分镜脚本 V3").waitFor();
	const third = await read();
	assert.deepEqual(third.versions.map((v) => v.number), [1, 2, 3]);
	await page.reload({ waitUntil: "domcontentloaded" });
	await button("查看分镜脚本 V1").waitFor();
	assert.equal(await button("查看分镜脚本 V1").count(), 1);
	await button("导出").click();
	await page.getByLabel("导出时间线").selectOption("1");
	const pending = page.waitForEvent("download", { timeout: 120000 });
	await button("确认版本并导出").click();
	const path = await (await pending).path();
	const probe = fileURLToPath(new URL("../../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/ffprobe", import.meta.url));
	const metadata = JSON.parse(execFileSync(probe, ["-v","error","-show_entries","format=duration:stream=codec_name,width,height","-of","json",path]));
	assert.ok(metadata.streams.some((s) => s.width === canvasBefore.width && s.height === canvasBefore.height));
	const expected = v1.receipt.shots.reduce((sum, s) => sum + s.duration, 0);
	assert.ok(Math.abs(Number(metadata.format.duration) - expected) < 0.1);
	const fingerprint = createHash("sha256").update(await readFile(path)).digest("hex");
	steps.push({ reopenedCards: third.versions.map((v) => v.number), editedFrom: edited.parentVersion,
		v3Shots: third.shots.length, exportSource: "V1", expectedSeconds: expected, media: metadata, sha256: fingerprint });
	await send("回到V1重新生成并同步整个项目的设置", /已依据 V1/);
	const finalRestore = await read();
	assert.deepEqual((await getProject()).settings.canvasSize, canvasBefore);
	assert.equal(finalRestore.versions.at(-1).number, 4);
	steps.push({ restoreRequiresProjectScope: true, explicitlyRestoredVersion: 4, projectSize: canvasBefore });
	await writeFile(new URL("../../docs/v3.1/evidence/T18-T22-browser.json", import.meta.url), JSON.stringify({ fixture: "two shots, local test media", steps }, null, 2) + "\n");
}

export async function verifyHistoryScope({ page, projectId, draft, record, generation, board }) {
	const button = (name) => page.getByRole("button", { name, exact: true });
	const task = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	async function send(text) {
		await page.getByLabel("给剪辑 Agent 发消息").fill(text);
		await button("发送消息").click();
	}
	await page.route("**/api/ad-script", (route) => route.fulfill({ status: 503, json: { error: "no remote model in history fixture" } }));
	await page.route("**/api/ad-runtime/turn", (route) => route.fulfill({ status: 503, json: { error: "no remote model in history fixture" } }));
	await generation.click();
	await board.waitFor({ state: "hidden" });
	await button("查看分镜脚本 V1").waitFor();
	const baseline = await task();
	await send("用V1的第1镜替换当前稿的「同一句」");
	await page.getByText("请指出当前稿的目标镜号。", { exact: true }).waitFor();
	assert.equal((await task()).revision, baseline.revision);
	await send("第2镜");
	await page.getByText("已将 V1 的第1镜保存到当前稿第2镜。", { exact: true }).waitFor();
	const target = await task();
	assert.equal(target.shots[1].id, baseline.shots[1].id);
	assert.deepEqual(target.shots[1].candidateIds, baseline.shots[0].candidateIds);
	await send("用V1的「同一句」替换当前稿的第1镜");
	await page.getByText("请指出 V1 中的来源镜号。", { exact: true }).waitFor();
	assert.equal((await task()).revision, target.revision);
	await send("第2镜");
	await page.getByText("已将 V1 的第2镜保存到当前稿第1镜。", { exact: true }).waitFor();
	const source = await task();
	assert.deepEqual(source.shots[0].candidateIds, baseline.shots[1].candidateIds);
	const archive = await record(page, "opencut-ad-storyboards", "storyboardWrites", ["draft", projectId, draft.id, target.revision]);
	assert.equal(archive.revision, target.revision);
	assert.deepEqual(archive.shots, target.shots);
	const original = await record(page, "opencut-ad-storyboards", "storyboardWrites", ["version", projectId, draft.id, 1]);
	assert.deepEqual(original.task.shots, baseline.shots);
	const second = { ...draft, id: draft.id + "-B", shots: [draft.shots[0], draft.shots[1], { ...draft.shots[0], id: "tail" }] };
	await record(page, "opencut-ad-storyboards", "tasks", second.id, second);
	const chat = await record(page, "opencut-ad-conversations", "chats", "fixture-chat");
	chat.messages.push({ ...chat.messages[0], id: "ready-B", taskId: second.id, text: "任务 B" });
	await record(page, "opencut-ad-conversations", "chats", chat.id, chat);
	const url = new URL(page.url());
	url.searchParams.set("storyboard", second.id);
	await page.goto(url.href);
	const current = page.getByRole("dialog", { name: "分镜脚本" });
	await current.getByRole("button", { name: "编辑", exact: true }).click();
	await button("删除第 2 镜").click();
	await button("保存").click();
	await page.getByRole("heading", { name: /未生成新版本/ }).waitFor();
	const trimmed = await record(page, "opencut-ad-storyboards", "tasks", second.id);
	assert.deepEqual(trimmed.shots.map((s) => s.id), [second.shots[0].id, "tail"]);
	assert.deepEqual(trimmed.shots[1], second.shots[2]);
	await button("生成").click();
	await button("查看分镜脚本 V1").nth(1).waitFor();
	const other = await record(page, "opencut-ad-storyboards", "tasks", second.id);
	assert.equal(other.versions[0].number, 1);
	assert.equal((await task()).versions.length, 1);
	// Lose the historical preview URL in this browser only; retain original description and card.
	await page.route("**/api/ad-library/media?**", (route) => route.fulfill({ status: 404, body: "missing media fixture" }));
	await button("查看分镜脚本 V1").first().click();
	const archived = page.getByRole("dialog", { name: "分镜脚本 V1" });
	const firstRow = archived.locator("tbody tr").first();
	await firstRow.getByText("同一句").waitFor();
	await firstRow.getByRole("button").first().click();
	await page.getByRole("alert").getByText("短片无法播放。").waitFor();
	assert.ok(await page.getByText("剪刀.mp4", { exact: true }).count() > 0);
	await page.unroute("**/api/ad-library/media?**");
	await page.keyboard.press("Escape");
	await archived.getByRole("button", { name: "以此版本编辑" }).click();
	await button("删除第 2 镜").click();
	await button("保存").click();
	await page.getByRole("heading", { name: /未生成新版本/ }).waitFor();
	await button("生成").click();
	await button("查看分镜脚本 V2").waitFor();
	const taskA = await task();
	const taskB = await record(page, "opencut-ad-storyboards", "tasks", second.id);
	assert.deepEqual(taskA.versions.map((v) => v.number), [1, 2]);
	assert.deepEqual(taskB.versions.map((v) => v.number), [1]);
	assert.equal(await button("查看分镜脚本 V1").count(), 2);
	for (const item of [taskA, taskB]) {
		const v1 = await record(page, "opencut-ad-storyboards", "storyboardWrites", ["version", projectId, item.id, 1]);
		assert.equal(v1.task.id, item.id);
		assert.equal(v1.scene.id, item.versions[0].sceneId);
	}
	// Hold one completed IndexedDB read until the newer card is on screen.
	await page.evaluate(() => {
		const get = IDBObjectStore.prototype.get;
		IDBObjectStore.prototype.get = function (key) {
			const request = get.call(this, key);
			if (this.name === "storyboardWrites" && Array.isArray(key) && key[0] === "version" && key[3] === 1) {
				IDBObjectStore.prototype.get = get;
				Object.defineProperty(request, "onsuccess", {
					set(callback) {
						request.addEventListener("success", (event) => {
							window.releaseHistoricalRead = () => callback.call(request, event);
						});
					},
				});
			}
			return request;
		};
	});
	await button("查看分镜脚本 V1").nth(1).click();
	await page.waitForFunction(() => typeof window.releaseHistoricalRead === "function");
	await button("查看分镜脚本 V2").click();
	const latestDialog = page.getByRole("dialog", { name: "分镜脚本 V2" });
	await latestDialog.waitFor();
	await page.evaluate(async () => {
		window.releaseHistoricalRead();
		delete window.releaseHistoricalRead;
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	});
	assert.equal(await latestDialog.isVisible(), true);
	assert.equal(await latestDialog.locator("tbody tr").count(), taskA.shots.length);
	await writeFile(new URL("../../docs/v3.1/evidence/T18-T20-history.json", import.meta.url),
		JSON.stringify({ fixture: "local Chrome, two tasks in one chat", targetRevision: target.revision, sourceRevision: source.revision,
			bothAmbiguitiesWaited: true, oldSnapshotUnchanged: true, lateCardReadPreservedNewerPreview: true,
			unavailableMedia: "saved subtitle and original source visible, playback error shown", middleRemovalPreservedIds: trimmed.shots.map((s) => s.id),
			issuedVersions: [taskA.versions.map((v) => v.number), taskB.versions.map((v) => v.number)] }, null, 2) + "\n");
}

export async function verifyDuration({ page, projectId, draft, record, generation, board }) {
	const task = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const button = (name) => page.getByRole("button", { name, exact: true });
	const verified = [];
	await page.route("**/api/ad-library/command/verifyAuthorizedTrim?**", (route) => {
		const request = route.request().postDataJSON();
		verified.push(request);
		return route.fulfill({ json: { reason: "已复核保留范围内的结果帧", evidence: [{ id: 1, frameAtSec: 3.75 }] } });
	});
	await generation.click();
	await board.getByText(/6.25 秒.*至多5.25 秒/).waitFor();
	assert.equal((await task()).revision, draft.revision);
	assert.equal(verified.length, 0);
	await page.keyboard.press("Escape");
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	await page.getByLabel("给剪辑 Agent 发消息").fill("同意第1镜保留原片2–4秒，接受省略准备阶段");
	await button("发送消息").click();
	await page.getByText(/第 1 镜已保存原片 2–4 秒/).waitFor();
	const updated = await task();
	assert.equal(verified.length, 1);
	assert.equal(updated.shots[0].selection.trim.omitted, "准备阶段");
	assert.deepEqual(updated.shots[1], draft.shots[1]);
	await button("查看分镜脚本").first().click();
	await button("生成").click();
	await button("查看分镜脚本 V1").waitFor();
	const saved = await task();
	assert.deepEqual(saved.receipt.shots.map((s) => [s.start, s.duration]), [[0, 2], [2, 3.25]]);
	assert.deepEqual([saved.receipt.shots[0].segments[0].sourceIn, saved.receipt.shots[0].segments[0].sourceOut], [2, 4]);
	await writeFile(new URL("../../docs/v3.1/evidence/T16-duration.json", import.meta.url), JSON.stringify({
		fixture: "local MP4, Chrome, fixed trim reinspection response", originallyEstimated: draft.shots[0].duration,
		before: { range: [1, 4], total: 6.25 }, limit: 5.25, blockedBeforeWorkspaceWrite: true,
		after: { range: [2, 4], omitted: updated.shots[0].selection.trim.omitted, nextShotStart: saved.receipt.shots[1].start,
			total: 5.25, version: saved.versions[0].number }, checks: verified.length }, null, 2) + "\n");
}
