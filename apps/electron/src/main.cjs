const { app, BrowserWindow, WebContentsView, dialog, ipcMain, Menu, session, shell } = require("electron");
const { readFileSync, writeFileSync, renameSync, mkdirSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { createEncoder } = require("./encoding.cjs");
const { startServer, binary } = require("./server.cjs");
const { createTabs, destination } = require("./tabs.cjs");
const { createUpdates, saveForUpdate } = require("./updates.cjs");

const root = app.isPackaged ? process.resourcesPath : join(__dirname, "../.stage/resources");
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
	const profile = join(app.getPath("appData"), "Clipping Dev");
	mkdirSync(profile, { recursive: true });
	app.setPath("userData", profile);
	app.setPath("sessionData", profile);
}
const userData = app.getPath("userData");
const workspace = join(userData, "Workspace");
const stateFile = join(userData, "tabs.json");
const views = new Map();
const projects = new Set();
const pending = new Map();
let win, server, tabs, updates;
let installing = false;
let connected = false;
let shuttingDown = false;
let shown;
const BAR = 40;
const projectSession = "persist:clipping";
function preferences(preload) {
	return {
		preload: join(__dirname, preload),
		sandbox: true,
		contextIsolation: true,
		nodeIntegration: false,
		webSecurity: true,
		spellcheck: false,
	};
}
function report(error) {
	dialog.showErrorBox("Clipping", error.message || String(error));
}
function renderBar(message) {
	if (win.isDestroyed()) return;
	win.webContents.send("tabs", { active: tabs.active, list: tabs.list, message });
	const title = tabs.list.find((t) => t.id === tabs.active)?.title;
	win.setTitle(title ? title + " – Clipping" : "Clipping");
}
function persist() {
	const temp = stateFile + ".tmp";
	writeFileSync(temp, JSON.stringify(tabs.snapshot()), { mode: 0o600 });
	renameSync(temp, stateFile);
}
function fit() {
	const [width, height] = win.getContentSize();
	views.get(shown)?.setBounds({ x: 0, y: BAR, width, height: Math.max(0, height - BAR) });
}
function editorId(event) {
	const frame = event.senderFrame;
	if (
		!frame ||
		!server ||
		frame !== event.sender.mainFrame ||
		new URL(frame.url).origin !== server.origin
	) {
		throw Error("访问被拒绝");
	}
	for (const [id, view] of views) if (view.webContents === event.sender) return id;
	throw Error("项目页已关闭");
}
function handle(channel, fn) {
	ipcMain.handle(channel, (event, request) => fn(event, request, editorId(event)));
}
function installBridge(storage) {
	const encode = createEncoder({
		encoderPath: binary(root, "clipping-encoder"),
		ffmpegPath: binary(root, "ffmpeg"),
		dialog,
	});
	handle("clipping:encode", encode);
	handle("clipping:storage", async (_event, request, id) => {
		if (
			request.store === "projects" &&
			request.op === "remove" &&
			id !== request.key &&
			tabs.list.some((t) => t.id === request.key)
		) {
			throw Error("请先关闭要删除的项目标签页。");
		}
		const result = await storage(request);
		if (request.store === "projects" && request.op === "set") projects.add(request.key);
		if (request.store === "projects" && request.op === "remove") {
			projects.delete(request.key);
			// A self-delete by the agent still has to persist its receipt and
			// delete the media. Leave the view alive until it navigates away.
			if (id !== request.key) remove(request.key);
		}
		return result;
	});
	handle("project:is-open", (_event, ids) => tabs.list.some((t) => ids.includes(t.id)));
	handle("project:open", (_event, path) => {
		if (installing) throw Error("正在安装更新，请稍候。");
		const { id, search } = destination(path);
		if (id && !projects.has(id)) throw Error("项目不存在或已删除");
		tabs.open(id);
		show(search);
	});
	ipcMain.on("project:status", (event, status) => {
		if (!event.senderFrame) return;
		let id;
		try {
			id = editorId(event);
		} catch {
			return;
		}
		const tab = tabs.list.find((t) => t.id === id);
		if (!tab || typeof status?.title !== "string") return;
		const title = status.title.slice(0, 200) || "未命名项目";
		const changed = title !== tab.title;
		Object.assign(tab, { title, exporting: !!status.exporting, working: !!status.working });
		if (changed) persist();
		renderBar();
	});
	ipcMain.on("prepared", (event, { token, message }) => {
		const task = pending.get(token);
		if (task && task.sender === event.sender) task.finish(message);
	});
	ipcMain.on("tabs:action", (event, action, id, before) => {
		if (event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
			command(action, id, before);
	});
}
function startUpdates() {
	if (!app.isPackaged) return;
	const { autoUpdater } = require("electron-updater");
	updates = createUpdates({
		updater: autoUpdater,
		signed: require("../package.json").signedUpdates === true,
		notify(state) {
			if (win.isDestroyed() || shuttingDown) return;
			const locked = state.phase === "installing";
			if (locked !== installing) win.setEnabled(!locked);
			installing = locked;
			win.webContents.send("updates", { ...state, current: app.getVersion() });
		},
		ask: async (options) => (await dialog.showMessageBox(win, options)).response,
		openExternal: (url) => shell.openExternal(url),
		async beforeInstall() {
			if (closing || shuttingDown) throw Error("正在关闭项目，请稍后再试。");
			await saveForUpdate(tabs, prepare, persist);
		},
	});
	require("electron").autoUpdater.on("before-quit-for-update", () => {
		if (!installing) return;
		shuttingDown = true;
		for (const id of [...views.keys()]) remove(id);
	});
}
function createView(id, search) {
	const view = new WebContentsView({
		webPreferences: {
			...preferences("preload.cjs"),
			partition: projectSession,
			backgroundThrottling: false,
		},
	});
	const page = view.webContents;
	views.set(id, view);
	win.contentView.addChildView(view);
	page.setWindowOpenHandler(() => ({ action: "deny" }));
	page.on("will-navigate", (e) => e.preventDefault());
	page.on("will-redirect", (e) => e.preventDefault());
	page.on("did-navigate-in-page", (_event, url, mainFrame) => {
		if (mainFrame && id && !projects.has(id) && new URL(url).pathname === "/projects/chat") {
			remove(id);
			tabs.open(null);
			show();
		}
	});
	page.on("before-input-event", shortcuts);
	page.on("render-process-gone", () => {
		if (shuttingDown || !views.has(id)) return;
		dialog
			.showMessageBox(win, {
				message: "项目页意外退出，重新打开最近保存的版本？",
				buttons: ["重新打开", "关闭"],
				cancelId: 1,
			})
			.then(({ response }) => {
				if (!response) page.reload();
				else {
					remove(id);
					show();
				}
			});
	});
	const url = server.origin + (id ? "/editor/" + id : "/projects") + (search ? "?" + search : "");
	page.loadURL(url).catch((error) => {
		if (!page.isDestroyed() && !shuttingDown) report(error);
	});
	return view;
}
function show(search = "") {
	if (shuttingDown) return;
	const id = tabs.active;
	const old = views.get(shown);
	if (old && shown !== id) {
		old.webContents.send("background");
		old.webContents.setAudioMuted(true);
		old.setVisible(false);
	}
	let view = views.get(id);
	if (!view) view = createView(id, search);
	else if (search) view.webContents.send("target", search);
	shown = id;
	fit();
	view.setVisible(true);
	view.webContents.setAudioMuted(false);
	view.webContents.focus();
	persist();
	renderBar();
}
function remove(id) {
	const view = views.get(id);
	if (view) {
		views.delete(id);
		win.contentView.removeChildView(view);
		view.webContents.close();
	}
	tabs.close(id);
}
function prepare(id) {
	const sender = views.get(id)?.webContents;
	if (!sender || sender.isDestroyed() || sender.isCrashed() || !sender.getURL()) return;
	return new Promise((resolve, reject) => {
		const token = randomUUID();
		const timer = setTimeout(() => finish("等待保存超时，请稍后再试。"), 30000);
		function finish(message) {
			clearTimeout(timer);
			pending.delete(token);
			if (message) reject(Error(message));
			else resolve();
		}
		pending.set(token, { sender, finish });
		sender.send("prepare-close", token);
	});
}
let closing = false;
async function closeTabs(ids, quit = false) {
	if (closing || shuttingDown || installing) return;
	closing = true;
	try {
		const busy = tabs.list.filter((t) => ids.includes(t.id) && (t.working || t.exporting));
		if (busy.length) {
			const { response } = await dialog.showMessageBox(win, {
				message: "关闭将中断正在进行的导出或 AI 任务",
				detail: busy.map((t) => t.title).join("、"),
				buttons: ["继续工作", "停止并关闭"],
				cancelId: 0,
			});
			if (!response) return;
		}
		await Promise.all(ids.map(prepare));
		if (quit) {
			persist();
			shuttingDown = true;
			for (const id of [...views.keys()]) remove(id);
			win.destroy();
			app.quit();
		} else {
			ids.forEach(remove);
			show();
		}
	} catch (error) {
		const { response } = await dialog.showMessageBox(win, {
			type: "warning",
			message: "未能保存项目",
			detail: error.message,
			buttons: ["返回编辑", "放弃未保存的更改并关闭"],
			cancelId: 0,
			defaultId: 0,
		});
		if (response === 1) {
			if (quit) {
				shuttingDown = true;
				for (const id of [...views.keys()]) remove(id);
				win.destroy();
				app.quit();
			} else {
				ids.forEach(remove);
				show();
			}
		}
	} finally {
		closing = false;
	}
}
function command(action, id, before) {
	if (!server || !tabs || closing || shuttingDown || installing) return;
	if (action === "update") {
		void updates?.action().catch(report);
		return;
	}
	if (action === "home") tabs.open(null);
	else if (action === "reopen") tabs.reopen();
	else if (action === "folder") {
		void shell.openPath(join(workspace, "Projects"));
		return;
	} else {
		if (!tabs.list.some((t) => t.id === id)) return;
		if (action === "close") return void closeTabs([id]);
		if (action === "move") tabs.reorder(id, before);
		if (action === "select") tabs.open(id);
		if (action === "menu") {
			const ids = tabs.list.map((t) => t.id);
			const right = ids.slice(ids.indexOf(id) + 1);
			Menu.buildFromTemplate([
				{ label: "关闭标签页", click: () => closeTabs([id]) },
				{
					label: "关闭其他标签页",
					enabled: ids.length > 1,
					click: () => closeTabs(ids.filter((i) => i !== id)),
				},
				{ label: "关闭右侧标签页", enabled: !!right.length, click: () => closeTabs(right) },
				{ label: "关闭全部标签页", click: () => closeTabs(ids) },
				{ type: "separator" },
				{ label: "重新打开已关闭的项目", click: () => command("reopen") },
			]).popup({ window: win });
			return;
		}
	}
	show();
}
function shortcuts(event, input) {
	if (input.type !== "keyDown" || !tabs || !(input.meta || input.control) || input.alt) return;
	const key = input.key.toLowerCase();
	const ids = tabs.list.map((t) => t.id);
	const index = ids.indexOf(tabs.active);
	if (key === "t") command(input.shift ? "reopen" : "home");
	else if (key === "w") command("close", tabs.active);
	else if (key === "tab" && ids.length) {
		const next = index < 0 ? (input.shift ? ids.length - 1 : 0) : index + (input.shift ? -1 : 1);
		command("select", ids[(next + ids.length) % ids.length]);
	} else if (/^[1-9]$/.test(key)) command("select", key === "9" ? ids.at(-1) : ids[Number(key) - 1]);
	else return;
	event.preventDefault();
}
async function connect() {
	server = await startServer(root, userData, app.isPackaged ? 39841 : 39842, () => {
		connected = false;
		if (shuttingDown) return;
		// File saves use IPC, independently of the local HTTP service.
		connect().catch(() => report(Error("本地服务意外退出。请保存项目并重新启动 Clipping。")));
	});
	connected = true;
}
async function launch() {
	mkdirSync(join(workspace, "Projects"), { recursive: true });
	Menu.setApplicationMenu(
		process.platform === "darwin"
			? Menu.buildFromTemplate([
					{ role: "appMenu" },
					{ role: "editMenu" },
					{ label: "窗口", submenu: [{ role: "minimize" }, { role: "zoom" }] },
				])
			: null,
	);
	win = new BrowserWindow({
		width: 1480,
		height: 960,
		minWidth: 1060,
		minHeight: 680,
		title: "Clipping",
		backgroundColor: "#191919",
		webPreferences: preferences("bar-preload.cjs"),
	});
	win.webContents.on("will-navigate", (e) => e.preventDefault());
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	win.webContents.on("before-input-event", shortcuts);
	win.on("resize", fit);
	win.on("close", (event) => {
		if (!shuttingDown && tabs) {
			event.preventDefault();
			void closeTabs(
				tabs.list.map((t) => t.id),
				true,
			);
		}
	});
	await win.loadFile(join(__dirname, "bar.html"));
	const { createDesktopStorage } = await import(
		pathToFileURL(join(root, "server/rust/desktop/storage.mjs")).href
	);
	const storage = createDesktopStorage(workspace);
	await connect();
	const partition = session.fromPartition(projectSession);
	partition.setPermissionRequestHandler((_page, _permission, callback) => callback(false));
	partition.webRequest.onBeforeSendHeaders((details, callback) => {
		const headers = details.requestHeaders;
		if (details.url.startsWith(server.origin + "/")) {
			if (!connected) return callback({ cancel: true });
			headers["x-clipping-key"] = server.key;
		}
		callback({ requestHeaders: headers });
	});
	installBridge(storage);
	let saved;
	try {
		saved = JSON.parse(readFileSync(stateFile, "utf8"));
	} catch {}
	for (const id of await storage({ store: "projects", op: "list" })) projects.add(id);
	tabs = createTabs(saved, (id) => projects.has(id));
	show();
	startUpdates();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
	app.on("second-instance", () => {
		if (win?.isMinimized()) win.restore();
		win?.focus();
	});
	app.on("will-quit", () => {
		updates?.stop();
		server?.stop();
	});
	app.on("window-all-closed", () => app.quit());
	app
		.whenReady()
		.then(launch)
		.catch((error) => {
			server?.stop();
			report(error);
			app.exit(1);
		});
}
