// Test a relocated install, so a missing package cannot silently resolve from
// the parent checkout. No existing projects, keys or network services needed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import desktop from "../src/server.cjs";

const source = process.argv[2]
	? resolve(process.argv[2])
	: resolve(import.meta.dirname, "../.stage/resources");
const temporary = mkdtempSync(join(tmpdir(), "Clipping 核验-"));
const resources = join(temporary, "resources");
let server;
try {
	for (const folder of ["runtime", "server"]) {
		cpSync(join(source, folder), join(resources, folder), {
			recursive: true,
			filter(file) {
				assert(!lstatSync(file).isSymbolicLink(), "Cannot package link: " + file);
				assert.doesNotMatch(basename(file), /^\.env|\.ai-settings\.json|\.sqlite$|\.pem$/i);
				return true;
			},
		});
	}

	const probe = createServer().listen(0, "127.0.0.1");
	await once(probe, "listening");
	const port = probe.address().port;
	probe.close();
	await once(probe, "close");
	server = await desktop.startServer(resources, temporary, port, () => {
		throw new Error("Server stopped unexpectedly");
	});
	const denied = await fetch(server.origin + "/api/health");
	assert.equal(denied.status, 403);
	// Malformed, local-only input exercises the lazy API routes without using
	// credentials, sending media or starting an actual agent run.
	for (const endpoint of ["rolling", "segment"]) {
		const response = await fetch(server.origin + "/api/ad-runtime/pi/" + endpoint, {
			method: "POST",
			headers: { "x-clipping-key": server.key, "content-type": "application/json" },
			body: "{}",
		});
		assert.equal(response.status, 422, "Failed to load Pi " + endpoint);
	}
	for (const path of ["/projects", "/api/ai-settings", "/api/ad-library/catalog", "/api/ad-runtime/pi"]) {
		const res = await fetch(server.origin + path, {
			headers: { "x-clipping-key": server.key },
			signal: AbortSignal.timeout(30000),
		});
		assert.equal(res.status, 200, "Unexpected status from " + path);
		if (path.startsWith("/api")) await res.json();
		else assert.match(await res.text(), /_next\/static/);
		console.log("OK", path);
	}

	const file = join(temporary, "测试.mp4");
	const run = (name, args) =>
		execFileSync(desktop.binary(resources, name), args, {
			encoding: "utf8",
			timeout: 30000,
			windowsHide: true,
		});
	run("ffmpeg", [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=s=128x96:d=1",
		"-f",
		"lavfi",
		"-i",
		"sine=duration=1",
		"-c:v",
		"libx264",
		"-c:a",
		"aac",
		file,
	]);
	const tracks = JSON.parse(
		run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "json", file]),
	);
	assert.deepEqual(
		tracks.streams.map((s) => s.codec_name),
		["h264", "aac"],
	);
	console.log("OK bundled FFmpeg and FFprobe");
} finally {
	await server?.stop();
	await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
