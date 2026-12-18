const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createTabs, destination } = require("../src/tabs.cjs");

test("one view per project, reorder, close adjacent, reopen unless removed", () => {
	const existing = new Set(["a", "b", "c"]);
	const tabs = createTabs(null, (id) => existing.has(id));
	tabs.open("a", "同名");
	tabs.open("b", "同名");
	tabs.open("a");
	tabs.open("c");
	tabs.reorder("c", "a");
	assert.deepEqual(
		tabs.list.map((t) => t.id),
		["c", "a", "b"],
	);
	tabs.close("c");
	assert.equal(tabs.active, "a");
	tabs.close("a");
	existing.delete("a");
	tabs.reopen();
	assert.equal(tabs.active, "c");
	tabs.close("b");
	tabs.close("c");
	assert.equal(tabs.active, null);
});
test("restore valid tabs lazily, dropping jobs and missing projects", () => {
	const saved = {
		list: [
			{ id: "a", title: "A", working: true },
			{ id: "a", title: "B" },
			{ id: "../bad", title: "bad" },
			{ id: "gone", title: "deleted" },
		],
		active: "gone",
	};
	const tabs = createTabs(saved, (id) => id !== "gone");
	assert.deepEqual(tabs.snapshot(), { list: [{ id: "a", title: "A" }], active: null });
});
test("only local project paths and known task parameters may be opened", () => {
	assert.deepEqual(destination("/editor/a?conversation=hello&videoTask=1&videoVersion=2&bad=1"), {
		id: "a",
		search: "conversation=hello&videoTask=1&videoVersion=2",
	});
	for (const path of ["/editor/../api", "/editor/a%2fb", "//remote", "file:///a", "https://example.com/"]) {
		assert.throws(() => destination(path));
	}
});
