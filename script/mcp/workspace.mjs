import { homedir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function workspace(bridge, { mode, origin, profile, channel }) {
	const hint = "请在本机浏览器打开 " + origin + "/projects 或对应工程并保持页面可见，等待自动连接后再调用 connection_info。";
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
			if (location.origin === origin && window === top) {
				sessionStorage.setItem("opencut.mcp.managed", "1");
				sessionStorage.setItem("opencut.mcp", code);
			}
		}, { origin, code: bridge.code });
		try {
			await page.goto(origin + "/projects", { waitUntil: "domcontentloaded", timeout: 90_000 });
			await ready();
		} catch (error) {
			await context.close();
			throw new Error("无法连接 OpenCut，请确认 Web 服务已启动于 " + origin + "。" + error.message);
		}
	}
	async function ready(projectId, signal, timeout = 60_000) {
		const deadline = Date.now() + timeout;
		while (!bridge.target || (projectId && (bridge.target.projectId !== projectId || !bridge.target.chatId))) {
			if (closed || Date.now() >= deadline) {
				if (mode === "editor" && !projectId) return;
				throw new Error("工作台未就绪，请用 connection_info 核对当前连接。");
			}
			await delay(100, undefined, { signal });
		}
		return bridge.target;
	}
	return {
		hint,
		async ensure(signal, statusOnly = false) {
			if (bridge.target) return;
			if (mode === "editor") {
				const target = await ready(undefined, signal, statusOnly ? 2_500 : 10_000);
				if (!target && !statusOnly) throw new Error(hint);
			} else {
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
