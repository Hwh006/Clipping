import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readable } from './files.mjs';
import { writeAtomic } from './atomic.mjs';

const TOOL_DIR = '.film';

export class MediaError extends Error {
  /** @param {string} message @param {number} status */
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

/** @typedef {{ size: number, busy: number, waiting: (() => void)[] }} Slots */
/** @type {Slots} */
const SLOTS = { size: 3, busy: 0, waiting: [] };
/** Run `tool` with `args` when one of `slots` is free; resolves with its stdout (`stderr`: its stderr) as a Buffer. */
async function tool(/** @type {'ffmpeg' | 'ffprobe'} */ name, /** @type {string[]} */ args, slots = SLOTS, stderrOut = false) {
  if (slots.busy >= slots.size) await new Promise((r) => slots.waiting.push(() => r(undefined)));
  slots.busy++;
  try {
    return await new Promise((resolve, reject) => {
      execFile(name, args, { encoding: 'buffer', maxBuffer: 64 << 20, windowsHide: true }, (error, stdout, stderr) => {
        if (!error) return resolve(stderrOut ? stderr : stdout);
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
          return reject(new MediaError(`${name} is not installed (macOS: brew install ffmpeg · Debian/Ubuntu: sudo apt install ffmpeg · Windows: winget install ffmpeg)`, 501));
        }
        reject(new MediaError(stderr.toString().trim().split('\n').pop() || error.message));
      });
    });
  } finally {
    slots.busy--;
    slots.waiting.shift()?.();
  }
}

/** The file, and the cache key that changes when it does. */
async function source(/** @type {string} */ root, /** @type {string} */ rel) {
  const abs = readable(root, rel);
  const info = await stat(abs).catch(() => null);
  if (!info?.isFile()) throw new MediaError(`${rel} is not there`, 404);
  const key = createHash('sha1').update(`${rel}\0${info.size}\0${Math.round(info.mtimeMs)}`).digest('hex').slice(0, 20);
  return { abs, key };
}

/** A cached result: the file in `.film/cache/<kind>/`, made by `make` (written whole, through a temporary name). */
async function cached(/** @type {string} */ root, /** @type {string} */ kind, /** @type {string} */ name, /** @type {() => Promise<Buffer>} */ make) {
  const dir = join(root, TOOL_DIR, 'cache', kind);
  const file = join(dir, name);
  if (existsSync(file)) return readFile(file);
  const bytes = await make();
  await mkdir(dir, { recursive: true });
  await writeAtomic(file, bytes);
  return bytes;
}

/**
 * Length and picture size of a media file: `{ duration (s), width, height, fps, audio, codec, pixfmt, profile, level }`;
 * a still has no duration. The size is the picture as it is shown: a video turned a quarter (a phone's portrait video)
 * has its sides swapped. `codec`, `pixfmt`, `profile` and `level` are its picture's (proxies.mjs tells heavy footage by
 * them, and asks the editor whether its browser decodes it).
 * @param {string} root @param {string} rel
 */
export async function probe(root, rel) {
  const { abs, key } = await source(root, rel);
  /* `.4`: since the size is as shown (an older answer has a turned video's sides as stored), with the codec, its
     profile and level */
  const bytes = await cached(root, 'probe', `${key}.4.json`, async () => {
    const out = JSON.parse((await tool('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', abs])).toString());
    const video = out.streams?.find((/** @type {{ codec_type: string }} */ s) => s.codec_type === 'video');
    const audio = out.streams?.some((/** @type {{ codec_type: string }} */ s) => s.codec_type === 'audio');
    const [n, d] = String(video?.avg_frame_rate ?? '0/1').split('/').map(Number);
    const duration = Number(out.format?.duration);
    const turn = Number(video?.side_data_list?.find((/** @type {{ rotation?: number }} */ s) => s.rotation != null)?.rotation ?? video?.tags?.rotate ?? 0);
    const quarter = Math.abs(Math.round(turn / 90)) % 2 === 1;
    return Buffer.from(JSON.stringify({
      ...(Number.isFinite(duration) && duration > 0 && !/image|png|mjpeg/.test(String(out.format?.format_name)) ? { duration } : {}),
      ...(video ? (quarter ? { width: video.height, height: video.width } : { width: video.width, height: video.height }) : {}),
      ...(d && n ? { fps: Math.round((n / d) * 100) / 100 } : {}),
      ...(video?.codec_name ? { codec: String(video.codec_name), pixfmt: String(video.pix_fmt ?? '') } : {}),
      ...(video?.profile ? { profile: String(video.profile) } : {}),
      ...(Number(video?.level) > 0 ? { level: Number(video.level) } : {}),
      audio: Boolean(audio),
    }));
  });
  return JSON.parse(bytes.toString());
}
