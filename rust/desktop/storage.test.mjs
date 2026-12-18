import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopStorage } from "./storage.mjs";

async function workspace(t) {
	const root = await mkdtemp(join(tmpdir(), "clipping 工程 "));
	t.after(() => rm(root, { recursive: true, force: true }));
	const storage = createDesktopStorage(root);
	const projectId = randomUUID();
	const project = { store: "projects", key: projectId };
	const value = { metadata: { id: projectId, name: "剪辑 / 版本 1" }, scenes: [{ id: "scene-one" }] };
	await storage({ ...project, op: "set", value, expected: null });
	const media = { store: "media", projectId, key: "narration-ABC" };
	return { root, storage, projectId, project, media, value };
}

test("project files survive a restart, with optimistic writes and deletion checks across tabs", async (t) => {
	const { root, storage, project, value, projectId } = await workspace(t);
	const document = JSON.parse(await readFile(join(root, "Projects", projectId, "project.json"), "utf8"));
	assert.deepEqual(document, { ...value, id: projectId });
	assert.deepEqual(await storage({ store: "projects", op: "list" }), [projectId]);
	const { revision } = await storage({ ...project, op: "get" });
	const writes = await Promise.allSettled(
		[1, 2].map((version) =>
			storage({ ...project, op: "set", expected: revision, value: { ...value, version } }),
		),
	);
	assert.deepEqual(
		writes.map((write) => write.status),
		["fulfilled", "rejected"],
	);
	await assert.rejects(storage({ ...project, op: "remove", expected: revision }));
	const reopened = createDesktopStorage(root);
	assert.deepEqual(await reopened({ store: "projects", op: "all" }), [{ ...document, version: 1 }]);
	await reopened({ ...project, op: "remove" });
	assert.deepEqual(await reopened({ store: "projects", op: "all" }), []);
	assert.ok((await reopened({ op: "space" })).total > 0);
});

test("media chunks and metadata commit together, partial replacements leave the old generation intact", async (t) => {
	const { storage, media, project, root } = await workspace(t);
	const id = await storage({ op: "begin" });
	const bytes = new Uint8Array([45, 122, 3]);
	await storage({ op: "append", id, bytes, offset: 0 });
	await assert.rejects(storage({ op: "append", id, bytes, offset: 1 }));
	await storage({ op: "append", id, bytes, offset: 3 });
	const commit = {
		...media,
		op: "commit",
		id,
		value: { size: 6 },
		mime: "audio/wav",
		filename: "配音.wav",
	};
	await storage(commit);
	const partial = await storage({ op: "begin" });
	await storage({ op: "append", id: partial, bytes, offset: 0 });
	await assert.rejects(storage({ ...commit, id: partial }));
	const reopened = createDesktopStorage(root);
	const { value, revision, file } = await reopened({ ...media, op: "get" });
	assert.deepEqual(await readdir(join(root, ".uploads")), []);
	assert.deepEqual(file, { id, name: commit.filename, type: commit.mime });
	assert.deepEqual(value, { id: media.key, size: 6 });
	await reopened({ ...media, op: "set", expected: revision, value: { ...value, adLibraryAssetId: "A" } });
	assert.deepEqual(await reopened({ ...media, op: "chunk", id, offset: 3 }), bytes);
	assert.deepEqual(await reopened({ ...media, op: "list" }), [media.key]);
	await reopened({ ...project, op: "remove" });
	await reopened({ ...media, op: "clear" });
	assert.deepEqual(await readdir(join(root, "Projects")), []);
});

test("rejects path and symlink escapes, and keeps distinct keys on case-insensitive volumes", async (t) => {
	const { storage, project, root, projectId } = await workspace(t);
	for (const key of ["../etc", "..", "NUL:", "abc.exe", "/root", "a\\b", null]) {
		await assert.rejects(storage({ ...project, op: "get", key }));
	}
	for (const key of ["A", "a"]) await storage({ store: "sounds", op: "set", key, value: {} });
	assert.deepEqual((await storage({ store: "sounds", op: "list" })).sort(), ["A", "a"]);
	const other = randomUUID();
	await symlink(join(root, "Projects", projectId), join(root, "Projects", other), "junction");
	await assert.rejects(storage({ ...project, key: other, op: "get" }));
});
