// Locally verify the exact JPEG sequence used by the recognizer against independent source frame indices.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const root = fileURLToPath(new URL("../", import.meta.url));
const toolkit = resolve(root, "../OpenFilm-Ads/packages/openfilm");
const { videoFrames } = await import(
	pathToFileURL(join(toolkit, "studio/server/ad/media-analysis.mjs"))
);
process.env.PATH = join(toolkit, ".dev/tools/bin") + ":" + process.env.PATH;
const args = process.argv.slice(2);
if (!args.length || !process.env.OPENCUT_V02_FRAME_REPORT)
	throw Error("Supply input paths and OPENCUT_V02_FRAME_REPORT");
const report = [];
for (const path of args) {
	const data = JSON.parse(
		execFileSync(
			"ffprobe",
			[
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_entries",
				"format=duration:packet=pts_time",
				"-of",
				"json",
				path,
			],
			{ maxBuffer: 32 << 20 },
		),
	);
	const seconds = Number(data.format.duration),
		sourceTimes = data.packets
			.map((p) => Number(p.pts_time))
			.sort((a, b) => a - b);
	const frames = await videoFrames(
		path,
		0,
		seconds,
		new AbortController().signal,
	);
	const expected = sourceTimes.flatMap((t, i) =>
		i === 0 ||
		Math.floor((t + 1e-6) * 2) > Math.floor((sourceTimes[i - 1] + 1e-6) * 2) ||
		i === sourceTimes.length - 1
			? [i]
			: [],
	);
	assert.equal(frames.length, expected.length);
	const dir = await mkdtemp(join(tmpdir(), "opencut-reference-frames-"));
	try {
		function indicesExpression(indices) {
			if (indices.length === 1) return "eq(n," + indices[0] + ")";
			const mid = Math.floor(indices.length / 2);
			return (
				"(" +
				indicesExpression(indices.slice(0, mid)) +
				"+" +
				indicesExpression(indices.slice(mid)) +
				")"
			);
		}
		const filter =
			"select='" +
			indicesExpression(expected) +
			"',scale='min(768,iw)':'min(768,ih)':force_original_aspect_ratio=decrease";
		execFileSync("ffmpeg", [
			"-nostdin",
			"-v",
			"error",
			"-threads",
			"4",
			"-filter_threads",
			"2",
			"-i",
			path,
			"-vf",
			filter,
			"-q:v",
			"3",
			"-fps_mode",
			"passthrough",
			join(dir, "%05d.jpg"),
		]);
		const manifest = [];
		for (const [i, frame] of frames.entries()) {
			const t = sourceTimes[expected[i]];
			assert.ok(
				Math.abs(t - frame.atSec) < 0.000002 &&
					frame.atSec >= 0 &&
					frame.atSec < seconds,
			);
			const expectedBytes = await readFile(
				join(dir, String(i + 1).padStart(5, "0") + ".jpg"),
			);
			assert.ok(
				frame.bytes.equals(expectedBytes),
				"JPEG differs at source index " + expected[i],
			);
			manifest.push({
				sourceFrame: expected[i],
				atSec: frame.atSec,
				sha256: createHash("sha256").update(frame.bytes).digest("hex"),
			});
		}
		report.push({
			file: path.split("/").pop(),
			durationSec: seconds,
			decodedFrames: sourceTimes.length,
			sampleCount: frames.length,
			totalJpegBytes: frames.reduce((s, f) => s + f.bytes.length, 0),
			frames: manifest,
		});
		console.log(
			path.split("/").pop(),
			seconds,
			frames.length,
			manifest[0].atSec,
			manifest.at(-1).atSec,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
await writeFile(
	process.env.OPENCUT_V02_FRAME_REPORT,
	JSON.stringify(report, null, 2) + "\n",
);
