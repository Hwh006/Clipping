const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("bar", {
	onChange: (callback) => {
		ipcRenderer.on("tabs", (_event, state) => callback(state));
	},
	onUpdate: (callback) => {
		ipcRenderer.on("updates", (_event, state) => callback(state));
	},
	act: (action, id, before) => ipcRenderer.send("tabs:action", action, id, before),
});
