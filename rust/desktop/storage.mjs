/**
 * One instance per desktop workspace, owned by the main process. A renderer
 * supplies record IDs only. No request can choose a directory or filename.
 */
import { createHash, randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	open,
	readFile,
	readdir,
	rename,
	rm,
	rmdir,
	statfs,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";

const CHUNK_BYTES = 4 * 1024 * 1024;
const tokenPattern = /^[a-f0-9-]{36}$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");

// UUIDs remain human-readable. Other IDs (e.g. generated narration requests)
// must remain distinct on case-insensitive filesystems.
function name(key) {
	if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(key)) throw Error("无效的存储标识。");
	return tokenPattern.test(key) ? key : digest(key);
}

async function entry(path) {
	try {
		const info = await lstat(path);
		if (info.isSymbolicLink()) throw Error("工程目录不支持符号链接。");
		return info;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		return null;
	}
}

async function directory(path, create) {
	const info = await entry(path);
	if (info && !info.isDirectory()) throw Error("工程目录无效。");
	if (!info && create) await mkdir(path, { mode: 0o700 });
	return path;
}

async function names(path) {
	return (await entry(path)) ? readdir(path) : [];
}

async function discardEmpty(path) {
	try {
		await rmdir(path);
	} catch (error) {
		if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
	}
}

async function read(path) {
	if (!(await entry(path))) return null;
	const raw = await readFile(path, "utf8");
	return { value: JSON.parse(raw), revision: digest(raw) };
}

async function publish(path, value) {
	const tmp = path + "." + randomUUID() + ".tmp";
	const raw = JSON.stringify(value);
	try {
		await writeFile(tmp, raw, { flag: "wx", mode: 0o600, flush: true });
		await rename(tmp, path);
		return digest(raw);
	} finally {
		await rm(tmp, { force: true });
	}
}

function token(id) {
	if (typeof id !== "string" || !tokenPattern.test(id)) throw Error("无效的素材传输标识。");
	return id;
}

function checkSize(value) {
	if (!Number.isSafeInteger(value) || value < 0) throw Error("无效的素材大小。");
}

/** A single queue keeps read/compare/publish atomic across tabs and windows. */
export function createDesktopStorage(root) {
	const projects = join(root, "Projects");
	const uploads = join(root, ".uploads");
	let queue;
	async function initialize() {
		await mkdir(root, { recursive: true, mode: 0o700 });
		await directory(root, true);
		await directory(projects, true);
		await directory(uploads, true);
		// A quit during an upload cannot replace the last committed file.
		for (const filename of await names(uploads)) {
			if (/^[a-f0-9-]{36}\.part$/.test(filename)) await rm(join(uploads, filename));
		}
	}

	async function transfer({ op, id, offset, bytes }) {
		await directory(uploads, true);
		if (op === "begin") {
			const next = randomUUID();
			await writeFile(join(uploads, next + ".part"), "", { flag: "wx", mode: 0o600 });
			return next;
		}
		const path = join(uploads, token(id) + ".part");
		if (op === "abort") return rm(path, { force: true });
		checkSize(offset);
		if (
			!(bytes instanceof Uint8Array) ||
			bytes.length < 1 ||
			bytes.length > CHUNK_BYTES ||
			(await entry(path))?.size !== offset
		)
			throw Error("素材传输中断。");
		const file = await open(path, "a");
		try {
			await file.writeFile(bytes);
		} finally {
			await file.close();
		}
	}

	async function execute(req) {
		const { op, store, key, projectId, value } = req;
		await directory(root, true);
		if (op === "space") {
			const { bsize, bavail, blocks } = await statfs(root);
			return { free: bsize * bavail, total: bsize * blocks };
		}
		if (["begin", "append", "abort"].includes(op)) return transfer(req);
		if (!["projects", "media", "sounds"].includes(store)) throw Error("无效的存储类型。");
		const media = store === "media";
		const project = store === "projects";
		const create = op === "set" || op === "commit";
		await directory(projects, true);
		const parent = media ? await directory(join(projects, name(projectId)), false) : null;
		if (media && create && !(await entry(join(parent, "project.json")))) throw Error("工程已移除。");
		const dir = project
			? projects
			: await directory(media ? join(parent, "Media") : join(root, "Sounds"), create);
		const filePath = (id) => join(dir, token(id) + ".media");

		if (op === "list" || op === "all" || op === "clear") {
			const results = [];
			for (const filename of await names(dir)) {
				const stem = project ? filename : filename.replace(/\.json$/, "");
				if (!/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/.test(stem) || (!project && !filename.endsWith(".json")))
					continue;
				const path = project
					? join(await directory(join(dir, stem), false), "project.json")
					: join(dir, filename);
				const record = await read(path);
				if (!record) continue;
				const data = media ? record.value.metadata : record.value;
				if (name(data.id) !== stem) throw Error("工程文件与存储标识不匹配。");
				if (op === "clear") await execute({ op: "remove", store, projectId, key: data.id });
				else results.push(op === "list" ? data.id : data);
			}
			return results;
		}

		const path = project
			? join(await directory(join(dir, name(key)), create), "project.json")
			: join(dir, name(key) + ".json");
		const current = await read(path);
		const previous = media && current?.value.file;
		if (op === "get")
			return current && media ? { ...current, value: current.value.metadata, file: previous } : current;
		if (req.expected !== undefined && (current?.revision ?? null) !== req.expected)
			throw Error("工程已在其他窗口改变，请重新打开后再操作。");
		if (op === "remove") {
			if (!current) return;
			await rm(path);
			if (previous) await rm(filePath(previous.id), { force: true });
			if (project) await discardEmpty(join(projects, name(key)));
			if (media) {
				await discardEmpty(dir);
				await discardEmpty(parent);
			}
			return;
		}
		if (op === "set") {
			if (media && !previous) throw Error("素材已移除。");
			const record = { ...value, id: key };
			return publish(path, media ? { metadata: record, file: previous } : record);
		}
		if (media && op === "commit") {
			checkSize(value.size);
			await directory(uploads, false);
			const staging = join(uploads, token(req.id) + ".part");
			if ((await entry(staging))?.size !== value.size) throw Error("素材未传输完整。");
			const file = { id: req.id, name: String(req.filename), type: String(req.mime) };
			const target = filePath(req.id);
			await rename(staging, target);
			try {
				await publish(path, { metadata: { ...value, id: key }, file });
			} catch (error) {
				await rm(target, { force: true });
				throw error;
			}
			if (previous) await rm(filePath(previous.id), { force: true });
			return;
		}
		if (media && op === "chunk") {
			checkSize(req.offset);
			if (!previous || previous.id !== req.id) throw Error("素材已更改，请重新打开项目。");
			const source = filePath(previous.id);
			const size = current.value.metadata.size;
			checkSize(size);
			if ((await entry(source))?.size !== size || req.offset >= size) throw Error("素材缺失或不完整。");
			const file = await open(source, "r");
			try {
				const bytes = new Uint8Array(Math.min(CHUNK_BYTES, size - req.offset));
				const { bytesRead } = await file.read(bytes, 0, bytes.length, req.offset);
				if (!bytesRead) throw Error("素材读取中断。");
				return bytes.subarray(0, bytesRead);
			} finally {
				await file.close();
			}
		}
		throw Error("无效的存储请求。");
	}

	return (request) => {
		queue ??= initialize();
		const result = queue.then(() => execute(request));
		queue = result.catch(() => {});
		return result;
	};
}
