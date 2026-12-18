// Window state only. Keep a project's view alive across switches and restore
// its identity (never its temporary job flags or conversation URL) next launch.
const validId = (id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
function destination(path) {
	if (typeof path !== "string") throw Error("无效的项目地址");
	if (path === "/projects") return { id: null, search: "" };
	const match = /^\/editor\/([a-zA-Z0-9_-]{1,160})(\?[^#]*)?$/.exec(path);
	if (!match) throw Error("无效的项目地址");
	const search = new URLSearchParams(match[2]);
	for (const key of [...search.keys()]) {
		if (!["conversation", "videoTask", "videoVersion"].includes(key)) search.delete(key);
	}
	return { id: match[1], search: search.toString() };
}

function createTabs(saved, exists) {
	const list = [];
	const closed = [];
	let active = null;
	function open(id, title = "正在打开…") {
		if (id !== null && !validId(id)) throw Error("无效的项目编号");
		if (id && !list.some((t) => t.id === id)) list.push({ id, title });
		active = id;
	}
	if (Array.isArray(saved?.list)) {
		for (const t of saved.list.slice(0, 50)) {
			if (validId(t?.id) && typeof t.title === "string" && exists(t.id)) open(t.id, t.title);
		}
		active = list.find((t) => t.id === saved.active)?.id ?? null;
	}
	function close(id) {
		const i = list.findIndex((t) => t.id === id);
		if (i === -1) return;
		closed.unshift(id);
		closed.length = Math.min(closed.length, 20);
		list.splice(i, 1);
		if (active === id) active = list[i]?.id ?? list.at(-1)?.id ?? null;
	}
	function reopen() {
		while (closed.length) {
			const id = closed.shift();
			if (exists(id) && !list.some((t) => t.id === id)) return open(id);
		}
	}
	function reorder(id, before) {
		const i = list.findIndex((t) => t.id === id);
		if (i < 0 || id === before) return;
		const [tab] = list.splice(i, 1);
		const j = list.findIndex((t) => t.id === before);
		list.splice(j < 0 ? list.length : j, 0, tab);
	}
	return {
		list,
		open,
		close,
		reopen,
		reorder,
		get active() {
			return active;
		},
		snapshot: () => ({ active, list: list.map(({ id, title }) => ({ id, title })) }),
	};
}
module.exports = { createTabs, destination };
