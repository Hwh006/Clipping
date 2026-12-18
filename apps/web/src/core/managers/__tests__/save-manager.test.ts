import { expect, test } from "bun:test";
import { SaveManager } from "../save-manager";

function createEditor({
	onSave,
	requireSuccessfulSave = false,
}: {
	onSave?: (revision: number) => Promise<void>;
	requireSuccessfulSave?: boolean;
} = {}) {
	let active: { metadata: { id: string } } | null = {
		metadata: { id: "first-project" },
	};
	let revision = 0;
	const writes: Array<{ projectId: string; revision: number }> = [];
	const getActive = () => {
		if (!active) throw new Error("No active project");
		return active;
	};
	const subscribe = () => () => {};
	const editor = {
		scenes: { subscribe },
		timeline: { subscribe },
		project: {
			getActive,
			getActiveOrNull: () => active,
			getIsLoading: () => false,
			getMigrationState: () => ({ isMigrating: false }),
			saveCurrentProject: async () => {
				writes.push({ projectId: getActive().metadata.id, revision });
				await onSave?.(revision);
			},
		},
	};

	const manager = new SaveManager({ editor, debounceMs: 0, requireSuccessfulSave });
	return {
		manager,
		writes,
		setActive(projectId: string | null) {
			active = projectId ? { metadata: { id: projectId } } : null;
		},
		edit() {
			revision++;
			manager.markDirty();
		},
	};
}

function allowScheduledSave() {
	return new Promise<void>((resolve) => setTimeout(resolve, 10));
}

test("ignores a debounced save when the project has closed", async () => {
	const { manager, writes, setActive, edit } = createEditor();
	edit();
	setActive(null);
	await allowScheduledSave();
	expect(writes).toEqual([]);
	expect(manager.getIsDirty()).toBe(false);
});

test("does not apply a pending save to a different project during a switch", async () => {
	const { manager, writes, setActive, edit } = createEditor();
	edit();
	manager.pause();
	setActive("second-project");
	await allowScheduledSave();
	expect(writes).toEqual([]);

	manager.resume();
	await allowScheduledSave();
	expect(writes).toEqual([]);
	expect(manager.getIsDirty()).toBe(false);
	edit();
	await allowScheduledSave();
	expect(writes).toEqual([{ projectId: "second-project", revision: 2 }]);
});

test("flush waits for an in-flight save and persists the latest edit", async () => {
	const firstWrite = Promise.withResolvers<void>();
	const releaseFirstWrite = Promise.withResolvers<void>();
	const { manager, writes, edit } = createEditor({
		async onSave(revision) {
			if (revision !== 1) return;
			firstWrite.resolve();
			await releaseFirstWrite.promise;
		},
	});

	edit();
	await firstWrite.promise;
	edit();
	const flush = manager.flush();
	await allowScheduledSave();
	expect(writes).toEqual([{ projectId: "first-project", revision: 1 }]);
	releaseFirstWrite.resolve();
	await flush;

	expect(writes).toEqual([
		{ projectId: "first-project", revision: 1 },
		{ projectId: "first-project", revision: 2 },
	]);
	expect(manager.getIsDirty()).toBe(false);
});

test("desktop autosave failures stay dirty and block closing until a successful retry", async () => {
	let offline = true;
	const { manager, writes, edit } = createEditor({
		requireSuccessfulSave: true,
		async onSave() {
			if (offline) throw new Error("disk full");
		},
	});
	edit();
	await allowScheduledSave();
	expect(manager.getIsDirty()).toBe(true);
	expect(writes).toHaveLength(1);
	await expect(manager.flush()).rejects.toThrow("disk full");
	expect(manager.getIsDirty()).toBe(true);
	offline = false;
	await manager.flush();
	expect(manager.getIsDirty()).toBe(false);
	expect(writes).toHaveLength(3);
});
