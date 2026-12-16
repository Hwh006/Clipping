import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { mediaExecutable } from "./engine/ffmpeg.mjs";

const exec = promisify(execFile);
const pending = new Map();
// Only decode one original at a time while a large grid comes into view.
let ready = Promise.resolve();

export async function firstFrame({ cacheDir, assetId, source }) {
	const path = join(cacheDir, assetId + ".jpg");
	try {
		await access(path);
		return path;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}

	if (pending.has(path)) return pending.get(path);
	const generate = ready.then(async () => {
		await mkdir(cacheDir, { recursive: true });
		const temp = join(cacheDir, randomUUID() + ".jpg");
		try {
			await exec(mediaExecutable("ffmpeg"), [
				"-nostdin", "-loglevel", "error", "-threads", "1", "-i", source,
				"-map", "0:v:0", "-frames:v", "1", "-vf",
				"scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease",
				"-q:v", "3", "-threads", "1", temp,
			], { timeout: 30000, windowsHide: true });
			await rename(temp, path);
			return path;
		} catch (error) {
			if (error.code === "ENOENT")
				throw Object.assign(new Error("找不到 FFmpeg，请检查 FFMPEG_PATH 或系统 PATH。"), { status: 503 });
			throw Object.assign(new Error("无法读取素材首帧，请检查原文件和 FFmpeg。"), { status: 422 });
		} finally {
			await rm(temp, { force: true });
		}
	}).finally(() => pending.delete(path));
	pending.set(path, generate);
	ready = generate.catch(() => {});
	return generate;
}
