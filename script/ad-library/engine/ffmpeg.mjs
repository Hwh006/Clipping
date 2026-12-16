import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

function executable(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

// The web process can start without the interactive shell's PATH. Only look
// inside OpenCut's own installation, never in a project or media directory.
/** @param {'ffmpeg' | 'ffprobe'} name */
export function mediaExecutable(name, env = process.env, platform = process.platform) {
  const configured = env[name === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH']?.trim();
  if (configured) return configured;
  const filename = platform === 'win32' ? name + '.exe' : name;
  const other = env[name === 'ffmpeg' ? 'FFPROBE_PATH' : 'FFMPEG_PATH']?.trim();
  if (other && isAbsolute(other)) {
    const sibling = join(dirname(other), filename);
    if (executable(sibling)) return sibling;
  }
  if (platform === 'win32' && env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA)) {
    const root = join(env.LOCALAPPDATA, 'OpenCutClassic', 'ffmpeg');
    const bin = join(root, 'bin', filename);
    if (executable(bin)) return bin;
    let builds;
    try { builds = readdirSync(root, { withFileTypes: true }); } catch { return name; }
    const versions = builds.filter(entry => entry.isDirectory() && /^ffmpeg-\d[\w.-]*$/i.test(entry.name))
      .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
    for (const version of versions) {
      const file = join(root, version.name, 'bin', filename);
      if (executable(file)) return file;
    }
  }
  return name;
}

/**
 * Stop a process at once. On Windows ffmpeg is often a shim (Chocolatey, Scoop) that runs the real one as its child:
 * the whole tree goes, or the real one runs on and holds the pipes open.
 * @param {import('node:child_process').ChildProcess} proc
 */
export function kill(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  if (process.platform === 'win32' && proc.pid) spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => proc.kill());
  else proc.kill('SIGKILL');
}

/** Run ffmpeg; `timeoutMs`: stop it and fail with `what` when it has not finished by then. */
export function ffmpeg(args, { input = false, timeoutMs = 0, what = 'ffmpeg' } = {}) {
  /* -nostdin: ffmpeg never reads keys from a terminal it was started in (an agent's shell is one) */
  const proc = spawn(mediaExecutable('ffmpeg'), ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], { stdio: [input ? 'pipe' : 'ignore', 'inherit', 'pipe'], windowsHide: true });
  let err = '';
  proc.stderr.on('data', (d) => { err += d; });
  let late = false;
  const timer = timeoutMs > 0 ? setTimeout(() => { late = true; kill(proc); }, timeoutMs) : null;
  timer?.unref();
  const done = new Promise((ok, fail) => {
    proc.on('error', (e) => fail(new Error(`ffmpeg: ${e.code === 'ENOENT' ? '请检查 FFMPEG_PATH 或系统 PATH' : e.message}`)));
    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (late) fail(new Error(`${what} did not finish within ${Math.round(timeoutMs / 1000)} s`));
      else if (code === 0) ok();
      else fail(new Error(`ffmpeg: ${err.trim() || `exit ${code}`}`));
    });
  });
  /* a caller that gave up first (a frame threw) may never wait for it: its failure must not take the process down */
  done.catch(() => {});
  return { proc, done };
}
