import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { checkPublisher, checkRelease } from "./check-release.mjs";

const tools = createRequire(new URL("../tooling/package.json", import.meta.url));
const { dump } = tools("js-yaml");
const { blake2b } = tools("@noble/hashes/blake2.js");

test("Windows installer must be signed by the configured update publisher", () => {
	const subject = "CN=Clipping Team, O=Example, C=CN";
	checkPublisher({ publisherName: ["Clipping Team"] }, "Clipping Team", subject);
	checkPublisher({ publisherName: subject }, subject, subject);
	assert.throws(() => checkPublisher({}, "Clipping Team", subject), /publisherName/);
	assert.throws(() => checkPublisher({ publisherName: ["Clipping Team", "Other"] }, "Clipping Team", subject), /publisherName/);
	assert.throws(() => checkPublisher({ publisherName: ["Other"] }, "Other", subject), /signer differs/);
	assert.throws(() => checkPublisher({ publisherName: subject }, subject, "CN=Clipping Team, O=Wrong, C=CN"), /signer differs/);
});

function fixture(t, platform) {
	const directory = mkdtempSync(join(tmpdir(), "clipping-release-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const version = "0.4.0";
	const write = (name, data) => writeFileSync(join(directory, name), data);
	const mac = platform === "mac-arm64";
	const files = (mac ? ["zip", "dmg"] : ["exe"]).map(ext => {
		const url = "Clipping-" + version + "-" + platform + "." + ext;
		const bytes = Buffer.from(url);
		write(url, bytes);
		return { url, size: bytes.length, sha512: createHash("sha512").update(bytes).digest("base64") };
	});
	const feed = { version, path: files[0].url, sha512: files[0].sha512, files };
	const verify = () => {
		write(mac ? "latest-mac.yml" : "latest.yml", dump(feed));
		return checkRelease({ directory, version, platform });
	};
	return { write, feed, verify };
}

test("Mac feed requires the exact ZIP and disk image, with ZIP as the primary update", t => {
	const { feed, verify } = fixture(t, "mac-arm64");
	assert.equal(verify().size, 3);
	feed.files[1].url = "../other.dmg";
	assert.throws(verify, /Unexpected update targets/);
	feed.files.pop();
	assert.throws(verify, /Unexpected update targets/);
});

test("Reject stale Windows metadata and altered installers", t => {
	const { feed, verify, write } = fixture(t, "win-x64");
	assert.equal(verify().size, 2);
	feed.version = "0.3.6";
	assert.throws(verify, /Stale feed/);
	feed.version = "0.4.0";
	write(feed.path, Buffer.alloc(feed.files[0].size));
	assert.throws(verify, /Digest mismatch/);
});

test("Validate each optional blockmap against its installer bytes", t => {
	const { feed, verify, write } = fixture(t, "win-x64");
	const bytes = Buffer.from(feed.path);
	const blockmap = data => write(feed.path + ".blockmap", gzipSync(JSON.stringify({
		version: "2",
		files: [{ offset: 0, sizes: [data.length], checksums: [Buffer.from(blake2b(data, { dkLen: 18 })).toString("base64")] }],
	})));
	blockmap(bytes);
	assert.equal(verify().size, 3);
	blockmap(Buffer.alloc(bytes.length));
	assert.throws(verify, /Wrong block digest/);
	blockmap(bytes.subarray(0, -1));
	assert.throws(verify, /Truncated blockmap/);
});
