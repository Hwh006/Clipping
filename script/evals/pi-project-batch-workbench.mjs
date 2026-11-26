// Fixed intent from one message, with real projects, project creation receipts, and chat persistence.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
page.on("pageerror", (error) => console.error(error));
const first = "先在甲样片项目制作一条广告";
const second = "查询乙样片项目的当前场景";
const grouped = first + "；然后" + second;
const settings = { provider: "codex", revision: "fixture", chatModel: "fixture", mediaModel: "fixture", deepseekSource: null };
let recognized = 0;
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await page.route("**/api/ai-settings", (route) => route.fulfill({ json:
	route.request().method() === "POST" && route.request().postDataJSON().action === "operation" ? { token: "fixture" } : settings,
}));
await page.route("**/api/ad-runtime/pi", (route) => {
	assert.equal(route.request().method(), "GET");
	return route.fulfill({ json: { enabled: false } });
});
await page.route("**/api/ad-runtime/semantic", (route) => {
	assert.equal(route.request().method(), "GET", "A lacks an adopted copy and must never start preparing it.");
	return route.fulfill({ json: { newTasksEnabled: true } });
});
await page.route("**/api/ad-runtime/intent", (route) => {
	assert.equal(route.request().postDataJSON().current_message, grouped);
	recognized++;
	return route.fulfill({ json: {
		status: "recognized",
		// Deliberately reversed. Registration follows original user order.
		intents: [{ intent: "fallback", user_request: second }, { intent: "script_generate", user_request: first }],
		clarification_question: null,
	} });
});
await page.route("**/api/ad-library/**", (route) => {
	const name = new URL(route.request().url()).pathname.split("/").at(-1);
	return route.fulfill({ json: name === "catalog" ? { products: [], clips: [] } : name === "listProducts" ? [] : { assets: [] } });
});
const field = page.getByLabel("给剪辑 Agent 发消息");
async function create(name) {
	const before = page.url();
	await field.waitFor({ state: "visible", timeout: 90_000 });
	await field.fill(`新建「${name}」`, { timeout: 90_000 });
	await field.press("Enter");
	await page.waitForURL((url) => url.href !== before && url.pathname.startsWith("/editor/"));
	await page.getByText(`已创建项目「${name}」。`).waitFor();
	return new URL(page.url()).pathname.split("/").at(-1);
}
try {
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const a = await create("甲样片");
	const b = await create("乙样片");
	assert.notEqual(a, b);
	await field.fill(grouped);
	await field.press("Enter");
	const row = page.locator('[data-role="assistant"]');
	await row.last().filter({ hasText: /乙样片.*当前场景/ }).waitFor();
	const replies = await row.allInnerTexts();
	const waiting = replies.findIndex((text) => text.includes("请提供准备采用的原文"));
	const checked = replies.findIndex((text) => /乙样片.*当前场景/.test(text));
	assert.ok(waiting >= 0 && checked > waiting, JSON.stringify(replies));
	assert.equal(recognized, 1);
	assert.equal(await page.getByRole("button", { name: "查看视频 V1" }).count(), 0);
	await page.reload({ waitUntil: "domcontentloaded" });
	await row.last().filter({ hasText: /乙样片.*当前场景/ }).waitFor();
	assert.equal(recognized, 1);
	console.log(JSON.stringify({ a, b, waiting, checked, recognized, projectOnReload: new URL(page.url()).pathname }));
} catch (error) {
	console.error(await page.locator("body").innerText().catch(() => ""));
	throw error;
} finally {
	await browser.close();
}
