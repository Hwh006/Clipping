import assert from "node:assert/strict";
import { withRuntimeBrowser } from "./browser.mjs";
import { writeFile } from "node:fs/promises";
await withRuntimeBrowser(async (page, ctx) => {
	const base = new URL(page.url()).origin;
	await ctx.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	await ctx.route("**/api/ad-library/catalog**", (r) =>
		r.fulfill({ json: { products: [], clips: [], coverage: [] } }),
	);
	await page.goto(base + "/projects");
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	const engine = page.getByLabel("对话引擎");
	await engine.selectOption("codex");
	const chat = page.getByLabel("给剪辑 Agent 发消息");
	await chat.fill("请核对当前项目实际叫什么，按项目记录回答。");
	await page.getByRole("button", { name: "发送消息" }).click();
	const details = page.locator(".ad-chat-runtime").last();
	await details
		.locator("li")
		.filter({ hasText: "已收到完整决策" })
		.last()
		.waitFor({ state: "attached", timeout: 200000 });
	const final = page
		.locator('[data-role="assistant"][data-state="done"]')
		.last();
	await final.waitFor({ timeout: 200000 });
	assert.match(await final.textContent(), /新建项目/);
	const before = await details.locator("li").allTextContents();
	const rows = await page.evaluate(
		async ({ projectId }) =>
			(await import("/__runtime_test.mjs")).readRunEvents({ projectId }),
		{ projectId },
	);
	const observed = rows
		.filter(
			(r) =>
				r.runId === rows.find((r) => r.type === "model_task_started").runId,
		)
		.sort((a, b) => a.seq - b.seq);
	const receipt = observed.find((r) => r.type === "tool_finished");
	assert.equal(receipt.name, "project_get_context");
	assert.ok(
		observed.some(
			(r) => r.type === "tool_started" && r.callId === receipt.callId,
		),
	);
	assert.ok(observed.some((r) => r.type === "run_finished"));
	await page.evaluate((row) => {
		window.dispatchEvent(
			new CustomEvent("opencut-runtime-event", { detail: row }),
		);
		window.dispatchEvent(new Event("online"));
	}, receipt);
	assert.deepEqual(await details.locator("li").allTextContents(), before);
	await page.reload();
	await details.locator("li").last().waitFor({ state: "attached" });
	assert.deepEqual(await details.locator("li").allTextContents(), before);
	for (const s of before)
		assert.doesNotMatch(s, /arguments|rawPlan|internalReasoning/);
	await writeFile(
		new URL(
			"../../docs/v0.2/evidence/runtime/chat-events.json",
			import.meta.url,
		),
		JSON.stringify(
			{
				projectId,
				events: observed,
				displayed: before,
				replayAfterReload: true,
				duplicateDisplayed: false,
			},
			null,
			2,
		) + "\n",
	);
	console.log(
		"Visible event stream and reload verified",
		before.length,
		projectId,
	);
});
