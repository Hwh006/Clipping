const { contextBridge, ipcRenderer } = require("electron");

function listen(channel, callback) {
	const handler = (_event, value) => callback(value);
	ipcRenderer.on(channel, handler);
	return () => {
		ipcRenderer.removeListener(channel, handler);
	};
}
let prepareClose;
listen("prepare-close", async (token) => {
	let message = "";
	try {
		await prepareClose?.();
	} catch (error) {
		message = error.message || "项目未能保存";
	}
	ipcRenderer.send("prepared", { token, message });
});

const open = (path) => ipcRenderer.invoke("project:open", path);
contextBridge.exposeInMainWorld("clippingDesktop", {
	open,
	isOpen: (ids) => ipcRenderer.invoke("project:is-open", ids),
	storage: (request) => ipcRenderer.invoke("clipping:storage", request),
	encode: (request) => ipcRenderer.invoke("clipping:encode", request),
	status: (state) => ipcRenderer.send("project:status", state),
	onPrepareClose: (callback) => {
		prepareClose = callback;
		return () => {
			if (prepareClose === callback) prepareClose = undefined;
		};
	},
	onBackground: (callback) => listen("background", callback),
	onTarget: (callback) => listen("target", callback),
});

// Intercept Next links before client-side routing replaces this view's editor.
function follow(event) {
	if (event.button > 1) return;
	const link = event.target.closest?.("a[href]");
	if (!link || link.origin !== location.origin || !/^\/(?:editor\/[\w-]+|projects)$/.test(link.pathname))
		return;
	event.preventDefault();
	event.stopImmediatePropagation();
	void open(link.pathname + link.search);
}
window.addEventListener("click", follow, true);
window.addEventListener("auxclick", follow, true);
