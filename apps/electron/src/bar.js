const { act, onChange } = window.bar;
const home = document.querySelector("#home");
const tabs = document.querySelector("#tabs");
home.onclick = document.querySelector("#add").onclick = () => act("home");
document.querySelector("#folder").onclick = () => act("folder");
const update = document.querySelector("#update");
update.onclick = () => act("update");
window.bar.onUpdate(({ phase, current, version, percent, signed }) => {
	const labels = {
		idle: "检查更新",
		checking: "正在检查…",
		current: "已是最新版",
		empty: "暂无正式版",
		failed: "重试更新",
		available: "发现新版 " + version,
		downloading: "下载中 " + percent + "%",
		ready: "重启更新",
		installing: "正在更新…",
	};
	update.hidden = false;
	update.disabled = ["checking", "downloading", "installing"].includes(phase);
	update.classList.toggle("notice", ["available", "ready"].includes(phase));
	update.querySelector("span").textContent = labels[phase];
	const hint =
		phase === "available"
			? signed
				? "下载更新"
				: "前往 GitHub 下载新版"
			: phase === "ready"
				? "保存项目并重启安装 " + version
				: update.disabled
					? labels[phase]
					: "从 GitHub Releases 检查更新";
	update.title = "Clipping " + current + " · " + hint;
});
tabs.onwheel = (event) => {
	if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) tabs.scrollLeft += event.deltaY;
};
let dragged;
let previous;
function create(id) {
	const tab = document.createElement("div");
	tab.className = "tab";
	tab.draggable = true;
	tab.dataset.id = id;
	const label = document.createElement("button");
	label.setAttribute("role", "tab");
	label.append(document.createElement("span"), document.createElement("i"));
	label.onclick = () => act("select", id);
	const close = document.createElement("button");
	close.className = "close";
	close.textContent = "×";
	close.onclick = () => act("close", id);
	tab.onauxclick = (e) => {
		if (e.button === 1) act("close", id);
	};
	tab.oncontextmenu = (e) => {
		e.preventDefault();
		act("menu", id);
	};
	tab.ondragstart = (e) => {
		dragged = id;
		e.dataTransfer.setData("text/plain", id);
	};
	tab.ondragend = () => {
		dragged = null;
		tabs.querySelectorAll(".drop, .after").forEach((el) => el.classList.remove("drop", "after"));
	};
	function rightHalf(e) {
		const bounds = tab.getBoundingClientRect();
		return e.clientX > bounds.left + bounds.width / 2;
	}
	tab.ondragover = (e) => {
		if (!dragged) return;
		e.preventDefault();
		tab.classList.add("drop");
		tab.classList.toggle("after", rightHalf(e));
	};
	tab.ondragleave = () => tab.classList.remove("drop", "after");
	tab.ondrop = (e) => {
		e.preventDefault();
		tab.classList.remove("drop", "after");
		if (dragged && dragged !== id)
			act("move", dragged, rightHalf(e) ? tab.nextElementSibling?.dataset.id : id);
	};
	tab.append(label, close);
	return tab;
}
onChange(({ list, active, message }) => {
	document.querySelector("#loading").textContent = message || "正在加载…";
	home.setAttribute("aria-pressed", String(!active));
	const known = new Map([...tabs.children].map((tab) => [tab.dataset.id, tab]));
	const nodes = list.map(({ id, title, working, exporting }) => {
		const tab = known.get(id) || create(id);
		tab.classList.toggle("active", active === id);
		const [label, close] = tab.children;
		label.setAttribute("aria-selected", String(active === id));
		const duplicates = list.filter((t) => t.title === title);
		const suffix = duplicates.length > 1 ? " (" + (duplicates.findIndex((t) => t.id === id) + 1) + ")" : "";
		label.firstChild.textContent = title + suffix;
		const state = exporting ? "导出中" : working ? "AI 处理中" : "";
		label.lastChild.textContent = state;
		tab.title = [title, state, id.slice(0, 8)].filter(Boolean).join("  ·  ");
		close.setAttribute("aria-label", "关闭 " + title + suffix);
		return tab;
	});
	if (nodes.length !== tabs.children.length || nodes.some((n, i) => tabs.children[i] !== n))
		tabs.replaceChildren(...nodes);
	if (active !== previous) tabs.querySelector(".active")?.scrollIntoView({ inline: "nearest" });
	previous = active;
});
