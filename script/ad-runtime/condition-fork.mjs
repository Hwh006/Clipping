import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function verifyConditionFork({ page, projectId, draft, record, generation }) {
	const button = (name) => page.getByRole("button", { name, exact:true });
	const read = () => record(page,"opencut-ad-storyboards","tasks",draft.id);
	const project = () => record(page,"video-editor-projects","projects",projectId);
	const message = async (text) => {
		const input = page.getByLabel("给剪辑 Agent 发消息");
		await input.fill(text);
		await input.press("Enter");
	};
	async function changed(predicate,label) {
		const until = Date.now() + 15000;
		while (Date.now() < until) {
			const task = await read();
			if (predicate(task)) return task;
			await delay(65);
		}
		throw Error(label + " / " + (await page.locator("body").innerText()).slice(-650));
	}
	await page.route("**/api/ad-library/command/verifyAuthorizedTrim?**", (r) => r.fulfill({json:{ reason:"已复核范围", evidence:[{id:1,frameAtSec:3.5}] }}));
	await generation.click();
	await button("查看分镜脚本 V1").waitFor();
	await page.getByLabel("AI 服务").selectOption("local");
	const first = await read(), firstProject = await project();
	const header = (t) => [t.productId,t.productName,t.skuId,t.skuName,t.durationConstraint,t.conditions,t.query,t.existingScript];
	await message("比较全片规格标准款和白柄款");
	const proposed = await changed((t) => t.conditions?.comparison,"对比未保存");
	assert.equal(proposed.sceneId,first.sceneId);
	assert.deepEqual(proposed.receipt,first.receipt);
	await message("采用方案 B");
	const newSku = await changed((t) => t.skuId === "alt" && !t.receipt,"采用未分开工作稿与工程");
	assert.equal(newSku.parentVersion,1);
	assert.equal(newSku.unpublished,true);
	assert.equal(newSku.sceneId,undefined);
	assert.equal(newSku.initial,undefined);
	assert.deepEqual((await project()).scenes,firstProject.scenes);
	await message("成片总时长不能超过20秒");
	await changed((t) => t.durationConstraint?.seconds === 20,"硬总长未更新");
	await message("回到V1重新生成");
	await button("查看分镜脚本 V2").waitFor();
	const second = await read();
	assert.deepEqual(header(second), header(first));
	assert.equal(second.id,first.id);
	assert.equal(second.parentVersion,1);
	assert.equal(second.versions.length,2);
	await button("查看分镜脚本 V1").click();
	await button("以此版本编辑").click();
	await button("保存").click();
	await changed((t) => t.unpublished && !t.receipt && t.parentVersion === 1,"从 V1 编辑未保留父号");
	await page.keyboard.press("Escape");
	await message("同意第1镜保留原片2–4秒，接受省略准备阶段");
	const cropped = await changed((t) => t.shots[0].selection?.trim,"裁切没有保存");
	assert.equal(cropped.parentVersion,1);
	assert.equal(cropped.versions.length,2);
	assert.equal(cropped.shots[0].chosenRange.sourceIn,2);
	assert.equal((await record(page,"opencut-ad-storyboards","storyboardWrites",["version",projectId,draft.id,1])).task.shots[0].chosenRange.sourceIn,1);
	await message("成片总时长不能超过18秒");
	await changed((t) => t.durationConstraint?.seconds === 18,"二次调整未保存");
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function(value,...rest) {
			const tx = this.transaction, req = put.call(this,value,...rest);
			if (this.name === "tasks" && value.generationOperationId?.startsWith("timeline_restore/") && !value.receipt)
				req.addEventListener("success", () => tx.abort(), {once:true});
			return req;
		};
	});
	await message("回到V1重新生成");
	await page.locator('[data-role="assistant"][data-state="error"]').last().waitFor();
	await page.reload({waitUntil:"domcontentloaded"});
	await button("查看分镜脚本 V3").waitFor();
	const third = await read();
	assert.deepEqual(header(third),header(first));
	assert.equal(third.id,first.id);
	assert.equal(third.parentVersion,1);
	assert.deepEqual(third.versions.map((v) => v.number),[1,2,3]);
	assert.equal(third.shots[0].chosenRange.sourceIn,1);
	assert.equal(new Set(third.versions.map((v)=>v.operationId)).size,3);
	console.log("V3.1 historical conditions", JSON.stringify({task:third.id, preservedCards:3, sourceSku:first.skuId,
		appliedSku:newSku.skuId, sourceLimit:first.durationConstraint.seconds, restoredLimit:third.durationConstraint.seconds,
		branchParent:cropped.parentVersion, recovered:third.versions.at(-1).operationId }));
}
