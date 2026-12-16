import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Opt-in local fixture. Run with OPENCUT_ROLLING_DATASET pointing to evaluation-media.json
// from the repository root. Only the two demonstration inputs are copied to the sandbox.
const dataset = process.env.OPENCUT_ROLLING_DATASET;
const child = process.argv.includes("--rolling-media-child");
const projectId = "review-project";
const taskId = "review-task";
const skuId = "review-sku";

async function verify(home) {
	const { openRollingMedia, handle } = await import("./local-library.mjs");
	const { assets, root } = JSON.parse(await readFile(dataset, "utf8"));
	const signal = new AbortController().signal;
	const response = await handle(new Request("http://localhost/api/ad-library/catalog", { headers: { host: "localhost" } }), ["catalog"]);
	assert.equal(response.status, 200);
	const db = new DatabaseSync(join(home, "ad.sqlite"));
	db.exec(`INSERT INTO product(productId,name,functions,uses,problemsSolved,sellingPoints)
		VALUES ('product','测试展示','','','','');
		INSERT INTO sku(skuId,productId,name) VALUES ('review-sku','product','展示');
		INSERT INTO task(taskId,projectId,productId,targetSkuId,status,inputJSON)
		VALUES ('review-task','review-project','product','review-sku','resolved','{}');`);
	const dir = join(home, "media", "assets");
	await mkdir(dir, { recursive: true });
	const rows = assets.filter(row => ["M01", "M02"].includes(row.id));
	assert.equal(rows.length, 2);
	for (const row of rows) {
		const ref = "assets/" + row.id + ".MP4";
		const filename = join(home, "media", ref);
		await copyFile(join(root, row.path), filename);
		assert.equal(createHash("sha256").update(await readFile(filename)).digest("hex"), row.sha256);
		const { size, mtimeMs } = await stat(filename);
		const run = row.id + "-v1";
		const info = JSON.stringify({ size, mtime: mtimeMs, durationSec: row.durationSec });
		db.prepare(`INSERT INTO ad_asset(assetId,projectId,importedRef,mediaRef,filename,mediaKind,contentHash,
			metadata,boundSkuId,latestRunId,publishedRunId) VALUES (?, 'test-library',?,?,?,'video',?,?,?,?,?)`)
			.run(row.id, ref, ref, row.path, row.sha256, info, skuId, run, run);
		db.prepare(`INSERT INTO ad_run(runId,assetId,requestId,intent,skuId,bindingRevision,context,status,outputKind)
			VALUES (?,?,?,'fixture',?,0,'{}','completed','clip_index')`).run(run, row.id, run, skuId);
		db.prepare("INSERT INTO ad_asset_index VALUES (?,?,'展示','[]','展示',?,0)").run(row.id, run, row.durationSec);
		db.prepare(`INSERT INTO ad_clip_index(assetId,runId,ordinal,fromSec,toSec,category,description,tags,usability)
			VALUES (?,?,1,0,?,'展示','展示','[]','usable')`).run(row.id, run, row.durationSec);
		// A missing cached frame forces the real decoder path.
		await mkdir(join(dir, run), { recursive: true });
		db.prepare("INSERT INTO ad_frame VALUES (?,0,?)").run(run, "assets/" + run + "/original.jpg");
	}
	const scope = { taskId, skuId };
	await assert.rejects(openRollingMedia(scope, "another-project"), /规格不一致/);
	for (const row of rows) {
		const media = await openRollingMedia({ ...scope, allowedAssetIds: [row.id] }, projectId);
		const found = await media.search(["展示"], [], signal);
		assert.deepEqual(found.candidates.map(c => c.assetId), [row.id]);
		const [asset] = found.candidates;
		const source = { assetId: row.id, publishedRunId: asset.publishedRunId, sourceIn: 2, sourceOut: 3 };
		assert.equal(media.inspect(await media.index(signal), source).identity.sourceFingerprint, row.sha256);
		const times = [0.1, 1.8, 2.1, 2.3, 2.6, 2.9, 3.1, 5.8];
		const read = await media.read(asset, times, signal);
		assert.equal(read.length, 8);
		for (const [i, frame] of read.entries()) {
			assert.equal(frame.requestedAtSec, times[i]);
			assert.ok(frame.frameAtSec >= times[i] - 1e-6 && frame.frameAtSec < times[i] + 0.5);
			assert.equal(frame.bytes.readUInt16BE(), 0xffd8);
			const ref = { ...source, ...frame };
			assert.deepEqual(await media.restore(ref, signal), frame.bytes);
			assert.equal(await media.restore({ ...ref, frameRef: read[(i + 1) % read.length].frameRef }, signal), undefined);
			assert.equal(await media.restore({ ...ref, publishedRunId: "wrong" }, signal), undefined);
		}
		db.prepare("INSERT INTO opencut_project_asset_exclusion VALUES (?,?)").run(projectId, row.id);
		assert.equal(await media.restore({ ...source, ...read[0] }, signal), undefined);
		await assert.rejects(media.read(asset, [1], signal), /可用范围/);
		console.log(row.id, "verified request/actual seconds", read.map(f => [f.requestedAtSec, f.frameAtSec]));
	}
	db.close();
}

if (child) {
	await verify(process.env.OPENCUT_AD_HOME);
} else {
	test("V3.6.2 real M01/M02 scoped frame batches and review restores", { skip: !dataset }, async t => {
		const home = await mkdtemp(join(tmpdir(), "opencut-rolling-media-"));
		t.after(() => rm(home, { recursive: true, force: true }));
		await writeFile(join(home, "library.json"), JSON.stringify({ projectId: "test-library" }));
		// Close SQLite handles by exiting the child before cleaning up, also on Windows.
		const report = await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), "--rolling-media-child"], {
			env: { ...process.env, OPENCUT_AD_HOME: home }, windowsHide: true,
		});
		t.diagnostic(report.stdout);
	});
}
