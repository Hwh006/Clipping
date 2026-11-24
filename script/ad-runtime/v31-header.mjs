import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const output = new URL("../../docs/v3.1/evidence/", import.meta.url);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	await page.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const settings = { provider: "codex", revision: "qa-r1", deepseekSource: null, chatModel: "fixture-chat", mediaModel: "fixture-vision" };
	let validationAttempts = 0;
	await page.route("**/api/ai-settings", async (route) => {
		if (route.request().method() === "GET") return route.fulfill({ json: settings });
		const request = route.request().postDataJSON();
		if (request.action === "save") {
			assert.equal(request.deepseekKey, "invalid-test-input");
			validationAttempts++;
			return route.fulfill({ status: 400, json: { error: "验收密钥验证失败" } });
		}
		return route.fulfill({ json: { login: "ready" } });
	});
	await page.goto(new URL("/projects", process.env.OPENCUT_AD_ORIGIN || "http://127.0.0.1:3111").href, { waitUntil: "domcontentloaded", timeout: 100000 });
	await page.getByRole("button", { name: "创建第一个项目" }).click({ timeout: 100000 });
	const bar = page.getByRole("banner", { name: "项目栏" });
	const project = bar.getByTitle("修改项目名称");
	const render = bar.getByRole("button", { name: "导出", exact: true });
	const style = element => ({ height: element.getBoundingClientRect().height, size: getComputedStyle(element).fontSize,
		background: getComputedStyle(element).backgroundColor, image: getComputedStyle(element).backgroundImage });
	const sizes = { project: await project.evaluate(style), export: await render.evaluate(style) };
	assert.equal(sizes.project.height, 32);
	assert.equal(sizes.export.height, 32);
	assert.equal(sizes.project.size, sizes.export.size);
	assert.equal(sizes.export.image, "none");
	assert.equal(sizes.export.background, "rgb(37, 103, 236)");
	await project.click();
	await bar.getByRole("textbox", { name: "项目名称" }).fill("V3.1 验收");
	await bar.getByRole("textbox", { name: "项目名称" }).press("Enter");
	await bar.getByRole("button", { name: "修改项目名称，当前为V3.1 验收" }).waitFor();
	await render.click();
	await page.getByText("导出项目", { exact: true }).waitFor();
	await page.keyboard.press("Escape");
	await bar.getByRole("button", { name: "更多操作" }).click();
	assert.equal(await page.getByRole("menuitem", { name: /Discord/ }).count(), 0);
	await page.getByRole("menuitem", { name: "快捷键" }).waitFor();
	await mkdir(output, { recursive: true });
	await page.screenshot({ path: fileURLToPath(new URL("T06-header.png", output)) });
	await page.getByRole("menuitem", { name: "设置" }).click();
	await page.getByRole("heading", { name: "设置 · AI 服务" }).waitFor();
	await page.getByRole("button", { name: "关闭", exact: true }).first().click();
	const service = page.getByLabel("AI 服务", { exact: true });
	await service.selectOption("deepseek");
	const dialog = page.getByRole("dialog", { name: "设置 · AI 服务" });
	await dialog.waitFor();
	assert.equal(await dialog.getByLabel("当前 AI 服务").inputValue(), "codex");
	await dialog.getByLabel("DeepSeek API 密钥").fill("invalid-test-input");
	await dialog.getByRole("button", { name: "保存并切换" }).click();
	await dialog.getByRole("alert").getByText("验收密钥验证失败").waitFor();
	await dialog.getByRole("button", { name: "关闭", exact: true }).first().click();
	assert.equal(await service.inputValue(), "codex");
	assert.equal(validationAttempts, 1);
	await service.selectOption("deepseek");
	await dialog.getByLabel("DeepSeek API 密钥").fill("cancel-before-save");
	await dialog.getByRole("button", { name: "关闭", exact: true }).first().click();
	assert.equal(validationAttempts, 1);
	assert.equal(await service.inputValue(), "codex");
	const result = { ...sizes, rename: true, exportPanel: true, settingsDialog: true, discordItems: 0,
		deepseekWithoutCredential: "opens settings", failedValidationAndCancel: "previous provider retained", validationAttempts };
	await writeFile(new URL("T06-settings.json", output), JSON.stringify(result, null, 2) + "\n");
	console.log(JSON.stringify(result));
} finally {
	await browser.close();
}
