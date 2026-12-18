// bun test --preload ./script/evals/wasm-preload.mjs ./apps/web/src/services/storage
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopStorage } from "../../../../../rust/desktop/storage.mjs";
import { buildDefaultScene } from "@/timeline/scenes";
import { ZERO_MEDIA_TIME } from "@/wasm";
import { createRecordAdapter } from "./desktop-adapter";
import { IndexedDBAdapter } from "./indexeddb-adapter";
import { CURRENT_PROJECT_VERSION } from "./migrations";
import { StorageService } from "./service";

let root: string;
const previous = Object.getOwnPropertyDescriptor(globalThis, "window");

function openWorkspace() {
	const storage = createDesktopStorage(root);
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: { clippingDesktop: { storage } },
	});
	return new StorageService();
}

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "clipping-storage-"));
});

afterEach(async () => {
	if (previous) Object.defineProperty(globalThis, "window", previous);
	else Reflect.deleteProperty(globalThis, "window");
	await rm(root, { recursive: true, force: true });
});

async function createProject(service: StorageService) {
	const id = crypto.randomUUID();
	const scene = buildDefaultScene({ name: "主场景", isMain: true });
	await service.saveProject({
		project: {
			metadata: {
				id,
				name: "剪辑工程",
				createdAt: new Date(),
				updatedAt: new Date(),
				duration: ZERO_MEDIA_TIME,
			},
			scenes: [scene],
			currentSceneId: scene.id,
			settings: {
				fps: { numerator: 30, denominator: 1 },
				canvasSize: { width: 1080, height: 1920 },
				background: { type: "color", color: "#000000" },
			},
			version: CURRENT_PROJECT_VERSION,
		},
	});
	return id;
}

test("a regular browser still uses IndexedDB", () => {
	const adapter = createRecordAdapter({
		storeName: "projects",
		dbName: "video-editor-projects",
	});
	expect(adapter).toBeInstanceOf(IndexedDBAdapter);
});

test("a stale tab cannot overwrite a background edit or resurrect a deleted project", async () => {
	const service = openWorkspace();
	const id = await createProject(service);
	const tab = await service.loadProject({ id });
	const agent = await service.loadProject({ id });
	if (!tab || !agent) throw Error("Missing project");
	// Deliberately keep the same timestamp. The content revision must change.
	agent.project.scenes[0].name = "智能体新版本";
	await service.saveProject(agent);
	await expect(service.saveProject(tab)).rejects.toThrow("其他标签页");
	expect((await service.loadProject({ id }))?.project.scenes[0].name).toBe(
		"智能体新版本",
	);
	await service.deleteProject({ id });
	await expect(service.saveProject(agent)).rejects.toThrow("其他标签页");
	expect(await service.hasProject(id)).toBe(false);
});

test("media survives a restart with original bytes, filename and catalog association", async () => {
	const service = openWorkspace();
	const projectId = await createProject(service);
	const id = crypto.randomUUID();
	const bytes = new Uint8Array(4 * 1024 * 1024 + 16);
	bytes[0] = 7;
	bytes[bytes.length - 1] = 200;
	const file = new File([bytes], "原片.mp4", { type: "video/mp4" });
	await service.saveMediaAsset({
		projectId,
		mediaAsset: { id, name: file.name, file, type: "video" },
	});
	await service.linkAdLibraryAsset({
		projectId,
		mediaId: id,
		adLibraryAssetId: "catalog-1",
	});
	const reopened = openWorkspace();
	const [media] = await reopened.loadAllMediaAssets({ projectId });
	if (media.url) URL.revokeObjectURL(media.url);
	expect(media.file.name).toBe(file.name);
	expect(media.file.size).toBe(file.size);
	expect(media.file.type).toBe(file.type);
	expect(media.adLibraryAssetId).toBe("catalog-1");
	const restored = new Uint8Array(await media.file.arrayBuffer());
	expect(restored[0]).toBe(7);
	expect(restored[restored.length - 1]).toBe(200);
	await reopened.deleteProject({ id: projectId });
	await reopened.deleteProjectMedia({ projectId });
	expect(await reopened.listMediaMetadata(projectId)).toEqual([]);
});
