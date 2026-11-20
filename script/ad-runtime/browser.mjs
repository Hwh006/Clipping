import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

export async function withRuntimeBrowser(test) {
	const root = fileURLToPath(new URL("../../", import.meta.url));
	const toolkit =
		process.env.OPENCUT_AD_TOOLKIT ?? resolve(root, "../OpenFilm-Ads");
	const { chromium } = createRequire(
		resolve(toolkit, "packages/openfilm/package.json"),
	)("playwright-core");
	const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3101";
	const dir = await mkdtemp(join(tmpdir(), "opencut-runtime-check-"));
	let browser;
	try {
		const outfile = join(dir, "runtime.js");
		execFileSync(
			"bun",
			[
				"build",
				"script/ad-runtime/browser-entry.ts",
				"--target=browser",
				"--format=esm",
				"--outfile=" + outfile,
			],
			{ cwd: root },
		);
		const js = await readFile(outfile, "utf8");
		browser = await chromium.launch({ channel: "chrome", headless: true });
		const ctx = await browser.newContext();
		await ctx.route("**/__runtime_test.mjs", (r) =>
			r.fulfill({ contentType: "application/javascript", body: js }),
		);
		await ctx.route("**/__runtime_test", (r) =>
			r.fulfill({
				contentType: "text/html",
				body: "<!doctype html><title>Runtime acceptance</title>",
			}),
		);
		const page = await ctx.newPage();
		await page.goto(origin + "/__runtime_test");
		return await test(page, ctx);
	} finally {
		await browser?.close();
		await rm(dir, { recursive: true, force: true });
	}
}
