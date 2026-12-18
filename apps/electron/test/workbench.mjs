// Real desktop smoke. The profile, imported video and exported file are disposable.
import { _electron as electron } from "playwright-core";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { binary } from "../src/server.cjs";

const here = resolve(import.meta.dirname, "..");
const profile = mkdtempSync(join(tmpdir(), "Clipping 测试-"));
const resources = join(here, ".stage/resources");
const sample = join(profile, "试剪.mp4");
const result = join(profile, "成片.mp4");
const executable = process.argv[2];
let app, bar;
async function start() {
	app = await electron.launch({
		executablePath: executable || createRequire(join(here, "tooling/package.json"))("electron"),
		args: ["--user-data-dir=" + profile, ...(executable ? [] : [here])],
		timeout: 30000,
	});
	bar = await app.firstWindow();
	app.context().setDefaultTimeout(20000);
	await app.evaluate(({ dialog }, filePath) => {
		dialog.showSaveDialog = async () => ({ filePath, canceled: false });
		dialog.showMessageBox = async (_window, opts) => {
			throw Error(opts.message + ": " + opts.detail);
		};
	}, result);
	if (executable) {
		// Exercise the packaged updater and its real GitHub provider offline.
		// Never hit the repository, download an installer or invoke the OS browser.
		await app.evaluate(({ session, shell }) => {
			const releases = "https://github.com/Hwh006/Clipping/releases";
			const mac = process.platform === "darwin";
			const feed = mac ? "latest-mac.yml" : "latest.yml";
			const file = mac ? "Clipping-99.0.0-mac-arm64.zip" : "Clipping-99.0.0-win-x64.exe";
			const routes = new Map([
				[
					releases + ".atom",
					'<feed><entry><title>Clipping</title><link href="' + releases + '/tag/v99.0.0"/></entry></feed>',
				],
				[releases + "/latest", JSON.stringify({ tag_name: "v99.0.0" })],
				[
					releases + "/download/v99.0.0/" + feed,
					JSON.stringify({
						version: "99.0.0",
						files: [{ url: file, sha512: "fixture" }],
					}),
				],
			]);
			globalThis.releaseRequests = [];
			session.fromPartition("electron-updater", { cache: false }).protocol.handle("https", ({ url }) => {
				const route = url.split("?")[0];
				globalThis.releaseRequests.push(route);
				return new Response(routes.get(route), { status: routes.has(route) ? 200 : 404 });
			});
			shell.openExternal = async (url) => {
				globalThis.releasePage = url;
			};
		});
	}
}
async function pageFor(fragment) {
	const context = app.context();
	for (let i = 0; i < 200; i++) {
		const page = context.pages().find((p) => p.url().includes(fragment));
		if (page) return page;
		await bar.waitForTimeout(100);
	}
	throw Error("Missing page " + fragment);
}
const button = (p, name) => p.getByRole("button", { name, exact: true });
const current = () => bar.locator(".active [role=tab] span");
const state = () => JSON.parse(readFileSync(join(profile, "tabs.json"), "utf8"));
try {
	execFileSync(binary(resources, "ffmpeg"), [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"testsrc2=s=640x360:r=30:d=1",
		"-f",
		"lavfi",
		"-i",
		"sine=duration=1",
		"-c:v",
		"libx264",
		"-c:a",
		"aac",
		sample,
	]);
	await start();
	const home = await pageFor("/projects");
	if (executable) {
		const update = bar.locator("#update");
		await update.click();
		await bar.getByText("发现新版 99.0.0", { exact: true }).waitFor();
		assert.equal((await app.evaluate(() => globalThis.releaseRequests)).length, 3);
		if ((await update.getAttribute("title")).includes("前往 GitHub")) {
			await update.click();
			await bar.waitForTimeout(100);
			assert.equal(
				await app.evaluate(() => globalThis.releasePage),
				"https://github.com/Hwh006/Clipping/releases/tag/v99.0.0",
			);
		}
		console.log("OK packaged GitHub update reminder");
	}
	await button(home, "创建第一个项目").click();
	const editor = await pageFor("/editor/");
	const id = editor.url().split("/").at(-1);
	await editor.locator("[aria-label^=修改项目名称]").click();
	await editor.locator("[data-project-name]").fill("试剪 A");
	await editor.locator("[data-project-name]").press("Enter");
	await bar.getByRole("tab", { name: "试剪 A" }).waitFor();
	console.log("OK create and rename");
	await editor.locator("input[type=file]").first().setInputFiles(sample);
	await editor.locator("select[name=category]").selectOption("操作演示");
	await button(editor, "确认导入").click();
	const add = editor.getByRole("button", { name: /将试剪.*添加到时间线/ }).first();
	await add.waitFor({ state: "attached" });
	await add.evaluate((b) => b.click());
	await editor.getByText("00:00:01:00", { exact: true }).first().waitFor();
	console.log("OK import media and edit");
	await editor.evaluate(() => {
		window.savedTestMarker = "project A";
	});
	await button(editor, "新建项目").click();
	await bar.locator(".tab:nth-child(2) span", { hasText: "新建项目" }).waitFor();
	const second = await pageFor("/editor/" + state().active);
	await button(second, "新建项目").click();
	await bar.locator(".tab:nth-child(3) span", { hasText: "新建项目 (2)" }).waitFor();
	const third = state().active;
	await bar.locator(".active").dragTo(bar.locator(".tab").first(), { targetPosition: { x: 8, y: 10 } });
	await bar.locator(".tab:first-child.active").waitFor();
	assert.equal(state().list[0].id, third);
	await bar.locator(".active .close").click();
	await bar.locator(".active span", { hasText: "试剪 A" }).waitFor();
	console.log("OK same-name projects and drag to reorder");
	await bar.getByRole("tab", { name: "试剪 A" }).click();
	assert.equal(await editor.evaluate(() => window.savedTestMarker), "project A");
	// Simulate a pending task and decline the native confirmation.
	await app.evaluate(({ dialog }) => {
		dialog.showMessageBox = async (_owner, options) => {
			if (!options.message.includes("中断")) throw Error(options.message);
			globalThis.warnedAboutTask = true;
			return { response: 0 };
		};
	});
	await editor.evaluate(() => window.clippingDesktop.status({ title: "试剪 A", working: true }));
	await bar.getByText("AI 处理中").waitFor();
	await bar.locator(".active .close").click();
	for (let i = 0; i < 20 && !(await app.evaluate(() => globalThis.warnedAboutTask)); i++)
		await bar.waitForTimeout(50);
	assert.ok(await app.evaluate(() => globalThis.warnedAboutTask));
	assert.equal(state().active, id);
	await editor.evaluate(() => window.clippingDesktop.status({ title: "试剪 A" }));
	console.log("OK busy tab close cancelled");
	await bar.locator("#home").click();
	await home.locator('a[href="/editor/' + id + '"]').click();
	await bar.locator(".active span", { hasText: "试剪 A" }).waitFor();
	assert.equal(await bar.locator(".tab").count(), 2);
	await bar.locator(".active .close").click();
	await bar.locator(".active span", { hasText: "新建项目" }).waitFor();
	assert.equal(await bar.locator(".tab").count(), 1);
	await bar.evaluate(() => window.bar.act("reopen"));
	await bar.locator(".active span", { hasText: "试剪 A" }).waitFor();
	assert.equal(state().active, id);
	console.log("OK two projects, switching, deduplication, close and reopen");
	await app.close();
	await start();
	const restored = await pageFor("/editor/" + id);
	await restored.getByText("00:00:01:00", { exact: true }).first().waitFor();
	assert.equal(await bar.locator(".tab").count(), 2);
	assert.equal(await current().innerText(), "试剪 A");
	console.log("OK session and timeline restored");
	await button(restored, "导出").first().click();
	await restored.getByText("导出项目", { exact: true }).first().waitFor();
	await button(restored, "导出").last().click();
	for (let i = 0; i < 300 && !existsSync(result); i++) await bar.waitForTimeout(200);
	const probe = JSON.parse(
		execFileSync(
			binary(resources, "ffprobe"),
			["-v", "error", "-show_entries", "stream=codec_name,duration", "-of", "json", result],
			{ encoding: "utf8" },
		),
	);
	assert.deepEqual(
		probe.streams.map((s) => s.codec_name),
		["h264", "aac"],
	);
	const decode = (args) =>
		execFileSync(binary(resources, "ffmpeg"), ["-v", "error", "-i", result, ...args, "-"]);
	const picture = decode(["-frames:v", "1", "-vf", "scale=32:18", "-pix_fmt", "gray", "-f", "rawvideo"]);
	assert.ok(Math.max(...picture) - Math.min(...picture) > 70, "Missing picture");
	const sound = decode(["-vn", "-ac", "1", "-f", "s16le"]);
	assert.ok(
		sound.some((v) => v !== 0),
		"Silent audio",
	);
	console.log("OK exported MP4", probe.streams);
} catch (error) {
	for (const p of app?.context()?.pages() ?? []) {
		console.error(
			p.url(),
			await p
				.locator("body")
				.innerText({ timeout: 1000 })
				.catch(() => ""),
		);
	}
	throw error;
} finally {
	await app?.close();
	await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
