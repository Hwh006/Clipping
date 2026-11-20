import assert from "node:assert/strict";
import { withRuntimeBrowser } from "./browser.mjs";
import { writeFile } from "node:fs/promises";
const stopScenario = process.argv.includes("stop");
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
	if (stopScenario) {
		let modelRounds = 0;
		let release;
		const hold = new Promise((resolve) => {
			release = resolve;
		});
		await page.route("**/api/ad-runtime/turn", async (route) => {
			if (route.request().method() === "GET") return route.continue();
			const round = ++modelRounds;
			if (round === 2) {
				await hold;
				return route.abort().catch(() => {});
			}
			const decision = {
				kind: "tool_calls",
				intent: "fallback",
				missing: "",
				calls: [
					{
						callId: "before-stop",
						name: "project_get_context",
						arguments: JSON.stringify({ projectId }),
					},
				],
				plan: {
					action: "answer",
					text: "正在核对",
					query: "",
					shotNumber: 0,
					previewOnly: false,
				},
			};
			await route.fulfill({
				body:
					JSON.stringify({
						responseId: "before-stop",
						type: "decision",
						value: decision,
					}) + "\n",
				contentType: "application/x-ndjson",
			});
		});
		try {
			await page
				.getByLabel("给剪辑 Agent 发消息")
				.fill("请核对当前项目实际叫什么，按项目记录回答。");
			await page.getByRole("button", { name: "发送消息" }).click();
			await page
				.waitForResponse(
					(res) =>
						res.url().endsWith("/api/ad-runtime/turn") &&
						res.request().method() === "POST",
				)
				.catch(() => {});
			const stopwatch = Date.now() + 30000;
			while (modelRounds < 2 && Date.now() < stopwatch)
				await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal(
				modelRounds,
				2,
				"the dependent model round started after persisted tool result",
			);
			await page.getByRole("button", { name: "停止回复" }).click();
			await page
				.locator('[data-role="assistant"][data-state="stopped"]')
				.last()
				.waitFor();
			const events = await page.evaluate(
				async ({ projectId }) =>
					(await import("/__runtime_test.mjs")).readRunEvents({ projectId }),
				{ projectId },
			);
			assert.deepEqual(
				events.filter((e) => e.type === "tool_started").map((e) => e.callId),
				["before-stop"],
			);
			assert.deepEqual(
				events.filter((e) => e.type === "tool_finished").map((e) => e.callId),
				["before-stop"],
			);
			assert.ok(
				events.some(
					(e) => e.type === "run_finished" && e.summary.includes("已停止"),
				),
			);
			await writeFile(
				new URL(
					"../../docs/v0.2/evidence/runtime/chat-stop.json",
					import.meta.url,
				),
				JSON.stringify({ projectId, modelRounds, events }, null, 2) + "\n",
			);
		} finally {
			release();
		}
		return;
	}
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
