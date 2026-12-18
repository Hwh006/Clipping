const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createUpdates, saveForUpdate } = require("../src/updates.cjs");

function fixture(t, signed = false) {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	const updater = new EventEmitter();
	const calls = [];
	const states = [];
	const choices = [];
	const tabs = {
		list: [
			{ id: "a", title: "项目 A" },
			{ id: "b", title: "项目 B" },
		],
	};
	updater.checkForUpdates = async () => {
		calls.push("check");
		return { isUpdateAvailable: true, updateInfo: { version: "1.0.0", tag: "v1.0.0" } };
	};
	updater.downloadUpdate = async () => {
		calls.push("download");
		updater.emit("download-progress", { percent: 63.4 });
	};
	updater.quitAndInstall = () => calls.push("install");
	const updates = createUpdates({
		updater,
		signed,
		notify: (state) => states.push(state),
		ask: async (options) => {
			assert.equal(options.cancelId, 2);
			assert.equal(options.defaultId, 2);
			return choices.shift();
		},
		openExternal: async (url) => calls.push(url),
		beforeInstall: () =>
			saveForUpdate(
				tabs,
				async (id) => {
					calls.push("save " + id);
				},
				() => calls.push("persist"),
			),
	});
	t.after(updates.stop);
	return { updater, states, calls, choices, tabs, ...updates, phase: () => states.at(-1).phase };
}

test("startup and recurring GitHub checks only remind unsigned builds", async (t) => {
	const { updater, calls, action, stop, phase } = fixture(t);
	assert.equal(updater.autoDownload, false);
	assert.equal(updater.autoInstallOnAppQuit, false);
	assert.equal(updater.allowPrerelease, false);
	assert.equal(updater.allowDowngrade, false);
	assert.equal(updater.disableWebInstaller, true);
	t.mock.timers.tick(14999);
	assert.equal(phase(), "idle");
	t.mock.timers.tick(1);
	await Promise.resolve();
	assert.equal(phase(), "available");
	await action();
	t.mock.timers.tick(21600000);
	await Promise.resolve();
	stop();
	t.mock.timers.tick(21600000);
	assert.deepEqual(calls, ["check", "https://github.com/Hwh006/Clipping/releases/tag/v1.0.0", "check"]);
});

test("manual check coalesces with startup, and rejected feeds cannot supply a URL", async (t) => {
	const { updater, action, calls, choices, phase } = fixture(t);
	updater.checkForUpdates = async () => {
		calls.push("check");
		return { isUpdateAvailable: true, updateInfo: { version: "1.0.0", tag: "https://invalid.example/" } };
	};
	await Promise.all([action(), action()]);
	t.mock.timers.tick(15000);
	assert.equal(phase(), "failed");
	choices.push(1);
	await action();
	assert.deepEqual(calls, ["check", "https://github.com/Hwh006/Clipping/releases"]);
});

test("empty, offline, retry, and already-current release are distinct outcomes", async (t) => {
	const { updater, action, choices, phase } = fixture(t);
	updater.checkForUpdates = async () => {
		throw Error("No published versions on GitHub");
	};
	await action();
	assert.equal(phase(), "empty");
	updater.checkForUpdates = async () => {
		throw Error("Offline");
	};
	await action();
	assert.equal(phase(), "failed");
	updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
	choices.push(0);
	await action();
	assert.equal(phase(), "current");
});

test("signed updates wait for consent twice and save every tab before restarting", async (t) => {
	const { action, states, phase, calls, tabs, choices } = fixture(t, true);
	await action();
	choices.push(2, 0, 2, 0, 0, 0);
	await action();
	assert.deepEqual(calls, ["check"]);
	await action();
	assert.equal(phase(), "ready");
	assert.ok(states.some((s) => s.percent === 63));
	await action();
	t.mock.timers.tick(21600000);
	assert.deepEqual(calls, ["check", "download"]);
	tabs.list[1].working = true;
	await assert.rejects(action(), /项目 B/);
	tabs.list[1].working = false;
	tabs.list[0].exporting = true;
	await assert.rejects(action(), /项目 A/);
	assert.equal(phase(), "ready");
	tabs.list[0].exporting = false;
	await action();
	assert.deepEqual(calls, ["check", "download", "save a", "save b", "persist", "install"]);
});

test("save failures and jobs starting during a save block restart", async () => {
	const tabs = { list: [{ id: "a" }] };
	const persist = () => assert.fail("must not persist a partial session");
	await assert.rejects(
		saveForUpdate(
			tabs,
			async () => {
				throw Error("disk full");
			},
			persist,
		),
		/disk full/,
	);
	await assert.rejects(
		saveForUpdate(
			tabs,
			async () => {
				tabs.list[0].exporting = true;
			},
			persist,
		),
		/导出/,
	);
});

test("failed download and native installation errors return to retry without automatic installation", async (t) => {
	const { action, updater, phase, choices } = fixture(t, true);
	choices.push(0, 0, 0, 0);
	await action();
	updater.downloadUpdate = async () => {
		throw Error("invalid signature");
	};
	await action();
	assert.equal(phase(), "failed");
	await action();
	updater.downloadUpdate = async () => {};
	await action();
	updater.quitAndInstall = () => updater.emit("error", Error("native error"));
	await action();
	assert.equal(phase(), "failed");
});
