// Exercise the production attempt store with actual Chrome IndexedDB and Web Locks.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const bundle = await Bun.build({
	entrypoints: [fileURLToPath(new URL("../../apps/web/src/components/editor/ad-workbench/pi-recovery.ts", import.meta.url))],
	target: "browser",
	format: "esm",
});
assert.ok(bundle.success, bundle.logs.join("\n"));
const recoveryModule = await bundle.outputs[0].text();
const { chromium } = createRequire(new URL("../../../OpenFilm-Ads/packages/openfilm/package.json", import.meta.url))("playwright-core");
const server = createServer((req, res) => {
	if (req.url === "/recovery.js") {
		res.setHeader("Content-Type", "text/javascript");
		res.end(recoveryModule);
		return;
	}
	res.setHeader("Content-Type", "text/html");
	res.end('<script type="module">import * as recovery from "/recovery.js"; window.recovery = recovery;</script>');
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}/`;
let browser;
try {
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const context = await browser.newContext();
	const attach = async () => {
		const page = await context.newPage();
		await page.goto(origin);
		await page.waitForFunction(() => window.recovery);
		return page;
	};
	const first = await attach();
	const second = await attach();
	const task = { projectId: "project-A", productionId: "production-A", runId: "original-run" };
	const claim = (page, ownerId, mode = "start", identity = task) => page.evaluate(async (input) => {
		try { return { attempt: await window.recovery.claimPiAttempt(input) }; }
		catch (error) { return { code: error.code }; }
	}, { ...identity, ownerId, mode });
	const firstClaims = await Promise.all([claim(first, "tab-1"), claim(second, "tab-2")]);
	assert.equal(firstClaims.filter(({ attempt }) => attempt).length, 1);
	assert.equal(firstClaims.find(({ code }) => code)?.code, "ACTIVE");
	const initial = firstClaims.find(({ attempt }) => attempt).attempt;
	const oldPage = initial.ownerId === "tab-1" ? first : second;
	const newPage = oldPage === first ? second : first;
	assert.equal(initial.sequence, 1);

	const otherTask = { ...task, productionId: "production-B", runId: "other-run" };
	const inParallel = await claim(oldPage, "tab-other", "start", otherTask);
	assert.equal(inParallel.attempt.sequence, 1);
	const acrossProjects = await claim(newPage, "tab-elsewhere", "start", { ...task, projectId: "project-B" });
	assert.equal(acrossProjects.attempt.sequence, 1);
	assert.equal((await claim(newPage, "incorrect", "resume", { ...task, runId: "wrong" })).code, "WRONG_RUN");

	const queueWrite = async ({ blockingPage, writingPage, attempt, change }) => {
		await blockingPage.evaluate(() => {
			window.releaseNativeWrite = undefined;
			void navigator.locks.request("native-write:project-A", async () => {
				await new Promise((resolve) => { window.releaseNativeWrite = resolve; });
			});
		});
		await blockingPage.waitForFunction(() => window.releaseNativeWrite);
		await writingPage.evaluate((attempt) => {
			window.currentProjectId = attempt.projectId;
			window.queuedNativeWrite = navigator.locks.request("native-write:project-A", async () => {
				try {
					await window.recovery.assertPiAttemptActive({ attempt, currentProjectId: () => window.currentProjectId });
					return "wrote";
				} catch (error) {
					return error.code;
				}
			});
		}, attempt);
		await change();
		await blockingPage.evaluate(() => window.releaseNativeWrite());
		return writingPage.evaluate(() => window.queuedNativeWrite);
	};
	let resumed;
	assert.equal(await queueWrite({
		blockingPage: newPage, writingPage: oldPage, attempt: initial,
		change: async () => { resumed = (await claim(newPage, "new-owner", "resume")).attempt; },
	}), "STALE");
	assert.equal(resumed.sequence, 2);
	assert.equal(resumed.runId, initial.runId);

	const settle = (page, method, attempt) => page.evaluate(({ method, attempt }) => window.recovery[method](attempt), { method, attempt });
	assert.equal(await settle(oldPage, "pausePiAttempt", initial), false);
	assert.equal(await settle(oldPage, "finishPiAttempt", initial), false);
	const requireAttempt = (page, attempt, project, cancelled = false) => page.evaluate(async ({ attempt, project, cancelled }) => {
		try {
			await window.recovery.assertPiAttemptActive({
				attempt,
				currentProjectId: () => project,
				...(cancelled && { signal: AbortSignal.abort() }),
			});
			return "active";
		} catch (error) { return typeof error.code === "string" ? error.code : error.name; }
	}, { attempt, project, cancelled });
	assert.equal(await requireAttempt(oldPage, initial, task.projectId), "STALE");
	assert.equal(await requireAttempt(newPage, resumed, "project-B"), "PROJECT_CHANGED");
	assert.equal(await requireAttempt(newPage, resumed, task.projectId, true), "AbortError");
	assert.equal(await requireAttempt(newPage, resumed, task.projectId), "active");
	assert.equal(await queueWrite({
		blockingPage: oldPage, writingPage: newPage, attempt: resumed,
		change: () => newPage.evaluate(() => { window.currentProjectId = "project-B"; }),
	}), "PROJECT_CHANGED");
	assert.equal(await queueWrite({
		blockingPage: oldPage, writingPage: newPage, attempt: resumed,
		change: async () => assert.equal(await settle(newPage, "pausePiAttempt", resumed), true),
	}), "PAUSED");
	assert.equal(await requireAttempt(newPage, resumed, task.projectId), "PAUSED");
	assert.equal(await requireAttempt(oldPage, inParallel.attempt, task.projectId), "active");

	await newPage.close();
	const reopened = await attach();
	assert.equal((await reopened.evaluate((task) => window.recovery.readPiAttempt(task), task)).state, "paused");
	const continued = (await claim(reopened, "reopened-owner", "resume")).attempt;
	assert.equal(continued.sequence, 3);
	assert.equal(continued.runId, initial.runId);
	assert.equal(await settle(reopened, "finishPiAttempt", continued), true);
	assert.equal((await claim(reopened, "invalid-resume", "resume")).code, "FINISHED");
	const following = (await claim(reopened, "following-owner", "start", { ...task, runId: "new-run" })).attempt;
	assert.equal(following.sequence, 4);
	console.log(JSON.stringify({
		projectId: task.projectId,
		productionId: task.productionId,
		originalRunId: task.runId,
		sequences: [initial.sequence, resumed.sequence, continued.sequence, following.sequence],
		parallel: { sameProject: inParallel.attempt.productionId, otherProject: acrossProjects.attempt.projectId },
		queuedWrites: { takeover: "stale", switched: "project_changed", stopped: "paused" },
		lateReceipt: "stale",
		reopenState: "paused",
	}));
	await context.close();
} finally {
	await browser?.close();
	server.close();
}
