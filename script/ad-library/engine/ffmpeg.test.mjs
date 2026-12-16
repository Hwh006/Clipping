import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { mediaExecutable } from './ffmpeg.mjs';
import { videoFrames } from './media-analysis.mjs';
import { createMediaService } from './media.mjs';

test('resolve explicit paths, sibling tools and versioned OpenCut Windows installs without changing PATH', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opencut ffmpeg-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: root };
  const install = join(root, 'OpenCutClassic', 'ffmpeg');
  const older = join(install, 'ffmpeg-9.1-essentials_build', 'bin');
  const newer = join(install, 'ffmpeg-10.0-full_build', 'bin');
  assert.equal(mediaExecutable('ffmpeg', env, 'win32'), 'ffmpeg');
  for (const dir of [older, newer]) {
    await mkdir(dir, { recursive: true });
    for (const file of ['ffmpeg.exe', 'ffprobe.exe']) await writeFile(join(dir, file), '');
  }
  assert.equal(mediaExecutable('ffmpeg', env, 'win32'), join(newer, 'ffmpeg.exe'));
  assert.equal(mediaExecutable('ffprobe', env, 'win32'), join(newer, 'ffprobe.exe'));
  assert.equal(mediaExecutable('ffprobe', env, 'linux'), 'ffprobe');
  env.FFMPEG_PATH = join(older, 'ffmpeg.exe');
  assert.equal(mediaExecutable('ffmpeg', env, 'win32'), env.FFMPEG_PATH);
  assert.equal(mediaExecutable('ffprobe', env, 'win32'), join(older, 'ffprobe.exe'));
  env.FFPROBE_PATH = join(root, 'probe.exe');
  assert.equal(mediaExecutable('ffprobe', env, 'win32'), env.FFPROBE_PATH);
});

function withoutFFmpeg(t) {
  const previous = process.env.FFMPEG_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = previous;
  });
  process.env.FFMPEG_PATH = join(tmpdir(), 'opencut-does-not-exist', 'ffmpeg');
}

test('a missing FFmpeg executable is distinguishable from unreadable footage and cancellation', async t => {
  withoutFFmpeg(t);
  const ctl = new AbortController();
  const read = () => videoFrames('private-source.mp4', 0.1, 0.5, ctl.signal);
  await assert.rejects(read(), error => {
    assert.equal(error.extra?.code, 'FFMPEG_UNAVAILABLE');
    assert.match(error.message, /FFMPEG_PATH/);
    assert.doesNotMatch(error.message, /private-source/);
    return true;
  });
  ctl.abort();
  await assert.rejects(read(), { name: 'AbortError' });
});

test('frame recovery keeps usable results and only uses published frames inside the requested window', async t => {
  withoutFFmpeg(t);
  const path = await mkdtemp(join(tmpdir(), 'opencut-frame-window-'));
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE sku(skuId TEXT PRIMARY KEY, productId TEXT); INSERT INTO sku VALUES('sku','product')");
  const service = createMediaService({ db, getProduct: () => ({ status: 'active' }) });
  t.after(async () => {
    await service.close();
    db.close();
    await rm(path, { recursive: true, force: true });
  });
  const project = { id: 'p', path };
  const original = join(path, 'clip.mp4');
  await writeFile(original, 'fixture');
  const info = await stat(original);
  db.prepare(`INSERT INTO ad_asset (assetId, projectId, importedRef, mediaRef, filename, mediaKind, contentHash,
    metadata, boundSkuId, publishedRunId) VALUES ('a','p','in','clip.mp4','clip.mp4','video','hash',?,'sku','v2')`)
    .run(JSON.stringify({ size: info.size, mtime: info.mtimeMs, durationSec: 5 }));
  for (const [runId, time] of [['v1', 0.1], ['v2', 0], ['v2', 0.25], ['v2', 1], ['v2', 1.8], ['v2', 3]]) {
    const ref = runId + '-' + time + '.jpg';
    if (time !== 1.8) await writeFile(join(path, ref), 'image');
    db.prepare(`INSERT OR IGNORE INTO ad_run (runId,assetId,requestId,intent,skuId,bindingRevision,context,status)
      VALUES (?,'a',?,'process','sku',0,'{}','completed')`).run(runId, runId);
    db.prepare('INSERT INTO ad_frame VALUES (?, ?, ?)').run(runId, time, ref);
  }
  const input = { assetId: 'a', publishedRunId: 'v2', skuId: 'sku', supplement: true,
    recoverFrames: true, window: { fromSec: 0, toSec: 3 }, times: [0, 0.1, 0.5, 1, 1.6, 2.8] };
  const read = change => service.execute(project, 'get_frames', { ...input, ...change });
  const { frames } = await read();
  assert.deepEqual(frames.map(f => f.frameAtSec), [0, 0.25, null, 1, null, null]);
  assert.deepEqual(frames.map(f => f.requestedAtSec), input.times);
  assert.deepEqual(frames.filter(f => f.decodeIssue).map(f => f.decodeIssue.code), Array(4).fill('FFMPEG_UNAVAILABLE'));
  assert.equal(frames[1].frameRef, 'v2-0.25.jpg');
  assert.equal(frames[2].frameRef, null);
  assert.equal((await read({ times: [4], window: { fromSec: 0, toSec: 5 } })).frames[0].frameRef, null);
  await assert.rejects(read({ recoverFrames: false }), { extra: { code: 'FFMPEG_UNAVAILABLE' } });
  await assert.rejects(read({ publishedRunId: 'v1' }), { extra: { code: 'QUERY_CHANGED' } });
  await assert.rejects(read({ skuId: 'other' }), { extra: { code: 'QUERY_CHANGED' } });
  await assert.rejects(read({ times: [3] }), { extra: { code: 'INVALID_TIMES' } });
  await rm(original);
  await assert.rejects(read(), { extra: { code: 'FRAMES_NOT_FOUND' } });
});
