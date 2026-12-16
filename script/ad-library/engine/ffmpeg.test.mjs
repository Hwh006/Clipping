import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mediaExecutable } from './ffmpeg.mjs';
import { videoFrames } from './media-analysis.mjs';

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

test('a missing FFmpeg executable is distinguishable from unreadable footage and cancellation', async t => {
  const previous = process.env.FFMPEG_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = previous;
  });
  process.env.FFMPEG_PATH = join(tmpdir(), 'opencut-does-not-exist', 'ffmpeg');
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
