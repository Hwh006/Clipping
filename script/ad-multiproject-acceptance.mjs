// Q06 positive acceptance through the workbench. The catalog is isolated.
// Run from the Classic checkout with the local server already running.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
const toolkit =
	process.env.OPENCUT_AD_TOOLKIT ??
	fileURLToPath(new URL("../../OpenFilm-Ads", import.meta.url));
const { chromium } = createRequire(
	resolve(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
const product = {
	id: "test-shears",
	name: "验收厨房剪刀",
	status: "active",
};
const cases = {
	shared: {
		input: "把 A 项目和 B 项目的第二镜字幕改成清洗",
		subtitles: ["清洗", "清洗"],
		order: [0, 1],
	},
	"a-b": {
		input:
			"把 A 项目的第二镜字幕改成用后冲洗，再把 B 项目的第二镜字幕改成擦干收好",
		subtitles: ["用后冲洗", "擦干收好"],
		order: [0, 1],
	},
	"b-a": {
		input:
			"把 B 项目的第二镜字幕改成擦干收好，再把 A 项目的第二镜字幕改成用后冲洗",
		subtitles: ["用后冲洗", "擦干收好"],
		order: [1, 0],
	},
};
cases.resume = cases["a-b"];
cases.ambiguous = {
	input: cases["a-b"].input,
	subtitles: ["旧字幕", "擦干收好", "用后冲洗"],
	order: [2, 1],
};
cases.cancel = cases.ambiguous;
cases.missing = {
	...cases["a-b"],
	input: cases["a-b"].input.replace("A 项目", "不存在项目"),
};
const scenario = process.argv[2] ?? "a-b";
assert.ok(
	Object.hasOwn(cases, scenario),
	"Choose a-b, b-a, shared, resume or ambiguous",
);
const { input, subtitles, order } = cases[scenario];

async function readStore(page, store, database = "opencut-ad-storyboards") {
	return page.evaluate(
		({ database, store }) =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open(database);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains(store)) {
						db.close();
						reject(new Error(database + " is missing " + store));
						return;
					}
					const tx = db.transaction(store);
					const request = tx.objectStore(store).getAll();
					tx.oncomplete = () => {
						db.close();
						resolve(request.result);
					};
					tx.onabort = () => {
						db.close();
						reject(tx.error);
					};
				};
			}),
		{ database, store },
	);
}

async function openProject(page, url) {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			await page.goto(url, { waitUntil: "domcontentloaded" });
			await page.getByLabel("给剪辑 Agent 发消息").waitFor({ timeout: 18000 });
			return;
		} catch (error) {
			if (attempt === 2) throw error;
		}
	}
}
async function submit(page, text) {
	await page.getByLabel("给剪辑 Agent 发消息").fill(text);
	await page.getByRole("button", { name: "发送消息" }).click();
}

async function send(page, text) {
	const replies = page.locator(
		'[data-role="assistant"]:not([data-state="running"])',
	);
	const index = await replies.count();
	await submit(page, text);
	await replies.nth(index).waitFor();
	return replies.nth(index).innerText();
}

// Stop the document before its second project transaction starts. No database
// entry is injected, removed or rolled back to manufacture a recovery state.
async function interruptBetweenProjects(page, context, firstDraftId) {
	const cdp = await context.newCDPSession(page);
	await cdp.send("Debugger.enable");
	await page.evaluate((draftId) => {
		let firstWriteRequested = false;
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (record, ...args) {
			if (this.name === "tasks" && record?.id === draftId)
				firstWriteRequested = true;
			return put.call(this, record, ...args);
		};
		const transaction = IDBDatabase.prototype.transaction;
		IDBDatabase.prototype.transaction = function (names, mode, options) {
			if (
				this.name === "opencut-ad-storyboards" &&
				mode === "readwrite" &&
				[names].flat().includes("projectQueues") &&
				firstWriteRequested
			) {
				debugger;
			}
			return transaction.call(this, names, mode, options);
		};
	}, firstDraftId);
	const paused = new Promise((resolve, reject) => {
		const timeout = setTimeout(
			() => reject(new Error("No checkpoint between the two project writes")),
			20_000,
		);
		cdp.once("Debugger.paused", () => {
			clearTimeout(timeout);
			resolve();
		});
	});
	await page.getByLabel("给剪辑 Agent 发消息").fill(input);
	const clicked = page.getByRole("button", { name: "发送消息" }).click();
	await Promise.race([paused, clicked.then(() => paused)]);
	await page.close();
	await clicked.catch((error) => {
		if (!/closed/i.test(error.message)) throw error;
	});
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	context.setDefaultTimeout(40_000);
	const commits = [];
	let recordChanges = false;
	// Observe completed writes on all project pages during the specified turn.
	await context.exposeBinding("recordQ06Commit", (_source, event) => {
		if (recordChanges) commits.push(event);
	});
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
		const originalPut = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (record, ...args) {
			const request = originalPut.call(this, record, ...args);
			if (
				this.transaction.db.name === "opencut-ad-storyboards" &&
				this.name === "tasks" &&
				record?.shots?.[1]
			) {
				const event = {
					projectId: record.projectId,
					draftId: record.id,
					revision: record.revision,
					subtitle: record.shots[1].subtitle,
				};
				this.transaction.addEventListener(
					"complete",
					() => window.recordQ06Commit(event),
					{ once: true },
				);
			}
			return request;
		};
	});
	let page = await context.newPage();
	await context.route("**/api/ad-library/**", (route) => {
		const url = new URL(route.request().url());
		const endpoint = url.pathname.split("/").at(-1);
		const scopedProduct = {
			...product,
			skus: [
				{ id: "test-sku-" + url.searchParams.get("projectId"), name: "标准款" },
			],
		};
		const fixtures = {
			catalog: { products: [scopedProduct], clips: [], coverage: [] },
			listProducts: [],
			listAssets: { assets: [] },
			getMediaProfile: {},
			find_clips: { queryStatus: "succeeded", matches: [] },
		};
		assert.ok(
			Object.hasOwn(fixtures, endpoint),
			"Unexpected media endpoint " + endpoint,
		);
		return route.fulfill({ json: fixtures[endpoint] });
	});
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	const scopes = [];
	const projectNames = ["A 项目", "B 项目"];
	if (["ambiguous", "cancel"].includes(scenario)) projectNames.push("A 项目");
	for (const name of projectNames) {
		const bar = page.getByRole("banner", { name: "项目栏" });
		if (scopes.length) {
			await bar.getByRole("button", { name: "新建项目", exact: true }).click();
			await page.waitForURL(
				(url) =>
					url.href !== scopes.at(-1).url && url.pathname.startsWith("/editor/"),
			);
		}
		await page.getByText("请开始对话", { exact: true }).waitFor();
		await bar.getByTitle("修改项目名称").click();
		const field = bar.getByRole("textbox", { name: "项目名称" });
		await field.fill(name);
		await field.press("Enter");
		await bar
			.getByRole("button", { name: "修改项目名称，当前为" + name })
			.waitFor();
		await page.getByLabel("对话引擎").selectOption("local");
		const draftReply = await send(
			page,
			"请按已有脚本起草验收厨房剪刀的广告分镜。\n0–2s 画面：剪辣椒；字幕：剪辣椒\n2–4s 画面：清洁刀片；字幕：旧字幕",
		);
		const focusReply = await send(page, "使用演示");
		const url = page.url();
		const projectId = new URL(url).pathname.split("/").at(-1);
		const drafts = (await readStore(page, "tasks")).filter(
			(draft) => draft.projectId === projectId,
		);
		assert.equal(
			drafts.length,
			1,
			name +
				" should have one saved draft. Replies: " +
				draftReply +
				" / " +
				focusReply,
		);
		assert.equal(drafts[0].shots[1].subtitle, "旧字幕");
		assert.equal(drafts[0].skuId, "test-sku-" + projectId);
		scopes.push({ name, url, projectId, draft: drafts[0] });
	}
	await openProject(page, scopes[0].url);
	await page
		.getByRole("button", { name: "查看分镜脚本", exact: true })
		.waitFor();
	await page.getByLabel("对话引擎").selectOption("local");
	console.log("Submitting", scenario, "to", scopes.length, "isolated projects");
	recordChanges = true;
	let interrupted;
	if (scenario === "resume") {
		await interruptBetweenProjects(page, context, scopes[0].draft.id);
		page = await context.newPage();
		await page.route("**/__q06_checkpoint", (route) =>
			route.fulfill({
				contentType: "text/html",
				body: "<title>Read-only checkpoint</title>",
			}),
		);
		await page.goto(origin + "/__q06_checkpoint");
		const entries = await readStore(page, "projectQueues");
		assert.equal(entries.length, 1);
		interrupted = entries[0];
		assert.deepEqual(
			interrupted.runs.map((run) => run.status),
			["applied", "queued"],
		);
		const checkpointDrafts = await readStore(page, "tasks");
		for (const [i, { draft }] of scopes.entries()) {
			const saved = checkpointDrafts.find((entry) => entry.id === draft.id);
			assert.equal(saved.revision, draft.revision + (i === 0 ? 1 : 0));
			assert.equal(saved.shots[1].subtitle, i === 0 ? subtitles[0] : "旧字幕");
		}
		await openProject(page, scopes[0].url);
		await page
			.locator('[data-role="assistant"][data-state="done"]')
			.filter({ hasText: "分镜版本" })
			.waitFor();
	} else {
		const reply = await send(page, input);
		console.log("Initial reply:", reply);
		if (["ambiguous", "cancel"].includes(scenario)) {
			const choices = [scopes[0], scopes[2]].map(({ name, projectId }) =>
				page.getByRole("button", {
					name: "选择项目 " + name + "（" + projectId + "）",
					exact: true,
				}),
			);
			for (const choice of choices) await choice.waitFor();
			const candidates = page.getByRole("button", { name: /^选择项目 / });
			assert.equal(await candidates.count(), choices.length);
			const unchanged = await readStore(page, "tasks");
			for (const [index, { draft }] of scopes.entries()) {
				const actual = unchanged.find((item) => item.id === draft.id);
				if (index === 1) assert.equal(actual.shots[1].subtitle, subtitles[1]);
				else assert.deepEqual(actual, draft);
			}
			if (scenario === "cancel")
				await page
					.getByRole("button", { name: "取消这个项目任务", exact: true })
					.click();
			else {
				await send(page, "帮我导出");
				assert.equal(
					await page.getByRole("button", { name: /^选择项目 / }).count(),
					0,
				);
				await page
					.getByRole("button", { name: "继续这项任务", exact: true })
					.click();
				await choices[1].click();
			}
		}
	}

	if (scenario === "cancel" || scenario === "missing") {
		const terminal = scenario === "cancel" ? "cancelled" : "failed";
		await page.waitForFunction(
			({ terminal }) =>
				new Promise((done) => {
					const r = indexedDB.open("opencut-ad-storyboards");
					r.onsuccess = () => {
						const db = r.result,
							q = db
								.transaction("projectQueues")
								.objectStore("projectQueues")
								.getAll();
						q.onsuccess = () => {
							db.close();
							done(
								q.result.some(
									(queue) =>
										queue.runs[0].status === terminal &&
										queue.runs[1].status === "applied",
								),
							);
						};
					};
				}),
			{ terminal },
		);
		const [queue] = await readStore(page, "projectQueues");
		assert.deepEqual(
			queue.runs.map((run) => run.status),
			[terminal, "applied"],
		);
		assert.equal(queue.runs[1].receipt.subtitle, "擦干收好");
		const saved = await readStore(page, "tasks");
		for (const [index, { draft }] of scopes.entries()) {
			const row = saved.find((item) => item.id === draft.id);
			if (index === 1) assert.equal(row.revision, draft.revision + 1);
			else assert.deepEqual(row, draft);
		}
		console.log(
			"PASS Q06",
			scenario,
			queue.runs.map((run) => ({
				status: run.status,
				project: run.projectName,
				error: run.error,
			})),
		);
	} else {
		const conversations = await readStore(
			page,
			"chats",
			"opencut-ad-conversations",
		);
		const sourceTurns = conversations.flatMap((chat) =>
			chat.messages
				.filter((message) => message.role === "user" && message.text === input)
				.map((message) => ({ conversationId: chat.id, messageId: message.id })),
		);
		assert.equal(
			sourceTurns.length,
			1,
			"one original user turn for both tasks",
		);
		const [source] = sourceTurns;
		let queue;
		const deadline = Date.now() + 15_000;
		do {
			const entries = await readStore(page, "projectQueues");
			queue = entries.find((item) => item.messageId === source.messageId);
			if (
				queue?.runs.every((run) => run.status === "applied") ||
				queue?.runs.some((run) => run.status === "failed")
			)
				break;
			await delay(100);
		} while (Date.now() < deadline);
		assert.ok(queue, "the original message must have a durable queue");
		assert.equal(queue.text, input);
		assert.equal(queue.conversationId, source.conversationId);
		assert.equal(queue.sourceProjectId, scopes[0].projectId);
		assert.deepEqual(
			queue.runs.map((run) => run.status),
			["applied", "applied"],
		);
		const runIds = queue.runs.map((run) => run.runId);
		assert.ok(runIds.every((id) => typeof id === "string" && id.length));
		assert.equal(new Set(runIds).size, order.length);
		const operations = queue.runs.map((run) => run.operationId);
		assert.ok(operations.every((id) => typeof id === "string" && id.length));
		assert.equal(new Set(operations).size, order.length);
		if (interrupted) {
			assert.equal(interrupted.messageId, source.messageId);
			assert.deepEqual(
				interrupted.runs.map((run) => run.runId),
				runIds,
			);
			assert.deepEqual(
				interrupted.runs[0],
				queue.runs[0],
				"first receipt and timestamps must survive resumption",
			);
		}
		assert.deepEqual(
			queue.runs.map((run) => run.ordinal),
			[1, 2],
		);
		for (const [index, run] of queue.runs.entries()) {
			const i = order[index];
			const { projectId, draft } = scopes[i];
			assert.equal(run.projectId, projectId);
			assert.equal(run.draftId, draft.id);
			assert.equal(run.expectedRevision, draft.revision);
			assert.equal(run.shotId, draft.shots[1].id);
			assert.ok(
				Number.isFinite(run.startedAt) && Number.isFinite(run.completedAt),
			);
			assert.ok(run.startedAt <= run.completedAt);
			assert.equal(run.receipt.projectId, projectId);
			assert.equal(run.receipt.draftId, draft.id);
			assert.equal(run.receipt.revision, draft.revision + 1);
			assert.equal(run.receipt.shotId, draft.shots[1].id);
			assert.equal(run.receipt.subtitle, subtitles[i]);
		}
		const executionOrder = scenario === "ambiguous" ? [1, 0] : [0, 1];
		assert.ok(
			queue.runs[executionOrder[0]].completedAt <=
				queue.runs[executionOrder[1]].startedAt,
		);
		const receipt = page
			.locator('[data-role="assistant"][data-state="done"]')
			.filter({ hasText: "分镜版本" })
			.last();
		await receipt.waitFor();
		const lines = (await receipt.innerText())
			.split("\n")
			.filter((line) => line.includes("分镜版本"));
		assert.equal(
			lines.length,
			order.length,
			"both operation receipts must be shown in chat",
		);
		for (const [index, i] of order.entries()) {
			assert.ok(
				lines[index].includes(scopes[i].name) &&
					lines[index].includes("「" + subtitles[i] + "」"),
			);
			assert.ok(
				lines[index].includes("分镜版本 " + queue.runs[index].receipt.revision),
			);
		}

		// Compare actual committed writes, including unexpected duplicate updates.
		// Browsers deliver the host binding asynchronously after IndexedDB completes.
		const wantedIds = executionOrder.map((i) => scopes[order[i]].draft.id);
		const committed = () =>
			commits.filter((event) =>
				scopes.some(
					({ draft }) =>
						event.draftId === draft.id && event.revision > draft.revision,
				),
			);
		const commitDeadline = Date.now() + 2000;
		while (committed().length < order.length && Date.now() < commitDeadline)
			await delay(20);

		for (const [i, { url, projectId, draft }] of scopes.entries()) {
			await page.goto(url, { waitUntil: "domcontentloaded" });
			await page
				.getByRole("button", { name: "查看分镜脚本", exact: true })
				.click();
			const table = page.getByRole("table", { name: "分镜脚本", exact: true });
			await table.getByText(subtitles[i], { exact: true }).waitFor();
			const saved = (await readStore(page, "tasks")).find(
				(item) => item.id === draft.id,
			);
			assert.equal(saved.projectId, projectId);
			assert.equal(saved.skuId, draft.skuId);
			assert.equal(saved.shots[1].skuId, draft.shots[1].skuId);
			assert.equal(saved.shots[1].id, draft.shots[1].id);
			assert.deepEqual(saved.shots[0], draft.shots[0]);
			assert.equal(saved.shots[1].subtitle, subtitles[i]);
			assert.equal(
				saved.revision,
				draft.revision + (order.includes(i) ? 1 : 0),
			);
		}
		assert.deepEqual(
			committed().map((event) => event.draftId),
			wantedIds,
			"each intended draft must be committed exactly once in named order",
		);
		const finalQueues = await readStore(page, "projectQueues");
		assert.equal(
			finalQueues.length,
			1,
			"no new queue on refresh or resumption",
		);
		assert.deepEqual(finalQueues[0], queue);
		console.log(
			JSON.stringify({
				scenario,
				input,
				source,
				runs: queue.runs,
				committed: committed(),
			}),
		);
		console.log("PASS Q06", scenario);
	}
} finally {
	await browser.close();
}
