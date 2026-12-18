import { IndexedDBAdapter } from "./indexeddb-adapter";
import type { MediaAssetData } from "./types";

type Target =
	| { store: "projects" | "sounds" }
	| { store: "media"; projectId: string };
type FileInfo = { id: string; name: string; type: string };
type RecordSnapshot<T> = { value: T; revision: string };

// Keep the exact on-disk version out of the serialized document. Dates and
// structured data are allowed to change during editing, even before a save.
const revisions = new WeakMap<object, string>();

export function desktopRevision(record?: object) {
	return record && revisions.get(record);
}

export function desktopStorage() {
	return typeof window !== "undefined"
		? window.clippingDesktop?.storage
		: undefined;
}

const channelName = "clipping-desktop-projects";

export function watchDesktopProjects(refresh: () => void) {
	if (!desktopStorage()) return;
	const channel = new BroadcastChannel(channelName);
	channel.onmessage = refresh;
	window.addEventListener("focus", refresh);
	return () => {
		channel.close();
		window.removeEventListener("focus", refresh);
	};
}

// The Next.js server renders without a window. Choose the adapter in the client
// bundle where the desktop preload is installed before the first module runs.
type RecordOptions = { dbName: string; version?: number } & (
	| { storeName: "projects" | "saved-sounds" }
	| { storeName: "media-metadata"; projectId: string }
);

export function createRecordAdapter<T>(options: RecordOptions) {
	const storage = desktopStorage();
	if (!storage) return new IndexedDBAdapter<T>(options);
	const target: Target =
		options.storeName === "media-metadata"
			? { store: "media", projectId: options.projectId }
			: { store: options.storeName === "projects" ? "projects" : "sounds" };

	const snapshot = async (key: string) => {
		const item = await storage<RecordSnapshot<T> | null>({
			...target,
			op: "get",
			key,
		});
		if (item?.value && typeof item.value === "object") {
			revisions.set(item.value, item.revision);
		}
		return item;
	};

	const mutate = async ({
		key,
		op,
		value,
		validate,
	}: {
		key?: string;
		op: "set" | "remove" | "clear";
		value?: T;
		validate?: (current: T | undefined) => void;
	}) => {
		// Validation stays in the renderer. The main process rejects stale
		// snapshots so another window cannot change the value before commit.
		const current = key && validate ? await snapshot(key) : null;
		validate?.(current?.value);
		const revision = await storage<string>({
			...target,
			op,
			key,
			value,
			expected: validate ? (current?.revision ?? null) : undefined,
		});
		if (op === "set" && value && typeof value === "object") {
			revisions.set(value, revision);
		}
		if (target.store === "projects") {
			const channel = new BroadcastChannel(channelName);
			channel.postMessage(key);
			channel.close();
		}
	};

	return {
		async get(key: string) {
			return (await snapshot(key))?.value ?? null;
		},
		set: (args: {
			key: string;
			value: T;
			validate?: (current: T | undefined) => void;
		}) => mutate({ ...args, op: "set" }),
		// eslint-disable-next-line opencut/prefer-object-params -- Matches IndexedDBAdapter.remove.
		remove: (key: string, validate?: (current: T | undefined) => void) =>
			mutate({ key, validate, op: "remove" }),
		list: () => storage<string[]>({ ...target, op: "list" }),
		getAll: () => storage<T[]>({ ...target, op: "all" }),
		clear: () => mutate({ op: "clear" }),
	};
}

// Do not send entire videos through IPC. One immutable generation per save
// keeps the previous (metadata, bytes) pair valid until commit succeeds.
const chunkSize = 4 * 1024 * 1024;

export async function saveDesktopMedia({
	storage,
	projectId,
	file,
	metadata,
}: {
	storage: ClippingDesktop["storage"];
	projectId: string;
	file: File;
	metadata: MediaAssetData;
}) {
	const id = await storage<string>({ op: "begin" });
	try {
		for (let offset = 0; offset < file.size; offset += chunkSize) {
			const bytes = new Uint8Array(
				await file.slice(offset, offset + chunkSize).arrayBuffer(),
			);
			await storage({ op: "append", id, offset, bytes });
		}
		await storage({
			store: "media",
			op: "commit",
			projectId,
			key: metadata.id,
			id,
			value: metadata,
			filename: file.name,
			mime: file.type,
		});
	} catch (error) {
		await storage({ op: "abort", id }).catch(() => {});
		throw error;
	}
}

export async function loadDesktopMedia({
	storage,
	projectId,
	key,
}: {
	storage: ClippingDesktop["storage"];
	projectId: string;
	key: string;
}): Promise<[File | null, MediaAssetData | null]> {
	const target = { store: "media", projectId, key };
	const snapshot = await storage<{
		value: MediaAssetData;
		file: FileInfo;
	} | null>({ ...target, op: "get" });
	if (!snapshot) return [null, null];
	const { file, value } = snapshot;
	const parts: Blob[] = [];
	let offset = 0;
	while (offset < value.size) {
		const bytes = await storage<Uint8Array<ArrayBuffer>>({
			...target,
			op: "chunk",
			id: file.id,
			offset,
		});
		if (!bytes.byteLength) throw new Error("素材读取中断。");
		parts.push(new Blob([bytes]));
		offset += bytes.byteLength;
	}
	return [
		new File(parts, file.name, {
			type: file.type,
			lastModified: value.lastModified,
		}),
		value,
	];
}
