// Only the local tab bar can initiate download or installation. The editor
// never supplies a URL, file path, version or updater options.
const releases = "https://github.com/Hwh006/Clipping/releases";
const interval = 6 * 60 * 60 * 1000;

async function saveForUpdate(tabs, prepare, persist) {
	function checkBusy() {
		const busy = tabs.list.filter((t) => t.working || t.exporting);
		if (busy.length)
			throw Error("请等待导出或 AI 任务完成后再更新。\n" + busy.map((t) => t.title).join("、"));
	}
	checkBusy();
	await Promise.all(tabs.list.map((t) => prepare(t.id)));
	checkBusy();
	persist();
}

function createUpdates({ updater, signed, notify, ask, openExternal, beforeInstall }) {
	updater.autoDownload = false;
	updater.autoInstallOnAppQuit = false;
	updater.allowDowngrade = false;
	updater.allowPrerelease = false;
	updater.disableWebInstaller = true;
	let phase,
		version,
		prompting = false,
		stopped = false;
	function set(next, percent) {
		if (stopped) return;
		phase = next;
		notify({ phase, version, percent, signed });
	}
	function failed(error) {
		// An empty GitHub Atom feed has no entry until the first stable release.
		if (
			phase === "checking" &&
			(error.code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" ||
				error.message === "No published versions on GitHub")
		) {
			set("empty");
			return;
		}
		console.warn("Desktop update failed", phase, error.code || error.name);
		set("failed");
	}
	updater.on("error", (error) => {
		// Check and download also reject their promises. Native installer
		// errors (including Squirrel.Mac) are only delivered via this event.
		if (phase === "installing") failed(error);
	});
	updater.on("download-progress", ({ percent }) => {
		if (phase === "downloading") set("downloading", Math.max(0, Math.min(100, Math.floor(percent))));
	});
	async function check() {
		if (stopped || prompting || ["checking", "downloading", "ready", "installing"].includes(phase)) return;
		clearTimeout(initial);
		set("checking");
		try {
			const result = await updater.checkForUpdates();
			if (!result) throw Error("Updater unavailable");
			const info = result.updateInfo;
			if (!result.isUpdateAvailable) {
				version = undefined;
				set("current");
			} else {
				if (!/^\d+\.\d+\.\d+$/.test(info.version) || info.tag !== "v" + info.version) {
					throw Error("Unexpected GitHub release");
				}
				version = info.version;
				set("available");
			}
		} catch (error) {
			failed(error);
		}
	}
	async function action() {
		if (stopped || prompting || ["checking", "downloading", "installing"].includes(phase)) return;
		if (phase === "available" && !signed) return openExternal(releases + "/tag/v" + version);
		if (!["available", "ready", "failed"].includes(phase)) return check();
		prompting = true;
		let choice;
		try {
			const options = {
				available: [
					"发现 Clipping " + version,
					"从 GitHub 下载更新。下载期间可以继续编辑，完成后由你决定何时重启。",
					"下载更新",
				],
				ready: [
					"重启并安装 Clipping " + version + "？",
					"将先保存所有已打开的项目。重启后会恢复项目标签页。",
					"保存并重启",
				],
				failed: ["暂时无法更新 Clipping", "请检查网络连接，或前往 GitHub 查看正式版本。", "重新检查"],
			};
			const [message, detail, primary] = options[phase];
			choice = await ask({
				message,
				detail,
				buttons: [primary, "前往 GitHub", "稍后"],
				cancelId: 2,
				defaultId: 2,
			});
		} finally {
			prompting = false;
		}
		if (stopped || (choice !== 0 && choice !== 1)) return;
		if (choice === 1) return openExternal(releases);
		if (phase === "failed") return check();
		if (phase === "available") {
			set("downloading", 0);
			try {
				await updater.downloadUpdate();
				set("ready");
			} catch (error) {
				failed(error);
			}
			return;
		}
		set("installing");
		try {
			await beforeInstall();
		} catch (error) {
			set("ready");
			throw error;
		}
		if (!stopped && phase === "installing") {
			try {
				updater.quitAndInstall(false, true);
			} catch (error) {
				failed(error);
			}
		}
	}
	set("idle");
	const initial = setTimeout(check, 15000);
	const recurring = setInterval(check, interval);
	return {
		action,
		stop() {
			stopped = true;
			clearTimeout(initial);
			clearInterval(recurring);
		},
	};
}

module.exports = { createUpdates, saveForUpdate };
