// Run after bun run build:web. An optional first argument selects another built checkout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const build = resolve(process.argv[2] ?? checkout);
const web = join(build, "apps/web");
const toolkit = resolve(checkout, "../OpenFilm-Ads");
const sample = join(build, "verification/ad-workbench/kitchen-scissors.mp4");
const next = createRequire(join(web, "package.json")).resolve(
	"next/dist/bin/next",
);
const { chromium } = createRequire(
	join(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
const { initializeHome } = await import(
	pathToFileURL(join(build, "script/ad-library/seed.mjs"))
);
await Promise.all([access(join(web, ".next/BUILD_ID")), access(sample)]);

const scratch = await mkdtemp(join(tmpdir(), "opencut-production-smoke-"));
const home = join(scratch, "library");
const fixture = join(scratch, "empty-fixture");
let server, serverExited, browser, cleaning;

function cleanup() {
	return (cleaning ??= (async () => {
		try {
			await browser?.close();
		} finally {
			if (server && server.exitCode === null && server.signalCode === null) {
				server.kill("SIGTERM");
				const force = setTimeout(() => server.kill("SIGKILL"), 5000);
				try {
					await serverExited;
				} finally {
					clearTimeout(force);
				}
			}
			await rm(scratch, { recursive: true, force: true });
		}
	})());
}
for (const [signal, code] of [
	["SIGINT", 130],
	["SIGTERM", 143],
])
	process.once(signal, () => {
		void cleanup().finally(() => process.exit(code));
	});

try {
	await mkdir(fixture);
	await initializeHome(home, fixture, false);
	// Port zero lets the OS reserve a fresh loopback port for this server.
	server = spawn(
		process.execPath,
		[next, "start", "--hostname", "127.0.0.1", "--port", "0"],
		{
			cwd: web,
			env: {
				...process.env,
				NODE_ENV: "production",
				NEXT_TELEMETRY_DISABLED: "1",
				OPENCUT_AD_HOME: home,
				OPENCUT_AD_FIXTURE: fixture,
				OPENCUT_AD_TOOLKIT: toolkit,
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	serverExited = new Promise((done) => server.once("close", done));
	let timer;
	const origin = await new Promise((ready, fail) => {
		timer = setTimeout(
			() =>
				fail(
					new Error("Next did not announce a local address within 30 seconds"),
				),
			30_000,
		);
		let output = "";
		function read(chunk) {
			output = (output + chunk.toString()).slice(-4000);
			const match = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output);
			if (match) ready(match[1]);
		}
		server.stdout.on("data", read);
		server.stderr.on("data", read);
		server.once("error", fail);
		serverExited.then((code) =>
			fail(new Error("Next exited (" + code + "): " + output)),
		);
	}).finally(() => clearTimeout(timer));

	browser = await chromium.launch({ channel: "chrome", headless: true });
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const errors = [];
	const page = await context.newPage();
	page.on("pageerror", (error) => errors.push(error.message));
	const health = await context.request.get(origin + "/api/health");
	assert.equal(health.status(), 200);
	assert.equal(await health.text(), "OK");
	const projects = await page.goto(origin + "/projects");
	assert.equal(projects.status(), 200);
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	await page.getByRole("banner", { name: "项目栏" }).waitFor();
	await page.getByText("请开始对话", { exact: true }).waitFor();
	const editorPath = new URL(page.url()).pathname;
	const catalog = await context.request.get(
		origin +
			"/api/ad-library/catalog?projectId=" +
			encodeURIComponent(editorPath.split("/").at(-1)),
	);
	assert.equal(catalog.status(), 200, (await catalog.text()).slice(0, 220));
	assert.deepEqual((await catalog.json()).products, []);

	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("button", { name: "导入", exact: true }).click(),
	]);
	await chooser.setFiles(sample);
	const imported = page.getByText(basename(sample), { exact: true }).first();
	await imported.waitFor();
	const reopened = await page.reload();
	assert.equal(reopened.status(), 200);
	assert.equal(new URL(page.url()).pathname, editorPath);
	await imported.waitFor();
	assert.deepEqual(errors, []);
	console.log(
		JSON.stringify({
			projects: projects.status(),
			editor: editorPath,
			health: health.status(),
			catalog: catalog.status(),
			reopenedImportedMedia: basename(sample),
			pageErrors: errors,
		}),
	);
} finally {
	await cleanup();
}
