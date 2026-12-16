// node script/evals/model-picker-workbench.mjs [--screenshots]
// Run against a local workbench. The isolated browser uses in-memory settings only.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const origin = new URL(process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101");
assert.ok(["localhost", "127.0.0.1"].includes(origin.hostname));
const screenshots = process.argv.includes("--screenshots")
	? await mkdtemp(join(tmpdir(), "opencut-model-picker-")) : null;
const codexModels = [
	{ id: "gpt-6.3-astra", label: "6.3 Astra", efforts: ["default", "low", "medium", "high", "xhigh", "max"] },
	{ id: "gpt-6.2-sol", label: "6.2 Sol", efforts: ["default", "low", "medium", "high"] },
	{ id: "gpt-5.6-terra", label: "5.6 Terra", efforts: ["default"], bundled: true },
];
const efforts = { codex: "default", deepseek: "off" };
let codexModel = codexModels[1].id;
// Existing profiles inherit the initial chat model once, then save each independently.
let codexMediaModel = codexModel;
let provider = "codex";
let deepseekSource = "saved";
const changes = [];
const failures = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage({
		serviceWorkers: "block", viewport: { width: 1100, height: 720 }, colorScheme: "dark",
	});
	page.on("pageerror", error => failures.push(error.message));
	await page.routeWebSocket(/\/_next\/[^?]*hmr/, () => {});
	await page.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	await page.route("**/*", async route => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin.origin) return route.abort();
		if (url.pathname === "/api/mcp/editor") return route.fulfill({ status: 204 });
		if (url.pathname === "/api/ai-settings") {
			if (request.method() === "POST") {
				const body = request.postDataJSON();
				if (body.action !== "save" || body.revision !== String(changes.length)) {
					failures.push("Unexpected settings action or stale revision");
					return route.fulfill({ status: 409, json: { error: "设置版本不匹配" } });
				}
				changes.push(body);
				provider = body.provider ?? provider;
				codexModel = body.codexModel ?? codexModel;
				codexMediaModel = body.mediaModel ?? codexMediaModel;
				efforts[provider] = body.reasoningEffort ?? efforts[provider];
			}
			const chatModel = provider === "codex" ? codexModel : "deepseek-flash";
			return route.fulfill({ json: {
				provider, revision: String(changes.length), chatModel, mediaModel: provider === "codex" ? codexMediaModel : chatModel,
				codexModels, reasoningEffort: efforts[provider], deepseekSource,
				defaultVoice: null, dashscopeRegion: "beijing", dashscopeSource: null,
			} });
		}
		if (request.method() !== "GET") {
			failures.push("Unexpected write to " + url.pathname);
			return route.abort();
		}
		if (url.pathname === "/api/ad-library/catalog") return route.fulfill({ json: { products: [], clips: [] } });
		if (url.pathname.startsWith("/api/")) return route.abort();
		return route.continue();
	});

	const trigger = page.getByRole("button", { name: "AI 服务", exact: true });
	const model = page.getByRole("menuitem", { name: /^模型/ });
	const strength = page.getByRole("menuitem", { name: /^思考强度/ });
	const settings = page.getByRole("dialog", { name: "设置 · AI 服务" });
	const chat = settings.getByRole("combobox", { name: "对话模型", exact: true });
	const media = settings.getByRole("combobox", { name: "素材模型", exact: true });
	const openSettings = async (chatId, mediaId) => {
		await trigger.click();
		await page.getByRole("menuitem", { name: "AI 服务设置" }).click();
		assert.equal(await chat.inputValue(), chatId);
		assert.equal(await media.inputValue(), mediaId);
	};
	const closeSettings = async () => {
		await settings.locator("form").getByRole("button", { name: "关闭", exact: true }).click();
		await settings.waitFor({ state: "hidden" });
	};
	const assertSaved = (count, field, value) => {
		assert.equal(changes.length, count + 1);
		assert.deepEqual(changes.at(-1), { action: "save", revision: String(count), [field]: value });
	};
	const changeSetting = async (select, field, value) => {
		const count = changes.length;
		await Promise.all([
			page.waitForResponse(res => res.url().endsWith("/api/ai-settings") && res.request().method() === "POST"),
			select.selectOption(value),
		]);
		await select.and(page.locator("select:enabled")).waitFor();
		assertSaved(count, field, value);
		assert.equal(await select.inputValue(), value);
	};
	const modelIds = select => select.locator("option").evaluateAll(rows => rows.map(row => row.value));
	const option = name => page.getByRole("menuitemradio", { name, exact: true });
	const selected = async name => {
		const row = option(name);
		await row.waitFor();
		assert.equal(await row.getAttribute("aria-checked"), "true", name);
	};
	const choose = async (name, field, value) => {
		const count = changes.length;
		await option(name).click();
		await page.locator('[aria-label="AI 服务"][aria-expanded="false"]:enabled').waitFor();
		assertSaved(count, field, value);
	};
	const capture = async name => {
		if (screenshots) await page.screenshot({ path: join(screenshots, name + ".png"), animations: "disabled" });
	};

	await page.goto(new URL("/projects/chat", origin).href, { waitUntil: "domcontentloaded" });
	const draft = page.getByLabel("给剪辑 Agent 发消息");
	await draft.fill("一条尚未发送的消息");
	await openSettings("gpt-6.2-sol", "gpt-6.2-sol");
	for (const select of [chat, media]) {
		assert.deepEqual(await modelIds(select), codexModels.map(item => item.id));
		assert.ok(await select.isEnabled());
	}
	await closeSettings();
	await trigger.click();
	await selected("Codex");
	await model.hover();
	await selected("6.2 Sol");
	await page.getByText("CLI 内置", { exact: true }).waitFor();
	await capture("codex-models");
	await choose("6.3 Astra", "codexModel", "gpt-6.3-astra");
	assert.match(await trigger.innerText(), /6\.3 Astra/);

	// Each settings change takes effect immediately without a second save or a reload.
	await openSettings("gpt-6.3-astra", "gpt-6.2-sol");
	const behindDialog = page.getByRole("button", { name: "AI 服务", exact: true, includeHidden: true });
	await changeSetting(media, "mediaModel", "gpt-5.6-terra");
	assert.equal(await chat.inputValue(), "gpt-6.3-astra");
	assert.match(await behindDialog.innerText(), /6\.3 Astra/);
	await changeSetting(chat, "codexModel", "gpt-6.2-sol");
	assert.equal(await media.inputValue(), "gpt-5.6-terra");
	assert.match(await behindDialog.innerText(), /6\.2 Sol/);
	await capture("codex-settings");
	await closeSettings();
	assert.match(await trigger.innerText(), /6\.2 Sol/);
	await trigger.click();
	await model.hover();
	await selected("6.2 Sol");
	await choose("6.3 Astra", "codexModel", "gpt-6.3-astra");
	await trigger.click();
	await strength.hover();
	await selected("默认");
	await capture("codex-efforts");
	await choose("高", "reasoningEffort", "high");

	await trigger.click();
	await choose("DeepSeek", "provider", "deepseek");
	await trigger.locator('img[src="/logos/others/deepseek.svg"]').evaluate(img => img.decode());
	await openSettings("deepseek-flash", "deepseek-flash");
	for (const select of [chat, media]) {
		assert.deepEqual(await modelIds(select), ["deepseek-flash"]);
		assert.ok(await select.isDisabled());
	}
	await capture("deepseek-settings");
	await closeSettings();
	await trigger.click();
	await selected("DeepSeek");
	assert.equal(await model.count(), 0);
	await strength.hover();
	await option("低").waitFor();
	await capture("deepseek-efforts");
	await choose("低", "reasoningEffort", "low");
	await trigger.click();
	await choose("Codex", "provider", "codex");
	assert.equal(await draft.inputValue(), "一条尚未发送的消息");

	// Simulate reopening after the DeepSeek credential has been removed.
	deepseekSource = null;
	await page.setViewportSize({ width: 392, height: 720 });
	await page.reload({ waitUntil: "domcontentloaded" });
	await openSettings("gpt-6.3-astra", "gpt-5.6-terra");
	await capture("narrow-settings");
	await closeSettings();
	await trigger.click();
	await selected("Codex");
	await model.hover();
	await selected("6.3 Astra");
	await capture("narrow-models");
	const bounds = await option("6.3 Astra").boundingBox();
	assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 392, "Narrow model submenu is clipped");
	await strength.click();
	await selected("高");
	await page.getByRole("menuitemradio", { name: /DeepSeek/ }).click();
	await page.getByRole("dialog").getByLabel("DeepSeek API 密钥").waitFor();
	assert.equal(changes.length, 8);
	assert.equal(provider, "codex");
	assert.deepEqual(failures, []);
	console.log("Model picker, independent chat and media settings, provider-specific effort, reload, draft and missing-key checks passed.");
	if (screenshots) console.log("Screenshots", screenshots);
} finally {
	await browser.close();
}
