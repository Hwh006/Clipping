// bun --env-file=apps/web/.env.local script/evals/ai-operation-recovery.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runModel } from '../../apps/web/src/lib/ad-runtime/model-server.ts';
import { beginAiOperation, aiRouteForRequest, updateAiSettings, readAiSettings } from '../ad-runtime/ai-settings.mjs';

const source = new URL('../../docs/v3.1/evidence/n4-browser.json', import.meta.url);
const output = new URL('../../docs/v3.1/evidence/ai-operation-recovery.json', import.meta.url);
const resume = process.argv[2] === '--resume';
const scratch = resume ? process.argv[3] : await mkdtemp(join(tmpdir(), 'synthetic-service-recovery-'));
process.env.OPENCUT_AD_HOME = join(scratch, 'library');
process.env.OPENCUT_AD_CODEX_MODEL = 'gpt-5.6-luna';
process.chdir(fileURLToPath(new URL('../../apps/web/', import.meta.url)));
const request = headers => new Request('http://localhost/api/ai-settings', { headers });
const taskFile = join(scratch, 'synthetic-task.json');
const keyNames = ['taskId', 'manuscript', 'shotId', 'queryId', 'publishedRunId'];
const outputSchema = { type: 'object', additionalProperties: false, required: keyNames,
  properties: Object.fromEntries(keyNames.map(key => [key, { type: 'string' }])) };
async function verify(stage, operationId) {
  const task = JSON.parse(await readFile(taskFile, 'utf8'));
  const ticket = await beginAiOperation(request(), operationId);
  const route = await aiRouteForRequest(request({ 'x-opencut-ai-operation': ticket.token }));
  const reply = await runModel({ route, signal: AbortSignal.timeout(150000), outputSchema,
    prompt:'请读回此已存测试任务的 taskId、整段 manuscript 原文、已选镜头的 shotId、它的 queryId 和 publishedRunId。保留原字及换行。任务数据如下。\n'+JSON.stringify(task) });
  const shot = task.shots.find(s => s.status === 'selected');
  assert.deepEqual(reply,{ taskId:task.taskId, manuscript:task.manuscript,shotId:shot.shotId,queryId:shot.queryId,publishedRunId:shot.range.publishedRunId });
  return {stage,provider:route.provider,model:route.chatModel,configurationRevision:route.revision,operationId:ticket.operationId,
    taskSha256:createHash('sha256').update(JSON.stringify(task)).digest('hex'),reply};
}
if (resume) {
  console.log(JSON.stringify(await verify('fresh-process-resume-A', process.argv[4])));
} else {
  try {
    const fixture = JSON.parse(await readFile(source, 'utf8'));
    const table = fixture.checks.find(c => c.selections);
    assert.equal(table.manuscript, '检查背面的刻字。\n\n看中间的图案。');
    const task = {taskId:'test-script',manuscript:table.manuscript,subtitles:table.subtitles,
      shots:table.selections.filter(s => s.status !== 'error')};
    await writeFile(taskFile,JSON.stringify(task));
    await updateAiSettings({provider:'codex'},AbortSignal.timeout(10000));
    const a=await verify('A-accepted-Codex');
    await updateAiSettings({provider:'deepseek',revision:a.configurationRevision},AbortSignal.timeout(20000));
    const b=await verify('B-new-DeepSeek');
    const restarted=execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--resume',scratch,a.operationId],{encoding:'utf8',timeout:160000});
    const recovered=JSON.parse(restarted.trim());
    assert.deepEqual([a.provider,b.provider,recovered.provider],['codex','deepseek','codex']);
    assert.equal(a.configurationRevision,recovered.configurationRevision);
    assert.equal(a.operationId,recovered.operationId);
    assert.notEqual(b.operationId,a.operationId);
    assert.notEqual(b.configurationRevision,a.configurationRevision);
    assert.equal(b.taskSha256,recovered.taskSha256);
    assert.equal((await readAiSettings()).provider,'deepseek');
    await writeFile(output, JSON.stringify({fixture:'n4-browser.json 中本机生成视频的任务，工作台原稿、脚本和工具引用。进程重启从隔离快照读回。', task,
      calls:[a,b,recovered],activeAfterRecovery:'deepseek'},null,2)+'\n');
    console.log('Same task / recovered routing: Codex -> DeepSeek -> Codex');
  } finally { await rm(scratch,{recursive:true,force:true}); }
}
