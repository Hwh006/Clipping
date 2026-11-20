import { IndexedDBAdapter } from "@/services/storage/indexeddb-adapter";
import type { StorageMigration } from "./base";
import type { ProjectRecord } from "./transformers/types";
import { getProjectId, isRecord } from "./transformers/utils";

export interface StorageMigrationResult {
	migratedCount: number;
}

export interface MigrationProgress {
	isMigrating: boolean;
	fromVersion: number | null;
	toVersion: number | null;
	projectName: string | null;
}

const MIN_MIGRATION_DISPLAY_MS = 1000;

interface MigrationOptions {
	migrations: StorageMigration[];
	onProgress?: (progress: MigrationProgress) => void;
}

export async function runStorageMigrations(
	options: MigrationOptions,
): Promise<StorageMigrationResult> {
	try {
		return await migrateProjects(options);
	} finally {
		options.onProgress?.({
			isMigrating: false,
			fromVersion: null,
			toVersion: null,
			projectName: null,
		});
	}
}

async function migrateProjects({
	migrations,
	onProgress,
}: MigrationOptions): Promise<StorageMigrationResult> {
	const projectsAdapter = new IndexedDBAdapter<ProjectRecord>({
		dbName: "video-editor-projects",
		storeName: "projects",
	});

	const projects = await projectsAdapter.getAll();

	const orderedMigrations = [...migrations].sort((a, b) => a.from - b.from);
	let migratedCount = 0;
	let migrationStartTime: number | null = null;

	for (const project of projects) {
		if (typeof project !== "object" || project === null) {
			continue;
		}

		let projectRecord = project;
		const projectId = getProjectId({ project: projectRecord });
		if (!projectId) {
			continue;
		}

		let currentVersion = getProjectVersion({ project: projectRecord });
		const targetVersion = orderedMigrations.at(-1)?.to ?? currentVersion;

		if (currentVersion >= targetVersion) {
			continue;
		}

		// Track when we first showed the migration dialog
		if (migrationStartTime === null) {
			migrationStartTime = Date.now();
		}

		const projectName = getProjectName({ project: projectRecord });
		onProgress?.({
			isMigrating: true,
			fromVersion: currentVersion,
			toVersion: targetVersion,
			projectName,
		});

		let retriedAfterChange = false;
		while (currentVersion < targetVersion) {
			const migration = orderedMigrations.find(
				(step) => step.from === currentVersion,
			);
			if (!migration) break;

			const result = await migration.run({
				projectId,
				project: structuredClone(projectRecord),
			});

			if (result.skipped) {
				break;
			}

			// The transform can await other databases. Check its entire input
			// again in the same transaction that would publish its output.
			const sourceChanged = new Error("迁移期间工程已变更。");
			try {
				await projectsAdapter.set({
					key: projectId,
					value: result.project,
					validate: (current) => {
						if (!sameStoredValue({ left: current, right: projectRecord }))
							throw sourceChanged;
					},
				});
			} catch (error) {
				if (error !== sourceChanged) throw error;
				const latest = await projectsAdapter.get(projectId);
				if (!latest) break;
				projectRecord = latest;
				currentVersion = getProjectVersion({ project: latest });
				if (currentVersion >= targetVersion) break;
				if (retriedAfterChange) {
					throw new Error(
						"工程仍在另一处更新，旧数据已保留。请关闭其他编辑窗口后刷新页面，重试升级。",
					);
				}
				retriedAfterChange = true;
				continue;
			}
			migratedCount++;
			currentVersion = migration.to;
			projectRecord = result.project;
		}
	}

	// Ensure dialog is visible for minimum time so users can see it
	if (migrationStartTime !== null) {
		const elapsed = Date.now() - migrationStartTime;
		if (elapsed < MIN_MIGRATION_DISPLAY_MS) {
			await new Promise((resolve) =>
				setTimeout(resolve, MIN_MIGRATION_DISPLAY_MS - elapsed),
			);
		}
	}

	return { migratedCount };
}

// Project records contain plain structured data. Compare own keys as well as
// values so an absent field and a stored undefined are distinguishable.
function sameStoredValue({
	left,
	right,
}: {
	left: unknown;
	right: unknown;
}): boolean {
	if (Object.is(left, right)) return true;
	if (left instanceof Date || right instanceof Date)
		return (
			left instanceof Date &&
			right instanceof Date &&
			Object.is(left.getTime(), right.getTime())
		);
	if (!isRecord(left) || !isRecord(right)) return false;
	if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right))
		return false;
	if (Array.isArray(left)) {
		if (!Array.isArray(right) || left.length !== right.length) return false;
	} else if (Object.getPrototypeOf(left) !== Object.prototype) {
		return false;
	}
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every(
			(key) =>
				Object.hasOwn(right, key) &&
				sameStoredValue({ left: left[key], right: right[key] }),
		)
	);
}

function getProjectVersion({ project }: { project: ProjectRecord }): number {
	const versionValue = project.version;

	// v2 and up - has explicit version field
	if (typeof versionValue === "number") {
		return versionValue;
	}

	// v1 - has scenes array
	const scenesValue = project.scenes;
	if (Array.isArray(scenesValue) && scenesValue.length > 0) {
		return 1;
	}

	// v0 - no scenes
	return 0;
}

function getProjectName({
	project,
}: {
	project: ProjectRecord;
}): string | null {
	const metadata = project.metadata;
	if (isRecord(metadata) && typeof metadata.name === "string") {
		return metadata.name;
	}

	// v0 had name directly on project
	if (typeof project.name === "string") {
		return project.name;
	}

	return null;
}
