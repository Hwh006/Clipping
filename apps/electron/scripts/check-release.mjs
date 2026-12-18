import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const desktop = resolve(import.meta.dirname, "..");
// Use the parsers and chunk hash algorithm pinned with electron-builder.
const tools = createRequire(join(desktop, "tooling/package.json"));
const { load } = tools("js-yaml");
const { blake2b } = tools("@noble/hashes/blake2.js");
const { parseDn } = tools("builder-util-runtime");

// Match electron-updater's certificate identity comparison. A valid signature
// alone does not ensure this build trusts the installer it will download.
export function checkPublisher(config, publisher, subject) {
	assert(publisher?.trim() && subject?.trim(), "Missing Windows signing identity");
	const names = [config.publisherName].flat();
	assert(names.length === 1 && names[0] === publisher, "Unexpected app-update.yml publisherName");
	const expected = parseDn(publisher);
	const actual = parseDn(subject);
	const matched = expected.size
		? [...expected].every(([key, value]) => actual.get(key) === value)
		: actual.get("CN") === publisher;
	assert(matched, "Authenticode signer differs from update publisher");
}

function checkBlockmap(bytes, installer) {
	const map = JSON.parse(gunzipSync(bytes, { maxOutputLength: 16 * 1024 * 1024 }));
	assert.equal(map.version, "2");
	assert.equal(map.files.length, 1);
	const [{ offset, sizes, checksums }] = map.files;
	assert.equal(offset, 0);
	assert.equal(sizes.length, checksums.length);
	let from = 0;
	for (const [index, size] of sizes.entries()) {
		assert(Number.isSafeInteger(size) && size > 0 && from + size <= installer.length, "Invalid block size");
		const hash = blake2b(installer.subarray(from, from + size), { dkLen: 18 });
		assert.equal(Buffer.from(hash).toString("base64"), checksums[index], "Wrong block digest at " + index);
		from += size;
	}
	assert.equal(from, installer.length, "Truncated blockmap");
}

export function checkRelease({ platform, directory, version }) {
	assert(["win-x64", "mac-arm64"].includes(platform));
	assert(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version), "Stable desktop version required");
	const mac = platform === "mac-arm64";
	const feed = mac ? "latest-mac.yml" : "latest.yml";
	const prefix = "Clipping-" + version + "-" + platform;
	const expected = (mac ? [".zip", ".dmg"] : [".exe"]).map(ext => prefix + ext);
	const checksums = new Map();
	function asset(name) {
		const path = join(directory, name);
		assert(lstatSync(path).isFile(), "Expected a regular release file: " + name);
		const data = readFileSync(path);
		assert(data.length > 0, "Empty release file: " + name);
		checksums.set(name, createHash("sha256").update(data).digest("hex"));
		return data;
	}
	const info = load(asset(feed).toString("utf8"));
	assert.equal(info.version, version, "Stale feed");
	assert.deepEqual(info.files.map(entry => entry.url), expected, "Unexpected update targets");
	assert.equal(info.path, expected[0]);
	assert.equal(info.sha512, info.files[0].sha512);
	for (const entry of info.files) {
		const bytes = asset(entry.url);
		assert.equal(bytes.length, entry.size, "Size mismatch: " + entry.url);
		assert.equal(createHash("sha512").update(bytes).digest("base64"), entry.sha512, "Digest mismatch: " + entry.url);
		const blockmap = entry.url + ".blockmap";
		if (existsSync(join(directory, blockmap))) checkBlockmap(asset(blockmap), bytes);
	}
	return checksums;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const platform = process.argv[2];
	const directory = join(desktop, "release");
	if (platform === "--publisher") {
		const config = load(readFileSync(join(directory, "win-unpacked/resources/app-update.yml"), "utf8"));
		checkPublisher(config, process.env.WIN_PUBLISHER_NAME, process.env.WIN_SIGNER_SUBJECT);
		process.exit(0);
	}
	const version = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version;
	const checksums = checkRelease({ platform, directory, version });
	// Publishing receives only these verified files, never builder logs, test
	// outputs or installers left by another version in the release folder.
	const output = process.argv[3];
	if (output) {
		mkdirSync(output);
		for (const name of checksums.keys()) copyFileSync(join(directory, name), join(output, name));
		const lines = [...checksums].map(([name, hash]) => hash + "  " + name + "\n");
		writeFileSync(join(output, "SHA256SUMS-" + platform + ".txt"), lines.join(""));
	}
	console.log("Verified", [...checksums.keys()].join(", "));
}
