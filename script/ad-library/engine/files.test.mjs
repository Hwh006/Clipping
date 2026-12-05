import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inside } from './files.mjs';

test('managed media paths stay inside the library, including new files and links', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'opencut-media-paths-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const library = join(dir, 'library');
	const assets = join(library, 'assets');
	const cache = join(library, '.film');
	await Promise.all([mkdir(assets, { recursive: true }), mkdir(cache, { recursive: true })]);
	await symlink(dir, join(assets, 'outside'), 'junction');
	await symlink(cache, join(assets, 'cache'), 'junction');
	await symlink(join(dir, 'missing'), join(assets, 'dangling'), 'junction');
	assert.equal(inside(library, 'assets/new/clip.mp4'), join(assets, 'new', 'clip.mp4'));
	for (const ref of ['../outside.mp4', '.FILM/cache.json', 'C:/video.mp4', 'assets/outside/clip.mp4',
		'assets/cache/data.json', 'assets/dangling/clip.mp4', join(assets, 'absolute.mp4')]) {
		assert.throws(() => inside(library, ref), { status: 400 });
	}
});
