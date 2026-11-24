// Snapshot a historical SQLite library with SQLite's own backup and reopen only the copy.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCatalog } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs';
import { createMediaService } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs';
if (!process.argv[2]) throw Error('Pass the path of a backed-up, historical ad.sqlite.');
const scratch = await mkdtemp(join(tmpdir(), 'opencut-v31-old-library-'));
const destination = join(scratch, 'ad.sqlite');
const source = new DatabaseSync(process.argv[2], { readOnly: true });
const digest = (rows) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
function snapshot(db) {
	const keys = {
		assets:
			'SELECT assetId,mediaRef,filename,contentHash,boundSkuId,bindingRevision,latestRunId,publishedRunId FROM ad_asset ORDER BY assetId',
		segments:
			'SELECT segmentId,runId,ordinal,sourceInSec,sourceOutSec,previewRef,description,tags FROM ad_segment ORDER BY segmentId',
		runs: 'SELECT runId,bindingRevision,skuId,context,status,result FROM ad_run ORDER BY runId',
		index:
			'SELECT assetId,runId,ordinal,fromSec,toSec,description,usability,reason FROM ad_clip_index ORDER BY runId,ordinal',
	};
	return Object.fromEntries(
		Object.entries(keys).map(([k, q]) => {
			const rows = db.prepare(q).all();
			return [k, { rows: rows.length, sha256: digest(rows) }];
		})
	);
}
try {
	await backup(source, destination);
	const expected = snapshot(source),
		passes = [];
	for (let i = 0; i < 2; i++) {
		const catalog = openCatalog(scratch),
			media = createMediaService(catalog);
		try {
			const after = snapshot(catalog.db);
			assert.deepEqual(after, expected);
			const columns = catalog.db
				.prepare('PRAGMA table_info(ad_clip_index)')
				.all()
				.map((c) => c.name);
			assert.equal(columns.filter((c) => c === 'displayCount').length, 1);
			assert.deepEqual(
				catalog.db
					.prepare('PRAGMA integrity_check')
					.all()
					.map((c) => c.integrity_check),
				['ok']
			);
			passes.push({ open: i + 1, after, integrity: 'ok', displayCountColumns: 1 });
		} finally {
			await media.close();
			catalog.close();
		}
	}
	await writeFile(
		new URL('../../../docs/v3.1/evidence/n1/migration.json', import.meta.url),
		JSON.stringify({ before: expected, passes }, null, 2) + '\n'
	);
} finally {
	source.close();
	await rm(scratch, { force: true, recursive: true });
}
