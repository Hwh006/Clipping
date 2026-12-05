import { lstatSync, realpathSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

const video = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'ogv']);
const image = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'svg']);
const audio = new Set(['mp3', 'm4a', 'wav', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'weba']);

export function kindOf(name) {
	const ext = extname(name).slice(1).toLowerCase();
	if (video.has(ext)) return 'video';
	if (image.has(ext)) return 'image';
	if (audio.has(ext)) return 'audio';
	return ext === 'html' || ext === 'htm' ? 'page' : 'other';
}

function contained(root, path) {
	const rel = relative(root, path);
	const first = rel.split(sep)[0];
	const name = first.toLowerCase().replace(/[. ]+$/, '');
	return !isAbsolute(rel) && first !== '..' && name !== '.film' &&
		!(process.platform === 'win32' && /^film~\d+$/.test(name));
}

function outsideLibrary() {
	return Object.assign(new Error('素材文件路径超出素材库范围。'), { status: 400 });
}

export function inside(root, ref) {
	root = resolve(root);
	if (typeof ref !== 'string' || !ref || /[\0\\]/u.test(ref) || isAbsolute(ref) || /^[a-z]:/iu.test(ref) ||
		(process.platform === 'win32' && ref.includes(':'))) throw outsideLibrary();
	const absolute = resolve(root, ref);
	if (absolute === root || !contained(root, absolute)) throw outsideLibrary();

	// Check both existing files and the nearest existing ancestor of future writes.
	const realRoot = realpathSync.native(root);
	for (let current = absolute; ; current = dirname(current)) {
		try {
			if (!contained(realRoot, realpathSync.native(current))) throw outsideLibrary();
			return absolute;
		} catch (error) {
			if (error.code !== 'ENOENT') throw error;
			if (current === root || lstatSync(current, { throwIfNoEntry: false })) throw outsideLibrary();
		}
	}
}

export const readable = inside;
