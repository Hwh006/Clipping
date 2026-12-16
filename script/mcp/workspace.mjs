import { homedir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function workspace(bridge, { mode, origin, profile, channel }) {
	let browser;
	let launching;
	let closed = false;
	async function start() {
		const { chromium } = await import("playwright-core");
		const context = await chromium.launchPersistentContext(
			resolve(profile || resolve(homedir(), ".opencut", "mcp-chrome")),
			{ channel: channel || "chrome", headless: mode === "headless" },
		);
		if (closed) return context.close();
		browser = context;
		context.on("close", () => { browser = undefined; });
		const page = context.pages()[0] || await context.newPage();
		await page.addInitScript(({ origin, code }) => {
			if (location.origin === origin && window === top)
				sessionStorage.setItem("opencut.mcp", code);
		}, { origin, code: bridge.code });
		try {
			await page.goto(origin + "/projects", { waitUntil: "domcontentloaded", timeout: 90_000 });
			await ready();
		} catch (error) {
			await context.close();
			throw new Error("无法连接 OpenCut，请确认 Web 服务已启动于 " + origin + "。" + error.message);
		}
	}
	async function ready(projectId, signal) {
		const deadline = Date.now() + 60_000;
		while (!bridge.target || (projectId && (bridge.target.projectId !== projectId || !bridge.target.chatId))) {
			if (closed || Date.now() > deadline) throw new Error("工作台未就绪，请用 connection_info 核对当前连接。");
			await delay(100, undefined, { signal });
		}
		return bridge.target;
	}
	return {
		async ensure() {
			if (mode !== "editor" && !bridge.target) {
				if (!launching && !browser) launching = start().finally(() => { launching = undefined; });
				await (launching || ready());
			}
		},
		ready,
		async close() {
			closed = true;
			bridge.close();
			await browser?.close();
		},
	};
}
