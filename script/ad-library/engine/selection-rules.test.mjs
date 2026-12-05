import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { selectByModel } from './selection-model.mjs';
import {
  prepareSegmentSelection,
  shortlistAssetCards,
  validateAssetMatches,
  validateSelection,
} from './selection-rules.mjs';

function asset(number, tags = []) {
  return { assetId: String(number), summary: '同规格素材', tags, contentType: '操作演示', durationSec: 8, mediaRef: '/private/file' };
}

const matchesFrom = (cards) => cards.map(({ assetId }) => ({ assetId, reason: '画面内容相关' }));

test('full tags and descriptions rank assets; model input is capped at 12', () => {
  const cards = Array.from({ length: 45 }, (_, number) => asset(number));
  cards[43] = asset(43, ['结果/旧值']);
  cards[44] = asset(44, ['动作/已归位', '结果/旧值', '结果/同一维度的另一项']);
  const result = shortlistAssetCards(cards, ['操作阶段/完全不同', '结果展示/新值', '结果展示/重复要求']);
  assert.equal(result.cards.length, 12);
  assert.deepEqual(result.cards.slice(0, 3).map(({ assetId }) => assetId), ['44', '43', '0']);
  assert.deepEqual(result.fallbackMatches.map(({ score }) => score), [2, 1, 0, 0, 0]);
  assert.deepEqual(result.fallbackMatches[0].matchedDimensions, ['操作阶段', '结果展示']);
  assert.ok(result.fallbackMatches.every(({ fallback }) => fallback));
  assert.ok(result.cards.every((card) => !Object.hasOwn(card, 'mediaRef')));
  const noOverlap = shortlistAssetCards(cards, ['场所/某位置']);
  assert.deepEqual(noOverlap.fallbackMatches.map(({ assetId }) => assetId), ['0', '1', '2', '3', '4']);
});

test('a whole tag outweighs a shared dimension, and the description word counts too', () => {
  const exact = asset(1, ['操作阶段/收纳归位', '展示对象/剪钳']);
  const sameDimension = asset(2, ['操作阶段/剪断', '展示对象/花椰菜']);
  const described = { ...asset(3, []), summary: '手持剪钳把三把刀贴回收纳归位板' };
  const result = shortlistAssetCards([sameDimension, described, exact], ['操作阶段/收纳归位', '展示对象/剪钳'], ['收纳归位', '剪钳']);
  assert.deepEqual(result.fallbackMatches.map(({ assetId }) => assetId), ['1', '3', '2']);
  assert.deepEqual(result.fallbackMatches[0].matchedTags, ['操作阶段/收纳归位', '展示对象/剪钳']);
  assert.deepEqual(result.fallbackMatches[0].matchedDimensions, []);
  assert.deepEqual(result.fallbackMatches[1].matchedTerms, ['收纳归位', '剪钳']);
  assert.deepEqual(result.fallbackMatches[2].matchedDimensions, ['操作阶段', '展示对象']);
  // 完整标签 3 分 ×2 = 6；描述命中 2 分 ×2 = 4；仅同维度 1 分 ×2 = 2
  assert.deepEqual(result.fallbackMatches.map(({ score }) => score), [6, 4, 2]);
  assert.match(result.fallbackMatches[2].reason, /同维度/);
});

test('first-stage results maintain model order up to five and reject unknown or duplicate ids', () => {
  const { cards } = shortlistAssetCards(Array.from({ length: 8 }, (_, number) => asset(number)));
  const assetMatches = matchesFrom([...cards].reverse());
  assert.deepEqual(validateAssetMatches({ decision: { assetMatches }, cards }), assetMatches.slice(0, 5));
  assert.deepEqual(validateAssetMatches({ decision: { assetMatches: [] }, cards }), []);
  assert.throws(() => validateAssetMatches({ decision: { assetMatches: [assetMatches[0], assetMatches[0]] }, cards }),
    { code: 'INVALID_SELECTION' });
  assert.throws(() => validateAssetMatches({ decision: { assetMatches: [{ assetId: 'missing', reason: '理由' }] }, cards }),
    { code: 'INVALID_SELECTION' });
});

const shot = {
  shot: 7, total: 19, voiceover: '而且它还配了一个磁吸刀套', subtitle: '磁吸刀套',
  visual: '剪刀贴回磁吸板', durationSec: 3.2, tagRequirements: ['操作阶段/收纳剪刀'],
};
const segment = (ordinal, usability = 'usable') => ({
  rangeId: 'run:' + ordinal, fromSec: 4, toSec: 6, description: '手持剪刀清晰贴回收纳板', usability,
});

test('second-stage input keeps full copy, shot position, asset evidence and only usable ranges', () => {
  const copy = Array.from({ length: 19 }, (_, position) => '文案' + (position + 1)).join('\n');
  const item = {
    ...asset(1, ['操作阶段/贴回']),
    segments: [segment(0), segment(1, 'degraded'), segment(2, 'unusable'), { ...segment(3), frameRef: 'private' }],
  };
  assert.deepEqual(prepareSegmentSelection({ shot, copy, assets: [item] }), {
    ...shot,
    copy,
    assets: [{
      assetId: '1', summary: item.summary, tags: item.tags, contentType: item.contentType, durationSec: 8,
      segments: [segment(0), segment(3)],
    }],
  });
});

test('selection preserves all legal ranges, including exact subranges and entire segments', () => {
  const ranges = Array.from({ length: 6 }, (_, ordinal) => segment(ordinal));
  const selected = [
    { rangeId: 'run:0', reason: '整段' },
    { rangeId: 'run:1', fromSec: null, toSec: null, reason: '整段' },
    ...ranges.slice(2).map(({ rangeId }) => ({ rangeId, fromSec: 4.5, toSec: 5.5, reason: '清晰的贴回动作' })),
  ];
  const result = validateSelection({ decision: { selected, missing: null }, ranges, durationSec: shot.durationSec });
  assert.equal(result.selected.length, 6);
  assert.deepEqual(result.selected.slice(0, 2), selected.slice(0, 2).map((item) => ({ ...item, fromSec: 4, toSec: 6 })));
  assert.deepEqual(result.selected.slice(2), selected.slice(2));
  const missing = { selected: [], missing: '缺少剪刀挂回过程的清晰画面' };
  assert.deepEqual(validateSelection({ decision: missing, ranges, durationSec: shot.durationSec }), missing);
});

test('an invalid range rejects the entire decision and reports which condition failed', () => {
  const ranges = [segment(0), segment(1, 'degraded'), segment(2, 'unusable'),
    { ...segment(3), fromSec: 1, toSec: 6 }, segment(4)];
  const first = { rangeId: 'run:0', reason: '合格' };
  const validate = (item, isCurrent) => validateSelection({
    decision: { selected: [first, { reason: '画面可用', ...item }], missing: null },
    ranges, durationSec: shot.durationSec, isCurrent,
  });
  for (const [item, reason] of [
    [{ rangeId: 'unknown' }, /不在输入/],
    [{ rangeId: 'run:1' }, /不符合可用/],
    [{ rangeId: 'run:2' }, /不符合可用/],
    [{ rangeId: 'run:3', fromSec: 1.5, toSec: 6 }, /超过镜头时长/],
    [{ rangeId: 'run:4', fromSec: 3, toSec: 5 }, /超出索引/],
    [{ rangeId: 'run:4', fromSec: 5 }, /起止点无效/],
    [{ rangeId: 'run:4', fromSec: NaN, toSec: 5 }, /起止点无效/],
    [{ rangeId: 'run:0' }, /重复/],
  ]) {
    assert.throws(() => validate(item), (error) => error.code === 'INVALID_SELECTION' &&
      error.rejectedReasons.length === 1 && reason.test(error.rejectedReasons[0].reason));
  }
  assert.throws(() => validate({ rangeId: 'run:4' }, (range) => range.rangeId !== 'run:4'), { code: 'STALE_SELECTION' });
  assert.throws(() => validateSelection({ decision: { selected: [], missing: null }, ranges, durationSec: 3 }),
    { code: 'INVALID_SELECTION' });
});

test('both stages use the configured Luna profile and send text with distinct structured schemas', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'openfilm-selector-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'providers.json'), JSON.stringify({ keys: { openai: 'test-key' } }), { mode: 0o600 });
  const env = {
    OPENFILM_HOME: home, OPENFILM_AD_LUNA_TRANSPORT: 'api', OPENFILM_OPENAI_URL: 'https://selector.test',
  };
  const before = Object.entries(env).map(([key]) => [key, process.env[key]]);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const payload = { ...shot, copy: '文案全文', assets: [asset(1)] };
  const profile = { modelId: 'gpt-5.6-luna', providerRef: 'openai', configured: true, acceptedMediaTypes: ['video'] };
  const replies = [
    { assetMatches: [{ assetId: '1', reason: '可见剪刀' }] },
    { selected: [], missing: '缺少贴回动作' },
  ];
  const names = ['ad_shot_asset_selection', 'ad_shot_segment_selection'];
  const skill = '优先确认画面中是否完成了贴回动作。';
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://selector.test/v1/responses');
    assert.equal(options.headers.authorization, 'Bearer test-key');
    assert.equal(options.redirect, 'error');
    const request = JSON.parse(options.body);
    assert.equal(request.model, profile.modelId);
    assert.equal(request.store, false);
    assert.ok(request.instructions.includes(skill));
    assert.deepEqual(request.input[0].content, [{ type: 'input_text', text: JSON.stringify(payload) }]);
    const format = request.text.format;
    assert.equal(format.name, names[seen.length]);
    assert.equal(format.strict, true);
    assert.equal(format.schema.additionalProperties, false);
    const response = replies[seen.length];
    seen.push(format.schema);
    return Response.json({
      status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(response) }] }],
    });
  });
  assert.deepEqual(await selectByModel({ stage: 'assets', payload, profile, skill }), replies[0]);
  assert.deepEqual(await selectByModel({ stage: 'segments', payload, profile, skill }), replies[1]);
  assert.deepEqual(seen[0].required, ['assetMatches']);
  assert.deepEqual(seen[1].required, ['selected', 'missing']);
  assert.deepEqual(seen[1].properties.selected.items.properties.fromSec.type, ['number', 'null']);
});
