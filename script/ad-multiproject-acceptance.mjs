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
	skus: [{ id: "test-sku", name: "标准款" }],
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
const scenario = process.argv[2] ?? "a-b";
assert.ok(Object.hasOwn(cases, scenario), "Choose a-b, b-a or shared");
const { input, subtitles, order } = cases[scenario];

async function readDrafts(page) {
	return page.evaluate(
		() =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open("opencut-ad-storyboards");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction("tasks");
					const request = tx.objectStore("tasks").getAll();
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
	);
}

async function send(page, text) {
	const replies = page.locator(
		'[data-role="assistant"]:not([data-state="running"])',
	);
	const index = await replies.count();
	await page.getByLabel("给剪辑 Agent 发消息").fill(text);
	await page.getByRole("button", { name: "发送消息" }).click();
	await replies.nth(index).waitFor();
	return replies.nth(index).innerText();
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	context.setDefaultTimeout(15_000);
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
	const page = await context.newPage();
	await page.route("**/api/ad-library/**", (route) => {
		const endpoint = new URL(route.request().url()).pathname.split("/").at(-1);
		const fixtures = {
			catalog: { products: [product], clips: [], coverage: [] },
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
	for (const name of ["A 项目", "B 项目"]) {
		const bar = page.getByRole("banner", { name: "项目栏" });
		if (scopes.length) {
			await bar.getByRole("button", { name: "新建项目", exact: true }).click();
			await page.waitForURL(
				(url) =>
					url.href !== scopes[0].url && url.pathname.startsWith("/editor/"),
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
		await send(
			page,
			"请按已有脚本起草验收厨房剪刀的广告分镜。\n0–2s 画面：剪辣椒；字幕：剪辣椒\n2–4s 画面：清洁刀片；字幕：旧字幕",
		);
		await send(page, "使用演示");
		const url = page.url();
		const projectId = new URL(url).pathname.split("/").at(-1);
		const drafts = (await readDrafts(page)).filter(
			(draft) => draft.projectId === projectId,
		);
		assert.equal(drafts.length, 1, name + " should have one saved draft");
		assert.equal(drafts[0].shots[1].subtitle, "旧字幕");
		scopes.push({ name, url, projectId, draft: drafts[0] });
	}
	await page.goto(scopes[0].url, { waitUntil: "domcontentloaded" });
	await page
		.getByRole("button", { name: "查看分镜脚本", exact: true })
		.waitFor();
	await page.getByLabel("对话引擎").selectOption("local");
	console.log("Prepared two saved drafts. Submitting:", input);
	recordChanges = true;
	const reply = await send(page, input);
	function results(stored) {
		return scopes.map(({ name, draft }) => {
			const after = stored.find((item) => item.id === draft.id);
			assert.ok(after, name + " original draft must remain accessible");
			return {
				name,
				id: after.id,
				projectId: after.projectId,
				revision: after.revision,
				shotId: after.shots[1]?.id,
				firstSubtitle: after.shots[0]?.subtitle,
				subtitle: after.shots[1]?.subtitle,
			};
		});
	}
	// Dispatch can acknowledge the chat message before the second task persists.
	// A terminal unsupported reply already gives a conclusive failure.
	let after = results(await readDrafts(page));
	function committedDraftOrder() {
		const applied = commits.filter((event) =>
			scopes.some(
				({ projectId, draft }, index) =>
					event.projectId === projectId &&
					event.draftId === draft.id &&
					event.revision > draft.revision &&
					event.subtitle === subtitles[index],
			),
		);
		return [...new Set(applied.map((event) => event.draftId))];
	}
	if (!reply.includes("尚未接入多项目顺序执行")) {
		const deadline = Date.now() + 30_000;
		while (
			(!after.every((item, index) => item.subtitle === subtitles[index]) ||
				committedDraftOrder().length < scopes.length) &&
			Date.now() < deadline
		) {
			await delay(100);
			after = results(await readDrafts(page));
		}
	}
	console.log(
		JSON.stringify({
			input,
			reply,
			before: scopes.map(({ name, draft }) => ({
				name,
				revision: draft.revision,
			})),
			after,
			committedOrder: commits,
		}),
	);
	for (const [i, scope] of scopes.entries()) {
		assert.equal(after[i].projectId, scope.projectId);
		assert.equal(after[i].shotId, scope.draft.shots[1].id);
		assert.equal(after[i].firstSubtitle, scope.draft.shots[0].subtitle);
		assert.equal(
			after[i].subtitle,
			subtitles[i],
			"Q06: " + scope.name + " second shot must change",
		);
		assert.ok(after[i].revision > scope.draft.revision);
	}
	assert.deepEqual(
		committedDraftOrder(),
		order.map((index) => scopes[index].draft.id),
		"Q06: the first committed changes must follow the named project order",
	);
	// This uses the current storyboard persistence contract. When the run store
	// is implemented, also check its two distinct run IDs and recovery in T04.
	console.log("PASS Q06 two-project draft results and durable commit order");
} finally {
	await browser.close();
}
