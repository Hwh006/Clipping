import { expect, test } from "bun:test";
import { SaveManager } from "../save-manager";

function createEditor(onSave?: (revision: number) => Promise<void>) {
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

	const manager = new SaveManager({ editor, debounceMs: 0 });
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
	const { manager, writes, edit } = createEditor(async (revision) => {
		if (revision !== 1) return;
		firstWrite.resolve();
		await releaseFirstWrite.promise;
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
