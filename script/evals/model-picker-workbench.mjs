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
				efforts[provider] = body.reasoningEffort ?? efforts[provider];
			}
			const chatModel = provider === "codex" ? codexModel : "deepseek-flash";
			return route.fulfill({ json: {
				provider, revision: String(changes.length), chatModel, mediaModel: chatModel,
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
		assert.equal(changes.length, count + 1);
		assert.equal(changes.at(-1)[field], value);
	};
	const capture = async name => {
		if (screenshots) await page.screenshot({ path: join(screenshots, name + ".png"), animations: "disabled" });
	};

	await page.goto(new URL("/projects/chat", origin).href, { waitUntil: "domcontentloaded" });
	const draft = page.getByLabel("给剪辑 Agent 发消息");
	await draft.fill("一条尚未发送的消息");
	await trigger.click();
	await selected("Codex");
	await model.hover();
	await selected("6.2 Sol");
	await page.getByText("CLI 内置", { exact: true }).waitFor();
	await capture("codex-models");
	await choose("6.3 Astra", "codexModel", "gpt-6.3-astra");
	assert.match(await trigger.innerText(), /6\.3 Astra/);
	await trigger.click();
	await strength.hover();
	await selected("默认");
	await capture("codex-efforts");
	await choose("高", "reasoningEffort", "high");

	await trigger.click();
	await choose("DeepSeek", "provider", "deepseek");
	await trigger.locator('img[src="/logos/others/deepseek.svg"]').evaluate(img => img.decode());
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
	assert.equal(changes.length, 5);
	assert.equal(provider, "codex");
	assert.deepEqual(failures, []);
	console.log("Model picker, provider-specific effort, reload, draft and missing-key checks passed.");
	if (screenshots) console.log("Screenshots", screenshots);
} finally {
	await browser.close();
}
