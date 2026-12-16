import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { verifiedSelection } from './verified-selection.mjs';
import { runClipSelection } from '../../rust/ad-script/clip-selection.mjs';
import { validateContinuousRange } from './engine/selection-rules.mjs';

const assetId = 'asset', publishedRunId = 'run';
const matches = [[0, 2], [2, 4], [4, 6]].map(([fromSec, toSec], i) => ({ segmentId: 'r' + i, assetId,
  fromSec, toSec, publishRevision: publishedRunId, usability: 'usable', sourceFingerprint: 'fp' }));
const candidate = { assetId, publishedRunId, durationSec: 6, ranges: matches.map((r) =>
  ({ rangeId: r.segmentId, sourceIn: r.fromSec, sourceOut: r.toSec, description: '清楚', tags: [] })) };
const token = new AbortController().signal;
const read = { action: 'get_frames', assetId, times: [1, 3, 4], reason: '核对起效、过程和结果', supplement: false };
const selected = { action: 'select', assetId, reason: '完整动作至结果', fromSec: 1, toSec: 4.2, evidenceIds: [0, 1, 2] };
function testFrames(times) {
  return times.map((requestedAtSec) => ({ requestedAtSec, frameAtSec: requestedAtSec, frameRef: '/local/' + requestedAtSec,
    bytes: Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]) }));
}
const shot = { subtitle: '完整动作', visual: '看清结果', subject: '无', duration: 2, tags: [] };
function setup(opts = {}) {
  const db = new DatabaseSync(':memory:');
  const tools = verifiedSelection({ db, skill: () => 'clip-selection v5', validateContinuousRange,
    current: () => true, browse: async () => ({ candidates: [candidate], matches, publishRevision: 'index',
      productFacts: {skuId:'sku',skuDescription:'商品档案标明材料 304。',productRevision:1,skuRevision:1},
      coverage: { searchedAssetIds: [assetId] }, unprocessedAssetIds: [] }),
    model: async ({ frames, context }) => {
      assert.deepEqual(context.shot.tags, []);
      assert.equal(context.productFacts.skuDescription,'商品档案标明材料 304。');
      if (!frames.length) return read;
      assert.equal(frames.length, 3);
      assert.equal(frames[0].bytes[0], 255);
      assert.equal(context.images[0].id, 0);
      return selected;
    }, getFrames: async ({ times }) => testFrames(times), ...opts });
  return { tools, db };
}
const input = { shotId: 'shot', taskId: 'task', queryId: 'q', targetSkuId: 'sku', criteriaRevision: 1,
  selection: { durationSec: 2, subtitle: shot.subtitle, visual: shot.visual, subject: shot.subject, tagRequirements: [] } };
test('Host reads actual image buffers, accepts a single longer half-open cross-segment interval, and replays one receipt', async () => {
  const { tools, db } = setup();
  const receipt = await tools.select('p', input, token, {});
  assert.equal(receipt.status, 'selected');
  assert.deepEqual(receipt.selected.map((v) => v.rangeId), ['r0']);
  assert.equal(receipt.sourceDurationSec, 3.2);
  assert.equal(receipt.frames.length, 3);
  assert.equal(JSON.stringify(receipt).includes('"bytes"'), false);
  assert.deepEqual((await tools.select('p', input, token, {})).chosenRange, receipt.chosenRange);
  const manual = { ...input, ...receipt.chosenRange, sourceIn: 1.2, sourceOut: 5.5 };
  assert.equal((await tools.inspect('p', manual, token)).inspectedOut, 5.5);
  await assert.rejects(tools.inspect('p', { ...manual, assetId: 'other' }, token));
  await assert.rejects(tools.inspect('p', { ...manual, sourceOut: 6.5 }, token));
  await assert.rejects(tools.inspect('elsewhere', manual, token));
  assert.equal(db.prepare('SELECT count(*) AS n FROM opencut_verified_shot').get().n, 1);
  db.close();
});
test('Continuous proof rejects cross-source, cross-publication and unavailable gaps', () => {
  const interval = { assetId, publishedRunId, fromSec: 1, toSec: 5 };
  for (const change of [{ assetId: 'foreign' }, { usability: 'unusable' }, { publishRevision: 'changed' }, { fromSec: 2.1 }])
    assert.throws(() => validateContinuousRange({ ...interval, ranges: [matches[0], { ...matches[1], ...change }, matches[2]] }));
  assert.throws(() => validateContinuousRange({ ...interval, toSec: 6.01, ranges: matches }));
});
test('source frames are presented chronologically without changing their evidence IDs', async () => {
  const output = await runClipSelection({
    shot, candidates: [candidate], skill: 'selection', signal: token,
    getFrames: async ({ times }) => testFrames(times).map((frame) => ({
      ...frame, bytes: Buffer.from([frame.frameAtSec]),
    })),
    decide: async ({ context, frames }) => {
      if (!frames.length) return { ...read, times: [4, 1, 3] };
      assert.deepEqual(context.images.map(({ id, frameAtSec }) => [id, frameAtSec]), [[1, 1], [2, 3], [0, 4]]);
      assert.deepEqual(frames.map(({ bytes }) => bytes[0]), [1, 3, 4]);
      return { ...selected, evidenceIds: [1, 2, 0] };
    },
  });
  assert.equal(output.status, 'selected');
  assert.deepEqual(output.evidenceIds, [1, 2, 0]);
});
test('pre-action evidence can explain the boundary without entering the playable evidence IDs', async () => {
  const output = await runClipSelection({
    shot, candidates: [candidate], skill: 'selection', signal: token,
    getFrames: async ({ times }) => testFrames(times),
    decide: async ({ instructions, frames }) => {
      if (!frames.length) return { ...read, times: [0.5, 1, 3, 4] };
      const decision = { ...selected, reason: '0.5 秒仍在准备，1 秒已起效。' };
      if (!instructions.includes('从 evidenceIds 移除')) return { ...decision, evidenceIds: [0, 1, 2, 3] };
      assert.match(instructions, /变化前的证据帧 0（0\.5 秒）早于入点/);
      return { ...decision, evidenceIds: [1, 2, 3] };
    },
  });
  assert.equal(output.status, 'selected');
  assert.deepEqual(output.evidenceIds, [1, 2, 3]);
  assert.match(output.reason, /0.5 秒仍在准备/);
});
test('A blank reason and an early missing decision receive bounded correction before frame reads', async () => {
  const attempts = [];
  const { tools, db } = setup({ model: async ({ context, frames, instructions }) => {
    if (frames.length) return selected;
    attempts.push(context.trace.at(-1).tool);
    if (attempts.length === 1) return { ...read, reason: ' ' };
    if (attempts.length === 2) {
      assert.match(instructions, /请在 reason 说明/);
      return { action: 'missing', reason: '没有内置取帧工具' };
    }
    assert.match(instructions, /返回 action=get_frames.*由宿主读取原片/);
    return read;
  } });
  try {
    const receipt = await tools.select('p', input, token, {});
    assert.equal(receipt.status, 'selected');
    assert.deepEqual(attempts, ['clip_search', 'decision_validation', 'decision_validation']);
    assert.deepEqual(receipt.trace.map((step) => step.tool), ['clip_search', 'decision_validation', 'decision_validation', 'get_frames']);
  } finally {
    db.close();
  }
});
test('model sees only allowed source IDs and retries a mistyped ID before reading pixels', async () => {
  let calls = 0;
  const { tools, db } = setup({ model: async ({ outputSchema, instructions }) => {
    assert.deepEqual(outputSchema.properties.assetId.enum, ['', assetId]);
    if (++calls === 1) return { ...read, assetId: 'other' };
    if (calls === 2) {
      assert.match(instructions, /原样复制 assetId/);
      return read;
    }
    return selected;
  } });
  try {
    const receipt = await tools.select('p', input, token, {});
    assert.equal(receipt.status, 'selected');
    assert.deepEqual(receipt.trace.map(step => step.tool), ['clip_search', 'decision_validation', 'get_frames']);
  } finally {
    db.close();
  }
});
test('supplement outside the inspected window can be corrected with a coarse read within the same budget', async () => {
  const steps = [
    { ...read, times: [1] },
    { ...read, times: [3], supplement: true },
    { ...read, times: [3, 4] },
    selected,
  ];
  const { tools, db } = setup({ model: async ({ instructions, context }) => {
    if (steps.length === 2) {
      assert.match(instructions, /补抽窗口/);
      assert.match(instructions, /0\.5, 1\.5/);
      assert.equal(context.remainingFrames, 23);
    }
    return steps.shift();
  } });
  try {
    const receipt = await tools.select('p', input, token, {});
    assert.equal(receipt.status, 'selected');
    assert.deepEqual(receipt.trace.map(step => step.tool),
      ['clip_search', 'get_frames', 'decision_validation', 'get_frames']);
  } finally {
    db.close();
  }
});
test('block stale queries, accept identical shot ids in two separate production tasks', async () => {
  let release;
  const wait = new Promise((resolve) => release = resolve);
  let started;
  const entered = new Promise((resolve) => started = resolve);
  let delayed = true;
  const { tools, db } = setup({ model: async ({ frames }) => {
    if (delayed) { delayed = false; started(); await wait; }
    return frames.length ? selected : read;
  } });
  const earlier = assert.rejects(tools.select('p', input, token, {}), /改变|过期/);
  await entered;
  const newer = await tools.select('p', { ...input, selection:{...input.selection,subtitle:'镜头条件更新'}, queryId: 'new', criteriaRevision: 2 }, token, {});
  release();
  await earlier;
  assert.equal(newer.status, 'selected');
  const records=db.prepare('SELECT queryId,input,receipt FROM opencut_verified_shot WHERE taskId=? ORDER BY rowid').all('task')
    .map(r=>[r.queryId,JSON.parse(r.input).subtitle,JSON.parse(r.receipt).status]);
  assert.deepEqual(records,[['q','完整动作','superseded'],['new','镜头条件更新','selected']]);
  assert.equal((await tools.select('p', { ...input, taskId: 'different' }, token, {})).status, 'selected');
  db.close();
});
test('Missing pixels, duplicate frames, half-open end, budget and stops cannot create an accepted interval', async () => {
  const runner = async (decide, getFrames, extra = {}) => runClipSelection({ shot, candidates: [candidate],
    skill: 'v5', signal: token, decide, getFrames, ...extra });
  const decision = async ({ context }) => context.trace.length > 1 ? selected : read;
  const missing = await runner(decision, async ({ times }) => testFrames(times).map((f) => ({...f, bytes: null, frameRef:null})));
  assert.equal(missing.status,'blocked');
  const unknown = await runner(decision, async ({ times }) => testFrames(times).map((f) => ({...f, frameAtSec:null})));
  assert.equal(unknown.status,'blocked');
  assert.equal(unknown.frames.length,0);
  const earlier = await runner(decision, async ({ times }) => testFrames(times).map((f) => ({...f, frameAtSec: 0.5})));
  assert.equal(earlier.status,'blocked');
  assert.equal(earlier.frames.length,1);
  assert.deepEqual(earlier.reviewWindows[0],{assetId,fromSec:1,toSec:4,frameAtSec:0.5,resolved:false});
  const unexaminedMiddle = await runner(async({frames})=>frames.length ? {...selected,evidenceIds:[0,1]}
    : {...read,times:[1,4]},async({times})=>testFrames(times));
  assert.equal(unexaminedMiddle.status,'blocked');
  assert.match(unexaminedMiddle.reason,/每个覆盖段/);
  const boundary = await runner(async ({ frames }) => frames.length ? {...selected, toSec: 4} : read, async ({times}) => testFrames(times));
  assert.equal(boundary.status, 'blocked');
  assert.match((await runner(async () => read, async () => [], {frameBudget: 2})).reason, /预算/);
  const gap = await runner(async ({frames}) => frames.length ? { action: 'missing', reason:'未见可读钢印' } : read, async ({times}) => testFrames(times));
  assert.equal(gap.status,'missing');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runner(decision, async () => [], {signal: controller.signal}));
});

test('authorized trim re-inspects the same original and judges surviving requirements using only retained frames', async () => {
  let accept = false, checks = 0;
  const { tools, db } = setup({ model: async ({ context, frames }) => {
    if (!context.retainedRange) return frames.length ? selected : read;
    assert.equal(context.acceptedOmission, '准备阶段');
    assert.equal(context.originalShot.subtitle, shot.subtitle);
    assert.ok(context.evidence.every((frame) => frame.frameAtSec >= 2 && frame.frameAtSec < 4.2));
    assert.equal(frames.length, context.evidence.length);
    checks++;
    return { satisfied: accept, reason: accept ? '保留了结果和闭合动作' : '区间未见结果' };
  } });
  const accepted = await tools.select('p', input, token, {});
  const crop = { ...input, ...accepted.chosenRange, sourceIn: 2, sourceOut: 4.2, omitted: '准备阶段', messageId: 'u' };
  await assert.rejects(tools.trim('p', crop, token, {}), /未通过复核/);
  accept = true;
  const result = await tools.trim('p', crop, token, { modelId:'mock' });
  assert.equal(result.omitted, '准备阶段');
  assert.equal(result.reason, '保留了结果和闭合动作');
  assert.equal(result.evidence.length, 6);
  await assert.rejects(tools.trim('p', {...crop, sourceOut: 5}, token, {}), /授权缩短/);
  await assert.rejects(tools.trim('p', {...crop, omitted:''}, token, {}), /明确确认/);
  assert.equal(checks, 2);
  db.close();
});
test('unproven action remains missing when its examined interval would also fail to save', async()=>{
  const { tools, db } = setup({model:async({frames})=>frames.length
    ? {...selected, action:'missing',reason:'只见悬挂结果，未见离手动作。'} : read,
    validateContinuousRange:()=>{throw Error('当前测试索引不能存跨段范围。')}});
  const outcome=await tools.select('p',input,token,{});
  assert.equal(outcome.status,'missing');
  assert.equal(outcome.chosenRange,undefined);
  assert.deepEqual(outcome.selected,[]);
  assert.match(outcome.reason,/未见离手动作.*另有保存限制/);
  assert.equal(outcome.savingLimitation,'当前测试索引不能存跨段范围。');
  db.close();
});

// The library keeps SQLite open for the server lifetime. End the child before
// removing its fixture so that Windows releases the database handles.
function libraryTest(name, verify) {
  test(name, async t => {
    if (process.argv.includes('--library-fixture')) {
      const home = process.env.OPENCUT_AD_HOME;
      const projectId = 'media-stream-fixture';
      await writeFile(join(home, 'library.json'), JSON.stringify({ projectId }));
      const { handle } = await import('./local-library.mjs');
      return verify({ t, home, projectId, handle, url: 'http://localhost/api/ad-library/', headers: { host: 'localhost' } });
    }
    const root = await mkdtemp(join(tmpdir(), 'opencut-media-library-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const home = join(root, 'library');
    await mkdir(home);
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const { stdout } = await promisify(execFile)(process.execPath,
      ['--test-name-pattern=^' + name, fileURLToPath(import.meta.url), '--library-fixture'], {
        windowsHide: true, env: { ...env, OPENCUT_AD_HOME: home, CODEX_HOME: root, OPENCUT_AD_FIXTURE: '',
          OPENCUT_AD_SCRIPT_PROVIDER: 'codex', OPENFILM_AD_LUNA_TRANSPORT: 'codex' },
      });
    assert.ok(stdout.includes(name));
  });
}

libraryTest('media profile pins its own Codex model and compatible effort across chat and media changes', async ({ handle, headers, projectId, url }) => {
  const { updateAiSettings, beginAiOperation } = await import('../ad-runtime/ai-settings.mjs');
  const models = ['gpt-6.3-astra', 'gpt-6.1-sol'].map((slug, index) => ({ slug, visibility: 'list', input_modalities: ['text', 'image'],
    supported_reasoning_levels: index === 0 ? [{ effort: 'high' }, { effort: 'low' }] : [{ effort: 'low' }] }));
  await writeFile(join(process.env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models }));
  const signal = new AbortController().signal;
  await updateAiSettings({ codexModel: models[0].slug, mediaModel: models[1].slug, reasoningEffort: 'high' }, signal);
  const { token } = await beginAiOperation(new Request(url));
  const read = async extra => {
    const result = await handle(new Request(url + 'command/getMediaProfile?projectId=' + projectId, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json', ...extra }, body: '{}',
    }), ['command', 'getMediaProfile']);
    assert.equal(result.status, 200);
    const profile = await result.json();
    return [profile.modelId, profile.reasoningEffort, profile.transport];
  };
  assert.deepEqual(await read({}), [models[1].slug, 'default', 'codex']);
  await updateAiSettings({ reasoningEffort: 'low' }, signal);
  assert.deepEqual(await read({}), [models[1].slug, 'low', 'codex']);
  await updateAiSettings({ mediaModel: models[0].slug }, signal);
  assert.deepEqual(await read({}), [models[0].slug, 'low', 'codex']);
  assert.deepEqual(await read({ 'x-opencut-ai-operation': token }), [models[1].slug, 'default', 'codex']);
});

libraryTest('media GET opens on demand and survives cancellation with a read still in flight', async ({ t, home, projectId, handle, url, headers }) => {
  const catalog = await handle(new Request(url + 'catalog', { headers }), ['catalog']);
  assert.equal(catalog.status, 200);

  const ref = 'assets/fixture.mp4';
  const filename = join(home, 'media', ref);
  const bytes = Buffer.concat([Buffer.alloc(65536, 1), Buffer.alloc(65536, 2), Buffer.alloc(65536, 3)]);
  await mkdir(join(home, 'media', 'assets'), { recursive: true });
  await writeFile(filename, bytes);
  // The route serves bytes from registered sources without decoding them.
  const db = new DatabaseSync(join(home, 'ad.sqlite'));
  try {
    db.prepare(`INSERT INTO ad_asset (assetId, projectId, importedRef, mediaRef, filename, mediaKind, contentHash, metadata)
      VALUES ('asset', ?, ?, ?, 'fixture.mp4', 'video', 'fixture-hash', '{}')`).run(projectId, ref, ref);
  } finally {
    db.close();
  }
  const download = (range) => handle(new Request(url + 'media?' + new URLSearchParams({ ref, projectId }), {
    headers: { ...headers, ...(range && { range }) },
  }), ['media']);

  let source;
  const open = fs.ReadStream.prototype._construct;
  const instrumented = t.mock.method(fs.ReadStream.prototype, '_construct', function (done) {
    if (this.path === filename) source = this;
    return open.call(this, done);
  });
  try {
    const unopened = await download();
    assert.equal(unopened.status, 200);
    await unopened.body.cancel();
    await nextTurn();
    assert.ok(!source, 'canceling before the first read must not open the file');

    const response = await download();
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    assert.ok((await reader.read()).value.byteLength > 0);
    assert.ok(source);
    const closed = new Promise((resolve) => source.once('close', resolve));
    const canceled = reader.cancel();
    try {
      // Deliver the late event that previously reached the closed Web stream.
      assert.doesNotThrow(() => source.emit('data', Buffer.alloc(1)));
    } finally {
      await canceled;
      await closed;
    }
    assert.equal((await reader.read()).done, true);
  } finally {
    instrumented.mock.restore();
  }

  const full = await download();
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  const partial = await download('bytes=65520-65551');
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 65520-65551/${bytes.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(65520, 65552));
});

test('read-only material query checks real frame references without reserving a shot or admitting excluded assets', async () => {
  const { tools, db } = setup();
  const scope = { targetSkuId: 'sku', visual: '显示动作和结果', assetIds: [assetId] };
  const receipt = await tools.query('p', scope, token, {});
  assert.equal(receipt.status, 'selected');
  assert.deepEqual([receipt.sourceIn, receipt.sourceOut], [1, 4.2]);
  assert.deepEqual(receipt.evidence.map(f => f.frameAtSec), [1, 3, 4]);
  assert.equal((await tools.query('p', { ...scope, assetIds: ['other'] }, token, {})).status, 'missing');
  assert.equal(db.prepare('SELECT count(*) AS n FROM opencut_verified_shot').get().n, 0);
  db.close();
});
