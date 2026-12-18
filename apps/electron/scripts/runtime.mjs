// Native tools run as separate processes. Use the same target builds as
// https://github.com/openfilm/openfilm/tree/v0.5.7/apps/desktop, with the
// distribution checksums pinned here rather than trusting a mutable "latest".
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

const nodeVersion = "24.22.3";
const nodeDist = `https://nodejs.org/dist/v${nodeVersion}`;
const shaka = "https://github.com/shaka-project/static-ffmpeg-binaries/releases/download/n8.1.2-1";
const gyan = "https://github.com/GyanD/codexffmpeg/releases/download/9.0.2";

function checksum(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function download(cache, url, sha256) {
	const path = join(cache, basename(url));
	if (existsSync(path) && checksum(path) === sha256) return path;
	console.log("Fetching", url);
	const temporary = path + "." + process.pid;
	try {
		execFileSync(
			process.platform === "win32" ? "curl.exe" : "curl",
			[
				"-q",
				"--proto",
				"=https",
				"--fail",
				"--location",
				"--silent",
				"--show-error",
				"--retry",
				"3",
				"--max-time",
				"600",
				"--speed-limit",
				"1",
				"--speed-time",
				"60",
				"--output",
				temporary,
				url,
			],
			{ stdio: "inherit", windowsHide: true },
		);
		if (checksum(temporary) !== sha256) throw new Error(`Invalid SHA-256: ${url}`);
		renameSync(temporary, path);
		return path;
	} finally {
		rmSync(temporary, { force: true });
	}
}

// macOS and Windows both include libarchive's tar. Read specific entries only.
function extract(archive, entry, destination) {
	const bytes = execFileSync(process.platform === "win32" ? "tar.exe" : "tar", ["-xOf", archive, entry], {
		windowsHide: true,
		maxBuffer: 180 * 1024 * 1024,
	});
	if (!bytes.length) throw new Error(`Empty file: ${entry}`);
	writeFileSync(destination, bytes);
}

export function prepareRuntime({ cache, runtime, target }) {
	if (!["darwin-arm64", "win32-x64"].includes(target)) {
		throw new Error(`Clipping does not ship binaries for ${target}`);
	}
	const windows = target === "win32-x64";
	mkdirSync(cache, { recursive: true });
	mkdirSync(runtime, { recursive: true });
	const node = `node-v${nodeVersion}-${windows ? "win-x64" : "darwin-arm64"}`;
	const archive = download(
		cache,
		`${nodeDist}/${node}.${windows ? "zip" : "tar.gz"}`,
		windows
			? "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"
			: "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd",
	);
	extract(archive, `${node}/LICENSE`, join(runtime, "LICENSE-node.txt"));
	extract(
		archive,
		`${node}/${windows ? "node.exe" : "bin/node"}`,
		join(runtime, windows ? "node.exe" : "node"),
	);

	if (windows) {
		const ff = "ffmpeg-9.0.2-essentials_build";
		const zip = download(
			cache,
			`${gyan}/${ff}.zip`,
			"60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba",
		);
		for (const name of ["ffmpeg.exe", "ffprobe.exe"]) {
			extract(zip, `${ff}/bin/${name}`, join(runtime, name));
		}
		extract(zip, `${ff}/LICENSE`, join(runtime, "LICENSE-ffmpeg.txt"));
		extract(zip, `${ff}/README.txt`, join(runtime, "README-ffmpeg.txt"));
	} else {
		for (const [tool, sha256] of Object.entries({
			ffmpeg: "e7b9fcd97f95f333512d6e8b8ac24d9dbc08f189f36047695499bd7b57214b22",
			ffprobe: "ded4c698b8ff38d0bc1fd30fcc5e768dc46f58bc15a8dfd61f98615ba49cde5c",
		})) {
			copyFileSync(download(cache, `${shaka}/${tool}-osx-arm64`, sha256), join(runtime, tool));
		}
		copyFileSync(
			download(
				cache,
				"https://raw.githubusercontent.com/FFmpeg/FFmpeg/n8.1.2/COPYING.GPLv3",
				"8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903",
			),
			join(runtime, "LICENSE-ffmpeg.txt"),
		);
		for (const tool of ["node", "ffmpeg", "ffprobe"]) chmodSync(join(runtime, tool), 0o755);
	}

	const version = windows ? "9.0.2" : "8.1.2";
	writeFileSync(
		join(runtime, "SOURCES.txt"),
		[
			`Node.js ${nodeVersion}: ${nodeDist}/node-v${nodeVersion}.tar.gz`,
			`FFmpeg and FFprobe ${version} (GPLv3): https://ffmpeg.org/releases/ffmpeg-${version}.tar.xz`,
			windows
				? "Windows essentials build: https://www.gyan.dev/ffmpeg/builds/"
				: "macOS static build: https://github.com/shaka-project/static-ffmpeg-binaries/tree/n8.1.2-1",
			`Binary distribution: ${windows ? gyan : shaka}`,
			"",
		].join("\n"),
	);
}
