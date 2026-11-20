import type { ExportOptions } from "@/export";
import type { MediaAsset } from "@/media/types";
import type { CutExportSnapshot } from "./export";

type Scope = [projectId: string, sceneId: string];
type Outcome = "rendered" | "cancelled" | "failed";
export interface AdExportJob {
	scope: Scope;
	id: string;
	revision: string;
	filename: string;
	options: ExportOptions;
	confirmedAt: number;
	operationId?: string;
	state: "ready" | "rendering" | Outcome;
	attempt?: string;
	detail?: string;
}
type SourceAudio =
	| { url: string; file: Blob }
	| { url: string; rate: number; channels: Float32Array[] };
interface StoredInput extends CutExportSnapshot {
	jobId: string;
	libraryAudio: SourceAudio[];
}
const DB_NAME = "opencut-confirmed-ad-exports";
let pending: Promise<IDBDatabase> | undefined;
function openDb() {
	if (!pending)
		pending = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(DB_NAME, 1);
			request.onupgradeneeded = () => {
				request.result.createObjectStore("jobs");
				request.result.createObjectStore("inputs");
			};
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => {
					db.close();
					pending = undefined;
				};
				resolve(db);
			};
			request.onerror = () => {
				pending = undefined;
				reject(request.error);
			};
		});
	return pending;
}
function stored<T>(request: IDBRequest<T>) {
	return new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}
function committed(tx: IDBTransaction) {
	return new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = () =>
			reject(tx.error || new Error("保存已确认版本的事务已取消。"));
	});
}
function quotaMessage(error: unknown) {
	if (error instanceof DOMException && error.name === "QuotaExceededError")
		return new Error(
			"浏览器存储空间不足，无法保存此次导出版本。可释放本机空间后重试。",
		);
	return error;
}
export async function getAdExportJob(
	scope: Scope,
): Promise<AdExportJob | undefined> {
	const db = await openDb();
	return stored(db.transaction("jobs").objectStore("jobs").get(scope));
}
async function freezeInput({
	snapshot,
	jobId,
	includeAudio,
}: {
	snapshot: CutExportSnapshot;
	jobId: string;
	includeAudio: boolean;
}): Promise<StoredInput> {
	const sources = new Map<string, SourceAudio>();
	const tracks = {
		...snapshot.tracks,
		audio: snapshot.tracks.audio.map((track) => ({
			...track,
			elements: track.elements.map((el) => {
				const { buffer, ...rest } = el;
				if (
					includeAudio &&
					el.sourceType === "library" &&
					buffer &&
					!sources.has(el.sourceUrl)
				) {
					sources.set(el.sourceUrl, {
						url: el.sourceUrl,
						rate: buffer.sampleRate,
						channels: Array.from(
							{ length: buffer.numberOfChannels },
							(_, channel) => new Float32Array(buffer.getChannelData(channel)),
						),
					});
				}
				return rest;
			}),
		})),
	};
	for (const track of tracks.audio)
		for (const el of track.elements) {
			if (
				!includeAudio ||
				el.sourceType !== "library" ||
				sources.has(el.sourceUrl)
			)
				continue;
			const response = await fetch(el.sourceUrl);
			if (!response.ok)
				throw new Error("无法保存确认版引用的音频「" + el.name + "」。");
			const file = await response.blob();
			if (!file.size) throw new Error("确认版音频文件为空。");
			sources.set(el.sourceUrl, { url: el.sourceUrl, file });
		}
	const mediaAssets = snapshot.mediaAssets.map((asset) => {
		// IndexedDB persists the actual File. Browser-session object URLs and preview thumbnails are not render input.
		const { url, thumbnailUrl, ...data } = asset;
		if (!(data.file instanceof Blob) || !data.file.size)
			throw new Error("缺少确认版素材「" + asset.name + "」的文件内容。");
		return data;
	});
	return {
		jobId,
		tracks: structuredClone(tracks),
		mediaAssets,
		settings: snapshot.settings,
		revision: snapshot.revision,
		filename: snapshot.filename,
		libraryAudio: [...sources.values()],
	};
}
export async function confirmAdExport({
	scope,
	snapshot,
	options,
	expectedId,
	operationId,
}: {
	scope: Scope;
	snapshot: CutExportSnapshot;
	options: ExportOptions;
	expectedId: string | null;
	operationId?: string;
}) {
	const job: AdExportJob = {
		scope,
		id: crypto.randomUUID(),
		confirmedAt: Date.now(),
		operationId,
		revision: snapshot.revision,
		filename: snapshot.filename,
		options: structuredClone(options),
		state: "ready",
	};
	const input = await freezeInput({
		snapshot,
		jobId: job.id,
		includeAudio: options.includeAudio ?? true,
	});
	const db = await openDb();
	// An atomic replacement keeps the previous confirmed job usable when a Blob write or quota check fails.
	const tx = db.transaction(["jobs", "inputs"], "readwrite");
	const done = committed(tx);
	try {
		const head = await stored<AdExportJob | undefined>(
			tx.objectStore("jobs").get(scope),
		);
		if ((head?.id ?? null) !== expectedId)
			throw new Error("另一窗口已确认新版本，请重新打开导出面板。");
		tx.objectStore("inputs").put(input, scope);
		tx.objectStore("jobs").put(job, scope);
		await done;
		return job;
	} catch (error) {
		try {
			tx.abort();
		} catch {}
		await done.catch(() => {});
		throw quotaMessage(error);
	}
}
function hydrate({
	input,
	includeAudio,
}: {
	input: StoredInput;
	includeAudio: boolean;
}): CutExportSnapshot {
	const snapshot: CutExportSnapshot = {
		tracks: input.tracks,
		settings: input.settings,
		revision: input.revision,
		filename: input.filename,
		mediaAssets: [],
		resourceUrls: [],
	};
	try {
		for (const data of input.mediaAssets) {
			const asset: MediaAsset = {
				...data,
				url: URL.createObjectURL(data.file),
			};
			snapshot.mediaAssets.push(asset);
		}
		const sounds = new Map<string, { url?: string; buffer?: AudioBuffer }>();
		for (const sound of input.libraryAudio) {
			if ("file" in sound) {
				const url = URL.createObjectURL(sound.file);
				snapshot.resourceUrls!.push(url);
				sounds.set(sound.url, { url });
			} else {
				const buffer = new AudioBuffer({
					numberOfChannels: sound.channels.length,
					length: sound.channels[0].length,
					sampleRate: sound.rate,
				});
				sound.channels.forEach((channel, i) =>
					buffer.getChannelData(i).set(channel),
				);
				sounds.set(sound.url, { buffer });
			}
		}
		for (const track of snapshot.tracks.audio)
			for (const el of track.elements) {
				if (!includeAudio || el.sourceType !== "library") continue;
				const source = sounds.get(el.sourceUrl);
				if (!source) throw new Error("确认版缺少音频输入。");
				if (source.url) el.sourceUrl = source.url;
				if (source.buffer) el.buffer = source.buffer;
			}
		return snapshot;
	} catch (error) {
		releaseAdExport(snapshot);
		throw error;
	}
}
export async function beginAdExport({
	scope,
	jobId,
}: {
	scope: Scope;
	jobId: string;
}) {
	const db = await openDb(),
		tx = db.transaction(["jobs", "inputs"], "readwrite");
	const done = committed(tx);
	try {
		const [head, input] = await Promise.all([
			stored<AdExportJob | undefined>(tx.objectStore("jobs").get(scope)),
			stored<StoredInput | undefined>(tx.objectStore("inputs").get(scope)),
		]);
		if (head?.id !== jobId || input?.jobId !== jobId)
			throw new Error("已确认版本已更换或素材快照缺失，请重新打开导出面板。");
		const job: AdExportJob = {
			...head,
			state: "rendering",
			attempt: crypto.randomUUID(),
			detail: undefined,
		};
		tx.objectStore("jobs").put(job, scope);
		await done;
		try {
			return {
				job,
				snapshot: hydrate({
					input,
					includeAudio: job.options.includeAudio ?? true,
				}),
			};
		} catch (e) {
			await finishAdExport({
				job,
				state: "failed",
				detail: "恢复已确认的媒体失败，请重新确认当前时间线。",
			});
			throw e;
		}
	} catch (error) {
		await done.catch(() => {});
		throw quotaMessage(error);
	}
}
/** A stale attempt cannot mark a more recent confirmation as successful. */
export async function finishAdExport({
	job,
	state,
	detail,
}: {
	job: AdExportJob;
	state: Outcome;
	detail?: string;
}): Promise<AdExportJob | undefined> {
	const db = await openDb(),
		tx = db.transaction("jobs", "readwrite"),
		done = committed(tx);
	try {
		const head = await stored<AdExportJob | undefined>(
			tx.objectStore("jobs").get(job.scope),
		);
		if (head?.id !== job.id || head.attempt !== job.attempt) {
			await done;
			return;
		}
		const updated = { ...head, state, detail };
		tx.objectStore("jobs").put(updated, job.scope);
		await done;
		return updated;
	} catch (error) {
		await done.catch(() => {});
		throw quotaMessage(error);
	}
}

export function releaseAdExport(snapshot?: CutExportSnapshot) {
	for (const url of snapshot?.resourceUrls ?? []) URL.revokeObjectURL(url);
	for (const asset of snapshot?.mediaAssets ?? [])
		if (asset.url) URL.revokeObjectURL(asset.url);
}
