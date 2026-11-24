import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

/** Abort a real project/draft transaction, close the document and reopen the same saved project. */
export async function verifyNativeRecovery({ page, projectId, draft, record, generation, board, scenario }) {
	const property = scenario.includes("adjust");
	const interruptedRollback = scenario.endsWith("rollback");
	const postWrite = scenario.endsWith("after") || scenario.endsWith("partial-stop") || interruptedRollback;
	const pause = scenario.endsWith("stop") || interruptedRollback;
	const name = property ? "timeline_adjust" : "timeline_restore";
	const button = (label) => page.getByRole("button",{ name:label, exact:true });
	const project = () => record(page,"video-editor-projects","projects",projectId);
	const task = () => record(page,"opencut-ad-storyboards","tasks",draft.id);
	const original = async () => (await record(page,"opencut-ad-runtime","operations")).find((op) => op.receipt.name === name);
	async function until(get, label) {
		const until = Date.now() + 20000;
		while (Date.now() < until) {
			const response = await get();
			if (response) return response;
			await delay(90);
		}
		throw Error(label + " " + (await page.locator("body").innerText()).slice(-950));
	}
	await generation.click();
	await board.waitFor({ state:"hidden" });
	await button("查看分镜脚本 V1").waitFor();
	await page.getByLabel("AI 服务").selectOption("local");
	const before = await task(), start = await project();
	if (scenario === "recover-adjust-stop") {
		await page.getByLabel("给剪辑 Agent 发消息").fill("恢复到上次叫停的调整之前");
		await page.getByLabel("给剪辑 Agent 发消息").press("Enter");
		await page.getByText("没有找到这个任务已叫停的工程操作。当前分镜修订为 " + before.revision + "。").waitFor();
		assert.deepEqual((await project()).scenes,start.scenes);
		assert.deepEqual(await task(), before);
	}
	await page.evaluate(({ property,postWrite,pause }) => {
		const put = IDBObjectStore.prototype.put;
		let stopped = false;
		IDBObjectStore.prototype.put = function(value,...extra) {
			const project = this.transaction.db.name === "video-editor-projects" && this.name === "projects";
			const draft = this.transaction.db.name === "opencut-ad-storyboards" && this.name === "tasks";
			const affected = postWrite ? draft && (property ? value.adjustments?.length : value.versions?.length >= 2)
				: project && (property ? value.scenes.some((s) => s.tracks.main.adAdjustment) : value.scenes.filter((s) => s.tracks.main.adGeneration).length > 1);
			const tx = this.transaction;
			const req = put.call(this,value,...extra);
			if (affected) req.addEventListener("success", () => {
				if (pause && !stopped) {
					stopped = true;
					document.querySelector('[aria-label="停止回复"]')?.click();
				}
				tx.abort();
			}, { once:true });
			return req;
		};
	}, { property, postWrite, pause });
	const command = property ? "把第1镜的倍速改为2倍" : "回到V1重新生成";
	await page.getByLabel("给剪辑 Agent 发消息").fill(command);
	await page.getByLabel("给剪辑 Agent 发消息").press("Enter");
	const checkpoint = await until(async () => {
		const row = await original();
		return (row?.receipt.status === "unknown" || (postWrite && property && row?.receipt.status === "completed")) && row;
	}, "未记录写入中断");
	if (pause) {
		await page.locator('[data-role="assistant"][data-state="stopped"]').waitFor();
		const stopped = await record(page,"opencut-ad-runtime","pausedTurns",checkpoint.receipt.confirmationSource.id);
		assert.ok(stopped?.at);
	}
	const url = page.url();
	await page.route("**/__native-offline", (r) => r.fulfill({contentType:"text/html",body:"offline"}));
	await page.goto(new URL("/__native-offline",url).href);
	await page.goto(url,{waitUntil:"domcontentloaded"});
	await button("查看分镜脚本 V1").waitFor();
	await page.getByLabel("AI 服务").selectOption("local");
	const readProperty = (p) => p.scenes.find((s) => s.id === before.sceneId).tracks.main.elements[0].retime?.rate ?? 1;
	if (!pause || postWrite) {
		await until(async () => (await original())?.receipt.status === "completed", "原身份未核对成功");
	}
	const restored = await project();
	const current = await until(async () => {
		const t = await task();
		return property ? (pause && !postWrite || t.adjustments?.length) && t : t.versions?.length >= 2 && t;
	}, "分镜未同步原生回执");
	assert.equal((await original()).operationId, checkpoint.operationId);
	if (property) {
		assert.equal(restored.scenes.length,start.scenes.length);
		assert.equal(readProperty(restored), pause && !postWrite ? 1 : 2);
		assert.equal(current.versions.length,1);
		assert.equal(current.adjustments?.length ?? 0, pause && !postWrite ? 0 : 1);
	} else {
		assert.equal(restored.scenes.length,start.scenes.length + 1);
		assert.equal(current.versions.length,2);
		assert.equal(current.versions[1].operationId,checkpoint.operationId);
		assert.equal(current.parentVersion,1);
	}
	if (pause) {
		if (interruptedRollback) await page.evaluate((id) => {
			const put = IDBObjectStore.prototype.put;
			IDBObjectStore.prototype.put = function(value,...rest) {
				const shouldAbort = this.transaction.db.name === "opencut-ad-storyboards" && this.name === "tasks" &&
					value.sceneId === id && value.versions?.length === 2;
				const tx = this.transaction, req = put.call(this,value,...rest);
				if (shouldAbort) req.addEventListener("success", () => tx.abort(), {once:true});
				return req;
			};
		}, before.sceneId);
		await page.getByLabel("给剪辑 Agent 发消息").fill("恢复到上次叫停的调整之前");
		await page.getByLabel("给剪辑 Agent 发消息").press("Enter");
		if (interruptedRollback) {
			const rollback = async () => (await record(page,"opencut-ad-runtime","operations")).find((op) => op.receipt.name === "timeline_rollback");
			await until(async () => (await rollback())?.receipt.status === "unknown", "未能注入回滚草稿写入中断");
			await page.reload({waitUntil:"domcontentloaded"});
			await until(async () => (await rollback())?.receipt.status === "completed", "工程回滚回执未恢复");
		} else {
			await page.locator('[data-role="assistant"][data-state="done"]').getByText(postWrite ? /已恢复叫停/ : /原调整没有写入/).last().waitFor();
		}
		const rolled = await project();
		assert.equal(readProperty(rolled),1);
		assert.equal(rolled.scenes.length,start.scenes.length);
		assert.equal((await task()).versions.length, property ? 1 : 2);
		if (!property) assert.equal((await task()).sceneId,before.sceneId);
	}
	console.log("V3.1 native recovery", JSON.stringify({ scenario, projectId, operation:checkpoint.operationId, before:before.revision,
		after:current.revision, versions:current.versions.length, expectedRate:property ? readProperty(await project()) : undefined }));
}
