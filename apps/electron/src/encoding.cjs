"use strict";

const { execFile, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { appendFile, mkdtemp, rename, rm, stat } = require("node:fs/promises");
const { basename, dirname, extname, isAbsolute, join } = require("node:path");
const { promisify } = require("node:util");

const run = promisify(execFile);
const processOptions = { windowsHide: true, timeout: 30_000 };

function startFfmpeg(job, ffmpegPath) {
	const child = spawn(ffmpegPath, job.args, {
		cwd: job.dir,
		windowsHide: true,
		stdio: ["pipe", "ignore", "pipe"],
	});
	job.child = child;
	let message = "";
	child.stderr.on("data", (data) => {
		message = (message + data).slice(-4096);
	});
	// A failed encoder can close the pipe before acknowledging the next frame.
	// Observe both streams and defer reporting until the IPC caller awaits us.
	job.closed = new Promise((resolve) => {
		const failed = (error) => {
			message ||= error.message;
		};
		child.on("error", failed);
		child.stdin.on("error", failed);
		child.once("close", (code) => {
			resolve(code === 0 ? null : new Error(message || "MP4 编码失败"));
		});
	});
}

function bytes(data) {
	if (!(data instanceof ArrayBuffer)) throw new Error("无效的导出数据");
	return new Uint8Array(data);
}

async function writeFrame(job, ffmpegPath, data) {
	const rgba = bytes(data);
	if (rgba.length !== job.frameSize || job.frames >= job.frameCount) {
		throw new Error("画面尺寸或帧数与导出设置不一致");
	}
	if (!job.child) {
		if (job.audioBytes !== job.expectedAudio) throw new Error("音频数据不完整");
		startFfmpeg(job, ffmpegPath);
	}
	const input = job.child.stdin;
	await new Promise((resolve, reject) => {
		input.write(rgba, (error) => (error ? reject(error) : resolve()));
	});
	job.frames++;
}

async function verify(job, ffmpegPath) {
	if (!job.child || job.frames !== job.frameCount) throw new Error("视频帧不完整");
	job.child.stdin.end();
	const error = await job.closed;
	if (error) throw error;
	// Validate by decoding actual media, including AAC if the timeline provided it.
	await run(
		ffmpegPath,
		[
			"-v",
			"error",
			"-nostdin",
			"-xerror",
			"-abort_on",
			"empty_output_stream",
			"-i",
			"video.mp4",
			"-map",
			"0:v:0",
			...(job.audioBytes ? ["-map", "0:a:0"] : []),
			"-t",
			"0.2",
			"-f",
			"null",
			"-",
		],
		{ ...processOptions, cwd: job.dir },
	);
	const { size } = await stat(join(job.dir, "video.mp4"));
	job.verified = true;
	return { bytes: size, filename: basename(job.destination), encoder: job.encoder };
}

// Only the main process sees a filesystem path. Each renderer can hold one
// in-progress job, published atomically after the editor confirms the revision.
function createEncoder({ encoderPath, ffmpegPath, dialog }) {
	const jobs = new Map();

	async function begin(sender, request) {
		if (jobs.has(sender)) throw new Error("当前项目已有导出任务");
		if (!isAbsolute(encoderPath) || !isAbsolute(ffmpegPath)) {
			throw new Error("未安装本地编码器");
		}
		const { width, height, numerator, denominator, quality, sampleRate, channels, samples, frameCount } =
			request;
		if (
			![width, height, numerator, denominator, sampleRate, channels, samples, frameCount].every(
				(n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
			) ||
			typeof quality !== "string" ||
			quality.length > 12 ||
			!frameCount ||
			!!channels !== !!samples
		) {
			throw new Error("无效的导出设置");
		}
		const job = {
			id: randomUUID(),
			frames: 0,
			frameCount,
			frameSize: width * height * 4,
			audioBytes: 0,
			expectedAudio: samples * channels * 4,
			busy: true,
		};
		jobs.set(sender, job);
		const dispose = async () => {
			if (jobs.get(sender) === job) jobs.delete(sender);
			for (const name of ["destroyed", "render-process-gone", "did-navigate"]) {
				sender.removeListener(name, abandon);
			}
			if (job.child && job.child.exitCode === null) {
				job.child.kill();
				await job.closed;
			}
			if (job.dir) await rm(job.dir, { recursive: true, force: true, maxRetries: 3 });
		};
		job.dispose = dispose;
		const abandon = () => void dispose().catch(console.error);
		for (const name of ["destroyed", "render-process-gone", "did-navigate"]) {
			sender.once(name, abandon);
		}
		try {
			const title = String(request.name || "Clipping")
				.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
				.slice(0, 80);
			const selection = await dialog.showSaveDialog({
				title: "导出 MP4",
				defaultPath: title + ".mp4",
				filters: [{ name: "MP4", extensions: ["mp4"] }],
			});
			if (selection.canceled || !selection.filePath || jobs.get(sender) !== job) {
				await dispose();
				return null;
			}
			job.destination = selection.filePath;
			if (extname(job.destination).toLowerCase() !== ".mp4") {
				throw new Error("请以 .mp4 文件名保存");
			}
			const { stdout } = await run(
				encoderPath,
				[ffmpegPath, width, height, numerator, denominator, quality, sampleRate, channels, frameCount].map(
					String,
				),
				processOptions,
			);
			job.args = stdout.trimEnd().split(/\r?\n/);
			job.encoder = job.args[job.args.indexOf("-c:v") + 1];
			job.dir = await mkdtemp(join(dirname(job.destination), ".clipping-"));
			if (jobs.get(sender) !== job) {
				await dispose();
				return null;
			}
			job.busy = false;
			return job.id;
		} catch (error) {
			await dispose();
			throw error;
		}
	}

	return async ({ sender }, request) => {
		if (request.action === "begin") return begin(sender, request);
		const job = jobs.get(sender);
		if (!job || job.id !== request.id || job.busy) throw new Error("导出任务不可用");
		job.busy = true;
		try {
			if (request.action === "discard") return await job.dispose();
			if (request.action === "save" && job.verified) {
				await rename(join(job.dir, "video.mp4"), job.destination);
				return await job.dispose();
			}
			if (job.verified) throw new Error("此任务已编码完成");
			switch (request.action) {
				case "audio": {
					const data = bytes(request.data);
					if (
						job.child ||
						!data.length ||
						data.length > 1024 * 1024 ||
						job.audioBytes + data.length > job.expectedAudio
					) {
						throw new Error("无效的音频数据");
					}
					await appendFile(join(job.dir, "audio.pcm"), data);
					job.audioBytes += data.length;
					return;
				}
				case "frame":
					return await writeFrame(job, ffmpegPath, request.data);
				case "finish":
					return await verify(job, ffmpegPath);
				default:
					throw new Error("无效的导出操作");
			}
		} catch (error) {
			await job.dispose();
			throw error;
		} finally {
			job.busy = false;
		}
	};
}

module.exports = { createEncoder };
