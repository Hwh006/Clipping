"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { execFileSync } = require("node:child_process");
const { mkdtemp, readdir, rm, writeFile, readFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createEncoder } = require("../src/encoding.cjs");

const base = {
	action: "begin",
	name: "样片",
	width: 320,
	height: 180,
	numerator: 24,
	denominator: 1,
	quality: "high",
	frameCount: 24,
	sampleRate: 48000,
	samples: 48000,
	channels: 2,
};

test("reject invalid metadata and allow cancelling the native dialog", async () => {
	const sender = new EventEmitter();
	const encode = createEncoder({
		encoderPath: process.execPath,
		ffmpegPath: process.execPath,
		dialog: { showSaveDialog: async () => ({ canceled: true }) },
	});
	await assert.rejects(encode({ sender }, { ...base, width: "1\n-i" }), /设置/);
	assert.equal(await encode({ sender }, base), null);
	assert.equal(sender.listenerCount("destroyed"), 0);
});

const encoderPath = process.env.CLIPPING_ENCODER_PATH;
const ffmpegPath = process.env.FFMPEG_PATH;
const skip = !encoderPath || !ffmpegPath ? "Set CLIPPING_ENCODER_PATH and FFMPEG_PATH" : false;

test("encode RGBA + PCM, verify the MP4, publish only on save", { skip }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "clipping test-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const filePath = join(dir, "样片.mp4");
	await writeFile(filePath, "previous");
	const encode = createEncoder({
		encoderPath,
		ffmpegPath,
		dialog: { showSaveDialog: async () => ({ filePath }) },
	});
	const sender = new EventEmitter();
	const id = await encode({ sender }, base);
	await assert.rejects(encode({ sender: new EventEmitter() }, { action: "discard", id }));
	const pcm = new Float32Array(48000 * 2);
	for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(((i >> 1) * Math.PI) / 48) * 0.25;
	await encode({ sender }, { action: "audio", id, data: pcm.buffer });
	const pixels = new Uint8ClampedArray(base.width * base.height * 4);
	for (let i = 0; i < base.frameCount; i++) {
		pixels.fill(i * 10);
		await encode({ sender }, { action: "frame", id, data: pixels.buffer });
	}
	const result = await encode({ sender }, { action: "finish", id });
	t.diagnostic(result.encoder);
	assert.equal(result.filename, "样片.mp4");
	assert.ok(result.bytes > 5000);
	assert.equal(await readFile(filePath, "utf8"), "previous");
	await encode({ sender }, { action: "save", id });
	assert.deepEqual(await readdir(dir), ["样片.mp4"]);
	const audio = execFileSync(ffmpegPath, ["-v", "error", "-i", filePath, "-vn", "-f", "s16le", "-"]);
	assert.ok(audio.length >= 47000 * 2 * 2);
	assert.ok(audio.some((n) => n !== 0));
});

test("discard partial jobs and preserve pre-existing files", { skip }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "clipping-abort-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const filePath = join(dir, "existing.mp4");
	await writeFile(filePath, "previous");
	const encode = createEncoder({
		encoderPath,
		ffmpegPath,
		dialog: { showSaveDialog: async () => ({ filePath }) },
	});
	const sender = new EventEmitter();
	const id = await encode({ sender }, { ...base, sampleRate: 0, samples: 0, channels: 0 });
	await encode({ sender }, { action: "frame", id, data: new ArrayBuffer(base.width * base.height * 4) });
	await encode({ sender }, { action: "discard", id });
	assert.deepEqual(await readdir(dir), ["existing.mp4"]);
	assert.equal(await readFile(filePath, "utf8"), "previous");
});
