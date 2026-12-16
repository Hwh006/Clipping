import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexEffortArgs, isCodexModelId } from '../../../rust/ad-script/codex-model.mjs';
import { HttpError } from './http.mjs';
import { analysisSchema } from './luna-legacy-schema.mjs';

const cliError = (message, code = 'PROVIDER_FAILED') => new HttpError(502, message, { code });
const imageExtensions = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

// CLI execution uses the same image sequence and output contract as the Responses transport.
// Keep prompts off the process list and let the installed CLI manage its own account.
export async function analyzeLunaWithCodex(input) {
  if (!isCodexModelId(input.modelId)) throw cliError('请选择项目支持的 Codex 视觉模型。');
  return runCodexStructured(input);
}

export async function runCodexStructured({ frames = [], prompt, signal, modelId, reasoningEffort, outputSchema = analysisSchema, proxy, rawOutput = false, modelEvent }) {
  const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(180_000)]);
  deadline.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'openfilm-luna-'));
  try {
    const args = [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--model',
      modelId,
      // Preserve the old heuristic only for jobs accepted before effort selection was available.
      ...codexEffortArgs(reasoningEffort ?? (frames.length && modelId === 'gpt-5.6-sol' ? 'medium' : 'low')),
      '-c',
      'web_search="disabled"',
    ];
    if (modelEvent) args.push('--json', '-c', 'model_reasoning_summary="concise"');
    for (const feature of [
      'shell_tool',
      'unified_exec',
      'apps',
      'plugins',
      'hooks',
      'multi_agent',
      'in_app_browser',
      'memories',
    ]) {
      args.push('--disable', feature);
    }
    const schema = join(dir, 'schema.json'),
      output = join(dir, 'analysis.json');
    await writeFile(schema, JSON.stringify(outputSchema));
    args.push('--output-schema', schema, '--output-last-message', output);
    for (const [index, frame] of frames.entries()) {
      const ext = imageExtensions.get(frame.mimeType);
      if (!ext) throw cliError('Luna 接收的画面格式需要 JPEG、PNG 或 WebP。');
      const path = join(dir, 'frame-' + index + '.' + ext);
      await writeFile(path, frame.bytes);
      args.push('--image', path);
    }
    args.push('-');
    await new Promise((resolve, reject) => {
      const env = proxy ? { ...process.env, HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ALL_PROXY: proxy } : process.env;
      const proc = spawn('codex', args, { cwd: dir, stdio: ['pipe', modelEvent ? 'pipe' : 'ignore', 'pipe'], windowsHide: true, env });
      let log = '';
      // Keep diagnostics in memory only. Expose fixed messages, never account details or image content.
      const diagnostic = (text) => { log = (log + text).slice(-8192); };
      proc.stderr.on('data', (chunk) => diagnostic(chunk.toString()));
      if (modelEvent) {
        const snapshots = new Map();
        const events = createInterface({ input: proc.stdout, crlfDelay: Infinity });
        events.on('line', (line) => {
          let event;
          try { event = JSON.parse(line); }
          catch { return; }
          if (event.type === 'error' && typeof event.message === 'string') diagnostic(event.message);
          if (event.type === 'turn.failed' && typeof event.error?.message === 'string') diagnostic(event.error.message);
          const { type, item } = event;
          if (!['item.updated', 'item.completed'].includes(type) || typeof item?.id !== 'string' ||
            typeof item.text !== 'string' || !item.text.trim()) return;
          const isOutputUpdate = type === 'item.updated' && item.type === 'agent_message';
          if (item.type !== 'reasoning' && !isOutputUpdate) return;
          if (snapshots.get(item.id) === item.text) return;
          snapshots.set(item.id, item.text);
          modelEvent(isOutputUpdate ? 'output' : 'reasoning', item.text, isOutputUpdate || undefined);
        });
      }
      const abort = () => proc.kill('SIGKILL');
      deadline.addEventListener('abort', abort, { once: true });
      if (deadline.aborted) abort();
      proc.on('error', (error) => {
        deadline.removeEventListener('abort', abort);
        reject(
          cliError(
            error.code === 'ENOENT'
              ? '找不到 codex 命令。请安装 Codex CLI 并登录，或使用 Studio 的 OpenAI 连接。'
              : '无法启动 Codex CLI。',
            'PROFILE_INVALID'
          )
        );
      });
      proc.on('close', (code) => {
        deadline.removeEventListener('abort', abort);
        if (deadline.aborted) return reject(deadline.reason);
        if (code === 0) return resolve();
        if (/not logged in|unauthorized|authentication|log in|sign in/i.test(log))
          return reject(cliError('Codex 登录已失效，请执行 codex login 后重试。', 'PROFILE_INVALID'));
        if (/rate limit|usage limit|quota|429/i.test(log))
          return reject(cliError('当前 Codex 账户已达到 ' + modelId + ' 使用额度，请稍后重试。'));
        if (/not supported|model.{0,40}not (available|found)/i.test(log))
          return reject(cliError('当前 Codex 账户或 CLI 版本无法使用 ' + modelId + '。', 'PROFILE_INVALID'));
        reject(cliError('Codex 调用 ' + modelId + ' 失败，请检查网络、账户模型权限和 CLI 版本后重试。'));
      });
      proc.stdin.on('error', () => {}); // spawn/close reports errors when the CLI exits before reading stdin.
      proc.stdin.end(prompt);
    });
    try {
      const answer = await readFile(output, 'utf8');
      modelEvent?.('output', answer);
      return rawOutput ? answer : JSON.parse(answer);
    } catch {
      throw new HttpError(422, 'Codex 未返回完整的 Luna 结构化解析结果。', { code: 'INVALID_ANALYSIS' });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
