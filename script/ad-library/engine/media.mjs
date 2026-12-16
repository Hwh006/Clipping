import { createHash, randomUUID } from 'node:crypto';
import { shortlistAssetCards, validateAssetMatches, prepareSegmentSelection, validateSelection } from './selection-rules.mjs';
import { selectByModel as chooseWithLuna } from './selection-model.mjs';
import { buildRule, canonicalTag, categories, evidenceTags, filterTagDimensions, ruleInput, ruleKey, uploadedCategory } from './media-rules.mjs';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, posix } from 'node:path';
import { inside, kindOf, readable } from './files.mjs';
import { probe } from './probe.mjs';
import { ffmpeg, kill } from './ffmpeg.mjs';
import {
  analyzeMedia,
  videoFrames,
  mediaError,
  validateAnalysis,
  checkLunaProfile,
  lunaCredentialAvailable,
  supportedProfile,
  lunaTransport,
} from './media-analysis.mjs';

const generated = 'assets/ad-library/';
const leaseMs = 60_000;
// 单条解析约 130–170 秒，瓶颈在抽帧与模型调用。原为硬编码 2，批量上传时队列吞吐过低。
const maxActiveRuns = 4;
const schema = `
CREATE TABLE IF NOT EXISTS ad_profile(projectId TEXT PRIMARY KEY, profile TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ad_asset(
  assetId TEXT PRIMARY KEY, projectId TEXT NOT NULL, importedRef TEXT NOT NULL,
  mediaRef TEXT NOT NULL, filename TEXT NOT NULL, mediaKind TEXT NOT NULL,
  contentHash TEXT NOT NULL, metadata TEXT NOT NULL, boundSkuId TEXT REFERENCES sku(skuId),
  bindingRevision INTEGER NOT NULL DEFAULT 0, latestRunId TEXT, publishedRunId TEXT,
  UNIQUE(projectId,importedRef,contentHash)
);
CREATE INDEX IF NOT EXISTS ad_assets_by_sku ON ad_asset(projectId,boundSkuId);
CREATE TABLE IF NOT EXISTS ad_run(
  runId TEXT PRIMARY KEY, assetId TEXT NOT NULL REFERENCES ad_asset(assetId),
  requestId TEXT NOT NULL, intent TEXT NOT NULL, skuId TEXT NOT NULL, bindingRevision INTEGER NOT NULL,
  context TEXT NOT NULL, status TEXT NOT NULL, lease TEXT, leaseUntil INTEGER, result TEXT,
  errorCode TEXT, error TEXT, UNIQUE(assetId,requestId)
);
CREATE TABLE IF NOT EXISTS ad_segment(
  segmentId TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES ad_run(runId), ordinal INTEGER NOT NULL,
  sourceInSec REAL NOT NULL, sourceOutSec REAL NOT NULL, previewRef TEXT NOT NULL,
  description TEXT NOT NULL, tags TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL,
  contentHash TEXT NOT NULL, UNIQUE(runId,ordinal)
 );
CREATE TABLE IF NOT EXISTS ad_opening_override(
  segmentId TEXT PRIMARY KEY REFERENCES ad_segment(segmentId), revision INTEGER NOT NULL, tags TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ad_clip_index(
  assetId TEXT NOT NULL REFERENCES ad_asset(assetId), runId TEXT NOT NULL REFERENCES ad_run(runId),
  ordinal INTEGER NOT NULL, fromSec REAL NOT NULL, toSec REAL NOT NULL, category TEXT NOT NULL,
  description TEXT NOT NULL, tags TEXT NOT NULL, usability TEXT NOT NULL, reason TEXT,
  PRIMARY KEY(runId,ordinal)
);
CREATE TABLE IF NOT EXISTS ad_asset_index(
  assetId TEXT NOT NULL REFERENCES ad_asset(assetId),
  runId TEXT NOT NULL REFERENCES ad_run(runId),
  summary TEXT NOT NULL,
  tags TEXT NOT NULL,
  contentType TEXT NOT NULL,
  durationSec REAL NOT NULL,
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(runId)
);
CREATE INDEX IF NOT EXISTS ad_asset_index_by_asset ON ad_asset_index(assetId);
CREATE TABLE IF NOT EXISTS ad_asset_opening_override(
  assetId TEXT NOT NULL REFERENCES ad_asset(assetId),
  runId TEXT NOT NULL REFERENCES ad_run(runId),
  fromSec REAL NOT NULL,
  toSec REAL NOT NULL,
  revision INTEGER NOT NULL,
  tags TEXT NOT NULL,
  PRIMARY KEY(assetId, runId, fromSec, toSec)
);
CREATE TABLE IF NOT EXISTS ad_frame(
  runId TEXT NOT NULL REFERENCES ad_run(runId), atSec REAL NOT NULL, ref TEXT NOT NULL UNIQUE,
  PRIMARY KEY(runId,atSec)
);
CREATE TABLE IF NOT EXISTS ad_rule(ruleId TEXT PRIMARY KEY, document TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ad_attempt(runId TEXT NOT NULL REFERENCES ad_run(runId), attempt INTEGER NOT NULL, startedAt INTEGER NOT NULL, endedAt INTEGER, reason TEXT, PRIMARY KEY(runId,attempt));`;

const openingLabels = ['动作开场', '结果开场', '部件细节开场'];
function openingLabel(raw) {
  const parts = tagKey(raw).split('/');
  const leaf = parts.at(-1);
  return (parts.length === 1 || parts.at(-2) === '开场用途') && openingLabels.includes(leaf) ? leaf : null;
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw mediaError('FIELD_REQUIRED', '缺少字段 ' + field);
  return value.trim();
}
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function validProfile(input) {
  if (!supportedProfile(input)) {
    throw mediaError('PROFILE_INVALID', '请选择列表中的解析模型。');
  }
  if (
    !Array.isArray(input.acceptedMediaTypes) ||
    !input.acceptedMediaTypes.length ||
    input.acceptedMediaTypes.some((x) => !['video', 'image'].includes(x))
  )
    throw mediaError('PROFILE_INVALID', '请至少选择一种可分析的媒体类型。');
  return {
    providerRef: input.providerRef,
    modelId: input.modelId,
    ...(input.providerRef === 'openai' && input.transport === 'codex' ? { transport: 'codex' } : {}),
    acceptedMediaTypes: [...new Set(input.acceptedMediaTypes)],
    configured: true,
  };
}
async function cutVideo(root, sourceRef, outRef, range, signal) {
  signal.throwIfAborted();
  const dest = inside(root, outRef);
  await mkdir(dirname(dest), { recursive: true });
  const temp = inside(root, outRef + '.part.mp4');
  const { proc, done } = ffmpeg(
    [
      '-ss',
      String(range.fromSec),
      '-i',
      inside(root, sourceRef),
      '-t',
      String(range.toSec - range.fromSec),
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      'pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      temp,
    ],
    { timeoutMs: 10 * 60_000, what: '裁出广告素材短片' }
  );
  const cancel = () => kill(proc);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await done;
    await rename(temp, dest);
  } finally {
    signal.removeEventListener('abort', cancel);
    await rm(temp, { force: true });
  }
}
function normalize(text) {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

const tagKey = (raw) => normalize(canonicalTag(raw));
function queryTerms(criteria = {}) {
  if (typeof criteria === 'string') criteria = { description: criteria };
  if (!criteria || Array.isArray(criteria) || typeof criteria !== 'object')
    throw mediaError('INVALID_CRITERIA', '查询条件应为对象。');
  const phrases = [];
  for (const key of ['tags', 'terms']) {
    if (criteria[key] === undefined) continue;
    if (!Array.isArray(criteria[key]) || criteria[key].some((t) => typeof t !== 'string' || !t.trim())) {
      throw mediaError('INVALID_CRITERIA', '查找标签和词项应为非空文字列表。');
    }
    phrases.push(...criteria[key]);
  }
  if (criteria.description !== undefined) {
    if (typeof criteria.description !== 'string') throw mediaError('INVALID_CRITERIA', '画面说明需要文字。');
    phrases.push(criteria.description);
  }
  return [...new Set(phrases.map(normalize).filter(Boolean))];
}

export function createMediaService(
  catalog,
  { analyze = analyzeMedia, cut = cutVideo, retryDelayMs = 1000, preprocessingSkill, outputKind = 'legacy',
    selectByModel = chooseWithLuna, selectionSkill, legacySelectionSkill = selectionSkill, resolveDeepSeekKey,
    resolveRunProfile, onModelEvent } = {}
) {
  const { db } = catalog;
  db.exec(schema);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  transaction(db, () => {
    for (const [table, column, definition] of [
      ['ad_asset', 'uploadCategory', 'TEXT'],
      ['ad_segment', 'category', 'TEXT'],
      ['ad_clip_index', 'displayCount', "TEXT CHECK(displayCount IN ('single','multiple'))"],
      ['ad_run', 'attempts', 'INTEGER NOT NULL DEFAULT 0'],
      ['ad_run', 'nextTryAt', 'INTEGER'],
      ['ad_run', 'outputKind', "TEXT NOT NULL DEFAULT 'legacy'"],
    ]) {
      if (!all('PRAGMA table_info(' + table + ')').some((c) => c.name === column))
        db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
    }
  });
  const jobControllers = new Map();
  function frozenRule(keyInput, rules) {
    const key = ruleKey(keyInput);
    const existing = get('SELECT document FROM ad_rule WHERE ruleId=?', key);
    if (existing) return JSON.parse(existing.document);
    const rule = buildRule(keyInput, rules);
    run('INSERT INTO ad_rule VALUES(?,?)', key, JSON.stringify(rule));
    return rule;
  }
  const stopping = new AbortController();
  const projectPaths = new Map();
  const active = new Set();
  let pending = null;
  let wakeTimer;

  function profile(id) {
    const saved = get('SELECT profile FROM ad_profile WHERE projectId=?', id);
    const p = saved && JSON.parse(saved.profile);
    if (supportedProfile(p)) return p;
    return {
      providerRef: 'openai',
      modelId: lunaTransport() === 'codex' ? 'gpt-5.6-luna' : 'gpt-6-luna',
      acceptedMediaTypes: ['video', 'image'],
      configured: false,
    };
  }
  async function shownProfile(p) {
    const { credentialRef, ...publicProfile } = p;
    return {
      ...publicProfile,
      credentialAvailable: p.transport === 'codex' || (p.providerRef === 'deepseek' && p.transport === 'api' && resolveDeepSeekKey
        ? Boolean(await resolveDeepSeekKey(credentialRef)) : await lunaCredentialAvailable(p.providerRef)),
      /* Codex is the local OpenAI sign-in: a DeepSeek profile always answers over its own HTTP API. */
      transport: p.transport ?? (p.providerRef === 'deepseek' ? 'api' : lunaTransport()),
    };
  }

  function source(projectId, id) {
    const row = get('SELECT * FROM ad_asset WHERE projectId=? AND assetId=?', projectId, required(id, 'assetId'));
    if (!row) throw mediaError('ASSET_NOT_FOUND', '在此项目中找不到原素材。', 404);
    return row;
  }
  function assetIndexFor(assetId, runId) {
    if (!runId) return null;
    const row = get('SELECT * FROM ad_asset_index WHERE assetId=? AND runId=?', assetId, runId);
    return row ? { ...row, tags: JSON.parse(row.tags) } : null;
  }
  function openingOverrides(asset) {
    return new Map(all(
      'SELECT fromSec,toSec,revision,tags FROM ad_asset_opening_override WHERE assetId=? AND runId=?',
      asset.assetId, asset.publishedRunId
    ).map((row) => [JSON.stringify([row.fromSec, row.toSec]), row]));
  }
  function openingFields(rawTags, override) {
    const modelOpeningTags = [...new Set(rawTags.map(openingLabel).filter(Boolean))];
    const openingTags = override ? JSON.parse(override.tags).map(openingLabel).filter(Boolean) : modelOpeningTags;
    return {
      modelOpeningTags,
      openingTags,
      openingMode: override ? 'manual' : 'auto',
      openingRevision: override?.revision ?? 0,
    };
  }
  function rowsFor(asset) {
    if (!asset.publishedRunId) return [];
    const current = openingOverrides(asset);
    return all(
      'SELECT * FROM ad_segment WHERE runId=? ORDER BY sourceInSec,ordinal',
      asset.publishedRunId
    ).map((s) => {
      const rawTags = evidenceTags(JSON.parse(s.tags));
      const override = current.get(JSON.stringify([s.sourceInSec, s.sourceOutSec])) ??
        get('SELECT revision,tags FROM ad_opening_override WHERE segmentId=?', s.segmentId);
      const opening = openingFields(rawTags, override);
      return {
        segmentId: s.segmentId,
        clipId: s.segmentId,
        assetId: asset.assetId,
        category: uploadedCategory(asset.uploadCategory),
        publishRevision: asset.publishedRunId,
        sourceIn: s.sourceInSec,
        sourceOut: s.sourceOutSec,
        sourceAssetId: asset.assetId,
        skuId: asset.boundSkuId,
        sourceInSec: s.sourceInSec,
        sourceOutSec: s.sourceOutSec,
        previewRef: s.previewRef,
        sourceRef: asset.mediaRef,
        tags: [...rawTags.filter((tag) => !openingLabel(tag)), ...opening.openingTags.map((t) => '开场用途/' + t)],
        ...opening,
        description: s.description,
      };
    });
  }

  function indexedRows(asset, assetTags = []) {
    const overrides = openingOverrides(asset);
    return all(
      'SELECT * FROM ad_clip_index WHERE runId=? AND assetId=? ORDER BY ordinal',
      asset.publishedRunId, asset.assetId
    ).map((item) => ({
      ...item,
      segmentId: item.runId + ':' + item.ordinal,
      tags: JSON.parse(item.tags),
      ...openingFields(assetTags, overrides.get(JSON.stringify([item.fromSec, item.toSec]))),
    }));
  }

  function setOpeningTags(project, input) {
    if (!Array.isArray(input.openingTags) || input.openingTags.some((t) => !openingLabels.includes(t)))
      throw mediaError('INVALID_OPENING_TAGS', '请选择有效的开场用途。');
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
      throw mediaError('INVALID_REVISION', '缺少开场标签的有效版本。');
    return transaction(db, () => {
      const historical = input.assetId == null && get(
        `SELECT a.assetId,a.publishedRunId AS runId,s.sourceInSec AS fromSec,s.sourceOutSec AS toSec,s.segmentId
         FROM ad_asset a JOIN ad_segment s ON s.runId=a.publishedRunId
         WHERE a.projectId=? AND s.segmentId=?`, project.id, required(input.segmentId, 'segmentId')
      );
      if (input.assetId == null && !historical)
        throw mediaError('SEGMENT_NOT_FOUND', '此片段已更新或不在当前项目的可编辑素材中。', 404);
      const { assetId, runId, fromSec, toSec } = historical || input;
      const asset = source(project.id, assetId);
      if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) || fromSec < 0 || fromSec >= toSec)
        throw mediaError('INVALID_INTERVAL', '请输入有效的开场时码。');
      if (asset.publishedRunId !== runId)
        throw mediaError('REVISION_CONFLICT', '素材索引已更新，请刷新后再修改开场用途。', 409);
      const indexed = get(
        'SELECT 1 FROM ad_clip_index WHERE assetId=? AND runId=? AND fromSec=? AND toSec=?',
        assetId, runId, fromSec, toSec
      );
      const legacy = historical || get(
        'SELECT segmentId FROM ad_segment WHERE runId=? AND sourceInSec=? AND sourceOutSec=?',
        runId, fromSec, toSec
      );
      if (!indexed && !legacy)
        throw mediaError('SEGMENT_NOT_FOUND', '此片段已更新或不在当前项目的可编辑素材中。', 404);
      activeSku(asset.boundSkuId);
      const current = get(
        'SELECT revision FROM ad_asset_opening_override WHERE assetId=? AND runId=? AND fromSec=? AND toSec=?',
        assetId, runId, fromSec, toSec
      )?.revision ?? (legacy && get('SELECT revision FROM ad_opening_override WHERE segmentId=?', legacy.segmentId)?.revision) ?? 0;
      if (current !== input.expectedRevision)
        throw mediaError('REVISION_CONFLICT', '开场标签已修改，请刷新片段。', 409);
      run(
        `INSERT INTO ad_asset_opening_override(assetId,runId,fromSec,toSec,revision,tags) VALUES(?,?,?,?,?,?)
        ON CONFLICT(assetId,runId,fromSec,toSec) DO UPDATE SET revision=excluded.revision,tags=excluded.tags`,
        assetId, runId, fromSec, toSec, current + 1,
        JSON.stringify([...new Set(input.openingTags)].map((tag) => '开场用途/' + tag))
      );
      if (indexed) return indexedRows(asset, assetIndexFor(assetId, runId)?.tags)
        .find((s) => s.fromSec === fromSec && s.toSec === toSec);
      return rowsFor(asset).find((s) => s.segmentId === legacy.segmentId);
    });
  }

  function assetView(asset) {
    const last =
      asset.latestRunId && get('SELECT status,error,errorCode,attempts FROM ad_run WHERE runId=?', asset.latestRunId);
    const published =
      asset.publishedRunId && get('SELECT result,context,outputKind FROM ad_run WHERE runId=?', asset.publishedRunId);
    const result = published && JSON.parse(published.result);
    const publishedProfile = published && JSON.parse(published.context).profile;
    const assetIndex = assetIndexFor(asset.assetId, asset.publishedRunId);
    return {
      assetId: asset.assetId,
      filename: asset.filename,
      mediaKind: asset.mediaKind,
      mediaRef: asset.mediaRef,
      importedRef: asset.importedRef,
      uploadCategory: asset.uploadCategory,
      attempts: last?.attempts ?? 0,
      boundSkuId: asset.boundSkuId,
      bindingRevision: asset.bindingRevision,
      latestRunId: asset.latestRunId,
      publishedRunId: asset.publishedRunId,
      outputKind: published?.outputKind ?? null,
      publishedModelId: publishedProfile?.modelId ?? null,
      publishedProviderRef: publishedProfile?.providerRef ?? null,
      ...JSON.parse(asset.metadata),
      status: last?.status ?? 'unbound',
      error: last?.error ?? null,
      errorCode: last?.errorCode ?? null,
      description: assetIndex?.summary ?? result?.description ?? '',
      tags: assetIndex?.tags ?? evidenceTags(result?.tags ?? []),
      contentType: uploadedCategory(asset.uploadCategory),
      assetIndex,
      issues: result?.issues ?? [],
      segments: published?.outputKind === 'clip_index' ? [] : rowsFor(asset),
      ...(published?.outputKind === 'clip_index' ? { indexSegments: indexedRows(asset, assetIndex?.tags) } : {}),
    };
  }

  // An original lives at a fresh internal path even if the operator later overwrites the imported file.
  async function register(project, input) {
    if (input.uploadCategory && !categories.includes(input.uploadCategory))
      throw mediaError('INVALID_CATEGORY', '请选择上传类别。');
    const rel = required(input.mediaRef, 'mediaRef');
    if (posix.normalize(rel) !== rel || !rel.startsWith('assets/') || rel.startsWith(generated) || rel.includes('\\')) {
      throw mediaError('INVALID_SOURCE', '请从当前项目已导入的原素材中选择。');
    }
    const mediaKind = kindOf(rel);
    if (!['video', 'image'].includes(mediaKind)) throw mediaError('MEDIA_UNSUPPORTED', '只可登记视频或图片。');
    const src = readable(project.path, rel);
    const assetId = randomUUID();
    const originalFolder = generated + 'originals/' + assetId;
    const mediaRef = originalFolder + '/' + basename(rel);
    const dst = inside(project.path, mediaRef);
    await mkdir(dirname(dst), { recursive: true });
    let kept = false;
    try {
      await copyFile(src, dst);
      const contentHash = await digest(dst);
      const existing = get(
        'SELECT * FROM ad_asset WHERE projectId=? AND importedRef=? AND contentHash=?',
        project.id,
        rel,
        contentHash
      );
      if (existing) return assetView(existing);
      const meta = await probe(project.path, mediaRef);
      if (!(meta.width > 0 && meta.height > 0 && (mediaKind === 'image' || meta.duration > 0)))
        throw mediaError('MEDIA_UNREADABLE', '无法读取素材画面或时长。');
      const info = await stat(dst);
      const metadata = {
        durationSec: meta.duration ?? null,
        width: meta.width,
        height: meta.height,
        fps: meta.fps ?? null,
        size: info.size,
        mtime: info.mtimeMs,
        format: extname(rel).slice(1),
      };
      const inserted = run(
        `INSERT INTO ad_asset(assetId,projectId,importedRef,mediaRef,filename,mediaKind,contentHash,metadata,uploadCategory)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(projectId,importedRef,contentHash) DO NOTHING`,
        assetId,
        project.id,
        rel,
        mediaRef,
        basename(rel),
        mediaKind,
        contentHash,
        JSON.stringify(metadata),
        input.uploadCategory || null
      );
      kept = Boolean(inserted.changes);
      const asset = get(
        'SELECT * FROM ad_asset WHERE projectId=? AND importedRef=? AND contentHash=?',
        project.id,
        rel,
        contentHash
      );
      return assetView(asset);
    } finally {
      if (!kept) await rm(inside(project.path, originalFolder), { force: true, recursive: true });
    }
  }

  function activeSku(id) {
    const sku = get('SELECT * FROM sku WHERE skuId=?', required(id, 'skuId'));
    if (!sku) throw mediaError('SKU_NOT_FOUND', '找不到指定规格。', 404);
    const product = catalog.getProduct(sku.productId);
    if (!product || product.status !== 'active')
      throw mediaError('PRODUCT_UNAVAILABLE', '商品已停用或删除，请选择可用商品。');
    return { product, sku };
  }

  function loadPreprocessingSkill() {
    if (!preprocessingSkill) return;
    const skill = preprocessingSkill();
    const fields = [
      skill?.revision,
      skill?.rules?.tagging,
      ...categories.map((category) => skill?.rules?.segmentation?.[category]),
      ...(outputKind === 'clip_index'
        ? ['outcomeEvidence', 'repetitionCall', 'subjectClarity'].map((field) => skill?.rules?.descriptionEvidence?.[field])
        : categories.map((category) => skill?.rules?.selection?.[category])),
    ];
    if (outputKind === 'clip_index' && skill?.rules?.indexPrompts) {
      fields.push(...categories.map((category) => skill.rules.indexPrompts[category]));
    }
    if (!fields.every((value) => typeof value === 'string' && value.trim()))
      throw mediaError('SKILL_INVALID', '视频预处理 Skill 缺少版本或规则。', 503);
    return skill;
  }

  function enqueue(project, name, input, batchSkill, aiProfile) {
    const requestId = required(input.requestId, 'requestId');
    const result = transaction(db, () => {
      const asset = source(project.id, input.assetId);
      const isBind = name === 'bindAsset';
      const intent = JSON.stringify([
        name,
        isBind ? required(input.skuId, 'skuId') : null,
        input.expectedBindingRevision,
        ...(input.retryOf ? [input.retryOf] : []),
      ]);
      const prior = get('SELECT * FROM ad_run WHERE assetId=? AND requestId=?', asset.assetId, requestId);
      if (prior) {
        if (prior.intent !== intent) throw mediaError('REQUEST_CONFLICT', '此操作编号已用于另一项更改。', 409);
        return jobStatus(project, { jobRef: prior.runId });
      }
      if (input.expectedBindingRevision !== asset.bindingRevision)
        throw mediaError('BINDING_CHANGED', '规格绑定已经变化，请刷新素材。', 409);
      const skuId = isBind ? input.skuId : asset.boundSkuId;
      if (!skuId) throw mediaError('BINDING_REQUIRED', '请先绑定商品规格。');
      const { product, sku } = activeSku(skuId);
      if (input.retryOf) {
        const failed = get('SELECT * FROM ad_run WHERE runId=? AND assetId=?', input.retryOf, asset.assetId);
        if (isBind || failed?.status !== 'failed' || asset.latestRunId !== failed.runId ||
            failed.bindingRevision !== asset.bindingRevision || failed.skuId !== skuId)
          throw mediaError('RETRY_STALE', '失败任务或素材绑定已变化，请刷新后重试。', 409);
        const retryId = randomUUID();
        run(
          'INSERT INTO ad_run(runId,assetId,requestId,intent,skuId,bindingRevision,context,status,outputKind) VALUES(?,?,?,?,?,?,?,?,?)',
          retryId, asset.assetId, requestId, intent, skuId, asset.bindingRevision, failed.context, 'queued', failed.outputKind
        );
        run('UPDATE ad_asset SET latestRunId=? WHERE assetId=?', retryId, asset.assetId);
        return jobStatus(project, { jobRef: retryId });
      }
      const changed = asset.boundSkuId !== skuId;
      const revision = asset.bindingRevision + Number(changed);
      const runId = randomUUID();
      const savedProfile = { ...profile(project.id), ...aiProfile };
      const skill = batchSkill ?? loadPreprocessingSkill();
      const runOutput = asset.mediaKind === 'video' ? outputKind : 'legacy';
      const rule = frozenRule(
        ruleInput(project.id, product, sku, asset.uploadCategory, savedProfile, skill?.revision, runOutput),
        skill?.rules
      );
      const context = JSON.stringify({
        product, sku, profile: savedProfile, rule,
        source: { assetId: asset.assetId, mediaRef: asset.mediaRef, contentHash: asset.contentHash,
          uploadCategory: asset.uploadCategory, bindingRevision: revision },
      });
      run(
        'INSERT INTO ad_run(runId,assetId,requestId,intent,skuId,bindingRevision,context,status,outputKind) VALUES(?,?,?,?,?,?,?,?,?)',
        runId,
        asset.assetId,
        requestId,
        intent,
        skuId,
        revision,
        context,
        'queued',
        runOutput
      );
      if (asset.latestRunId)
        run(
          "UPDATE ad_run SET status='superseded' WHERE runId=? AND status IN ('running','queued')",
          asset.latestRunId
        );
      run(
        'UPDATE ad_asset SET boundSkuId=?,bindingRevision=?,latestRunId=?,publishedRunId=? WHERE assetId=?',
        skuId,
        revision,
        runId,
        changed ? null : asset.publishedRunId,
        asset.assetId
      );
      return jobStatus(project, { jobRef: runId });
    });
    recover(project);
    return result;
  }

  async function processRun(project, job, token) {
    const controller = new AbortController();
    jobControllers.set(job.runId, controller);
    const signal = AbortSignal.any([stopping.signal, controller.signal]);
    const asset = source(project.id, job.assetId);
    const indexed = job.outputKind === 'clip_index';
    const attemptDir = indexed
      ? generated + 'frames/' + asset.assetId + '/' + job.runId + '/' + token
      : generated + 'segments/' + job.runId + '/' + token;
    let frames = [];
    let published = false;
    const heartbeat = setInterval(
      () =>
        run(
          "UPDATE ad_run SET leaseUntil=? WHERE runId=? AND lease=? AND status='running'",
          Date.now() + leaseMs,
          job.runId,
          token
        ),
      leaseMs / 3
    );
    heartbeat.unref();
    try {
      const view = assetView(asset);
      const src = inside(project.path, asset.mediaRef);
      if (!(await intact(project, asset.mediaRef, view.size, null, asset.contentHash)))
        throw mediaError('MEDIA_UNREADABLE', '原片的内容已变化，请重新登记。');
      const context = JSON.parse(job.context);
      const profile = resolveRunProfile ? resolveRunProfile(context.profile) : context.profile;
      if (profile !== context.profile) {
        context.profile = profile;
        const input = { ...context.rule.input, profile: { ...profile, acceptedMediaTypes: [...profile.acceptedMediaTypes].sort() } };
        context.rule = { ...context.rule, input, ruleId: ruleKey(input) };
        transaction(db, () => {
          run('INSERT OR IGNORE INTO ad_rule VALUES(?,?)', context.rule.ruleId, JSON.stringify(context.rule));
          run('UPDATE ad_run SET context=? WHERE runId=? AND lease=?', JSON.stringify(context), job.runId, token);
        });
      }
      checkLunaProfile(context.profile, asset.mediaKind);
      const retainFrames = indexed ? async (samples) => {
        if (!samples.length || samples.some(({ atSec, bytes }, i) =>
          !Number.isFinite(atSec) || atSec < 0 || atSec >= view.durationSec ||
          (i > 0 && atSec <= samples[i - 1].atSec) || !Buffer.isBuffer(bytes) || !bytes.length
        )) throw mediaError('MEDIA_UNREADABLE', '无法保存具有有效原片时码的帧。');
        const staging = inside(project.path, attemptDir + '/staging');
        await mkdir(staging, { recursive: true });
        for (const [ordinal, { atSec, bytes }] of samples.entries()) {
          signal.throwIfAborted();
          const name = ordinal + '.jpg';
          await writeFile(inside(project.path, attemptDir + '/staging/' + name), bytes, { signal, flag: 'wx' });
          frames.push({ atSec, ref: attemptDir + '/published/' + name });
        }
        await rename(staging, inside(project.path, attemptDir + '/published'));
      } : undefined;
      const output = await analyze({
        file: src, asset: view, ...context, signal, outputKind: job.outputKind, retainFrames, resolveDeepSeekKey,
        onModelEvent: onModelEvent && ((event) => onModelEvent({ assetId: asset.assetId, runId: job.runId }, event)),
      });
      const result = validateAnalysis(output, view, job.outputKind, context.rule);
      const assetTags = indexed ? filterTagDimensions(result.tags.map(canonicalTag)) : null;
      if (indexed && !frames.length)
        throw mediaError('MEDIA_UNREADABLE', '本次索引未保存抽帧，无法发布。');
      if (context.rule?.indexInstructions && result.segments?.some((segment) =>
        segment.usability !== 'unusable' && !frames.some(({ atSec }) => atSec >= segment.fromSec && atSec < segment.toSec)
      )) throw mediaError('INVALID_ANALYSIS', '声称可辨画面的段必须包含本次原片的证据帧。');
      const segments = [];
      for (const [ordinal, range] of (result.usableRanges ?? []).entries()) {
        signal.throwIfAborted();
        if (get('SELECT latestRunId FROM ad_asset WHERE assetId=?', asset.assetId)?.latestRunId !== job.runId) return;
        const previewRef = attemptDir + '/' + ordinal + '.mp4';
        await cut(project.path, asset.mediaRef, previewRef, range, signal);
        const checked = await probe(project.path, previewRef);
        if (
          !checked?.width ||
          !checked.height ||
          !(checked.duration > 0) ||
          Math.abs(checked.duration - (range.toSec - range.fromSec)) > Math.max(0.12, 2 / (checked.fps || 25))
        )
          throw mediaError('CUT_FAILED', '生成的短片无法播放或时长与原片区间不符。');
        const info = await stat(inside(project.path, previewRef));
        segments.push({
          range,
          ordinal,
          previewRef,
          size: info.size,
          mtime: info.mtimeMs,
          hash: await digest(inside(project.path, previewRef)),
        });
      }
      signal.throwIfAborted();
      transaction(db, () => {
        const current = source(project.id, asset.assetId);
        const claim = get('SELECT lease,leaseUntil,status FROM ad_run WHERE runId=?', job.runId);
        if (
          current.latestRunId !== job.runId ||
          current.boundSkuId !== job.skuId ||
          current.bindingRevision !== job.bindingRevision ||
          claim.status !== 'running' ||
          claim.lease !== token ||
          claim.leaseUntil <= Date.now()
        )
          return;
        for (const [ordinal, item] of (result.segments ?? []).entries())
          run(
            'INSERT INTO ad_clip_index(assetId,runId,ordinal,fromSec,toSec,category,description,tags,usability,reason,displayCount) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            asset.assetId, job.runId, ordinal, item.fromSec, item.toSec, '',
            item.description, '[]', item.usability, item.reason, item.displayCount ?? null
          );
        if (assetTags) run(
          'INSERT INTO ad_asset_index(assetId,runId,summary,tags,contentType,durationSec,createdAt) VALUES(?,?,?,?,?,?,?)',
          asset.assetId, job.runId, result.description, JSON.stringify([...new Set(assetTags.kept)]),
          uploadedCategory(asset.uploadCategory) ?? '', view.durationSec, Date.now()
        );
        for (const frame of frames) run('INSERT INTO ad_frame VALUES(?,?,?)', job.runId, frame.atSec, frame.ref);
        for (const s of segments)
          run(
            `INSERT INTO ad_segment(segmentId,runId,ordinal,sourceInSec,sourceOutSec,previewRef,description,tags,size,mtime,contentHash,category)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
            randomUUID(),
            job.runId,
            s.ordinal,
            s.range.fromSec,
            s.range.toSec,
            s.previewRef,
            s.range.description,
            JSON.stringify(s.range.tags),
            s.size,
            s.mtime,
            s.hash,
            uploadedCategory(asset.uploadCategory)
          );
        run(
          "UPDATE ad_run SET status='completed',lease=NULL,leaseUntil=NULL,result=? WHERE runId=?",
          JSON.stringify(indexed ? {
            description: result.description, tags: result.tags,
          } : result),
          job.runId
        );
        run('UPDATE ad_asset SET publishedRunId=? WHERE assetId=?', job.runId, asset.assetId);
        published = true;
      });
      if (published && assetTags && assetTags.dropped.length > result.tags.length / 2) {
        const dimensions = [...new Set(assetTags.dropped.map((tag) =>
          tag.includes('/') ? tag.split('/')[0] : '无维度',
        ))];
        console.warn('[ad] TAG_DRIFT', { assetId: asset.assetId, runId: job.runId, droppedDimensions: dimensions });
      }
    } catch (error) {
      const code = error.extra?.code ?? 'MEDIA_PROCESS_FAILED';
      if (stopping.signal.aborted) {
        run(
          "UPDATE ad_run SET status='queued',lease=NULL,leaseUntil=NULL WHERE runId=? AND lease=? AND status='running'",
          job.runId,
          token
        );
      } else {
        const retry = code === 'PROVIDER_FAILED' && job.attempts < 6;
        const status = controller.signal.aborted ? 'cancelled' : retry ? 'queued' : 'failed';
        run(
          "UPDATE ad_run SET status=?,errorCode=?,error=?,nextTryAt=?,lease=NULL,leaseUntil=NULL WHERE runId=? AND lease=? AND status IN ('running','cancel_requested')",
          status,
          code,
          error.message ?? '处理失败',
          retry ? Date.now() + retryDelayMs * job.attempts : null,
          job.runId,
          token
        );
      }
      run('UPDATE ad_attempt SET reason=? WHERE runId=? AND attempt=?', code, job.runId, job.attempts);
    } finally {
      run('UPDATE ad_attempt SET endedAt=? WHERE runId=? AND attempt=?', Date.now(), job.runId, job.attempts);
      run(
        "UPDATE ad_run SET status='cancelled',lease=NULL,leaseUntil=NULL WHERE runId=? AND status='cancel_requested' AND lease=?",
        job.runId,
        token
      );
      jobControllers.delete(job.runId);
      clearInterval(heartbeat);
      if (!published) await rm(inside(project.path, attemptDir), { force: true, recursive: true }).catch(() => {});
    }
  }

  // Only opened projects are scheduled. Expired claims can be recovered by another Studio process.
  function pump() {
    pending = null;
    if (stopping.signal.aborted || active.size >= maxActiveRuns) return;
    clearTimeout(wakeTimer);
    let earliest = Infinity;
    for (const [projectId, path] of projectPaths) {
      const jobs = all(
        `SELECT r.* FROM ad_run r JOIN ad_asset a ON a.latestRunId=r.runId
        WHERE a.projectId=? AND r.status IN ('queued','running','cancel_requested') ORDER BY r.rowid`,
        projectId
      );
      for (const job of jobs) {
        if (job.status === 'cancel_requested' && job.leaseUntil <= Date.now()) {
          run(
            "UPDATE ad_run SET status='cancelled',lease=NULL,leaseUntil=NULL WHERE runId=? AND status='cancel_requested' AND leaseUntil<=?",
            job.runId,
            Date.now()
          );
          continue;
        }
        if (job.nextTryAt > Date.now()) {
          earliest = Math.min(earliest, job.nextTryAt);
          continue;
        }
        if (job.status !== 'queued' && job.leaseUntil > Date.now()) {
          earliest = Math.min(earliest, job.leaseUntil);
          continue;
        }
        if (job.attempts >= 6) {
          run(
            "UPDATE ad_run SET status='failed',errorCode='ATTEMPTS_EXHAUSTED',error='自动重试次数已用完' WHERE runId=? AND attempts>=6 AND (status='queued' OR leaseUntil<=?)",
            job.runId,
            Date.now()
          );
          continue;
        }
        const token = randomUUID();
        const claimed = transaction(db, () => {
          const changed = run(
            `UPDATE ad_run SET status='running',attempts=attempts+1,nextTryAt=NULL,error=NULL,errorCode=NULL,lease=?,leaseUntil=? WHERE runId=?
          AND (status='queued' OR (status='running' AND leaseUntil<=?))`,
            token,
            Date.now() + leaseMs,
            job.runId,
            Date.now()
          );
          if (!changed.changes) return false;
          job.attempts++;
          run('INSERT INTO ad_attempt(runId,attempt,startedAt) VALUES(?,?,?)', job.runId, job.attempts, Date.now());
          return true;
        });
        if (!claimed) continue;
        const promise = processRun({ id: projectId, path }, job, token);
        active.add(promise);
        promise
          .finally(() => {
            active.delete(promise);
            schedule();
          })
          .catch(() => {});
        if (active.size >= maxActiveRuns) return;
      }
    }
    if (Number.isFinite(earliest)) {
      wakeTimer = setTimeout(schedule, Math.max(1, earliest - Date.now()));
      wakeTimer.unref();
    }
  }
  function schedule() {
    if (!pending && !stopping.signal.aborted) pending = setImmediate(pump);
  }
  function recover(project) {
    if (!projectPaths.has(project.id)) cleanupUnpublishedFrames(project).catch(() => {});
    projectPaths.set(project.id, project.path);
    schedule();
  }

  async function cleanupUnpublishedFrames(project) {
    const root = generated + 'frames';
    const directories = async (relative) =>
      (await readdir(inside(project.path, relative), { withFileTypes: true }).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    for (const assetId of await directories(root)) {
      const assetDir = root + '/' + assetId;
      for (const runId of await directories(assetDir)) {
        const runDir = assetDir + '/' + runId;
        for (const token of await directories(runDir)) {
          const attempt = runDir + '/' + token;
          const owner = get(
            'SELECT r.status,r.lease,r.leaseUntil FROM ad_run r JOIN ad_asset a ON r.assetId=a.assetId WHERE r.runId=? AND a.assetId=? AND a.projectId=?',
            runId, assetId, project.id
          );
          if (owner?.lease === token && owner.leaseUntil > Date.now()) continue;
          if (owner?.status === 'completed' &&
              get("SELECT 1 FROM ad_frame WHERE runId=? AND instr(ref, ?)=1 LIMIT 1", runId, attempt + '/')) continue;
          await rm(inside(project.path, attempt), { recursive: true, force: true });
        }
      }
    }
  }

  async function intact(project, ref, size, mtime, hash) {
    try {
      const abs = inside(project.path, ref),
        info = await stat(abs);
      return info.isFile() && info.size === size && (info.mtimeMs === mtime || (await digest(abs)) === hash);
    } catch {
      return false;
    }
  }
  function openingVersion(projectId) {
    return get(
      `SELECT (
        SELECT COALESCE(SUM(o.revision),0)
        FROM ad_asset_opening_override o JOIN ad_asset a ON a.assetId=o.assetId WHERE a.projectId=?
      ) + (
        SELECT COALESCE(SUM(o.revision),0) FROM ad_opening_override o JOIN ad_segment s USING(segmentId)
        JOIN ad_run r ON r.runId=s.runId JOIN ad_asset a ON a.assetId=r.assetId WHERE a.projectId=?
      ) AS rev`,
      projectId, projectId
    ).rev;
  }
  async function search(project, input, { inventory = false, excludedAssetIds = [], signal, aiProfile } = {}) {
    const skuId = required(input.targetSkuId, 'targetSkuId');
    function verifyScope() {
      activeSku(skuId);
      if (!input.taskId) return;
      const task = get('SELECT * FROM task WHERE taskId=? AND projectId=?', input.taskId, project.id);
      if (task?.status !== 'resolved' || task.targetSkuId !== skuId)
        throw mediaError('SCOPE_MISMATCH', '任务与查询的商品规格不一致。', 409);
    }
    verifyScope();
    const terms = queryTerms(input.criteria);
    const wantedOpenings = terms.map(openingLabel).filter(Boolean);
    const semantic = outputKind === 'clip_index' && !inventory &&
      (input.selection !== undefined || terms.length > 0);
    const excluded = new Set(excludedAssetIds);
    const activeSignal = signal ? AbortSignal.any([signal, stopping.signal]) : stopping.signal;
    const baseOpenings = openingVersion(project.id);
    const matches = [],
      unprocessedDetails = [],
      searchedAssetIds = [],
      refreshDetails = [];
    const queryAssets = () => all(
      'SELECT * FROM ad_asset WHERE projectId=? AND boundSkuId=? AND mediaKind=? ORDER BY assetId',
      project.id,
      skuId,
      'video'
    ).filter(({ assetId }) => !excluded.has(assetId));
    const assets = queryAssets().map((a) => ({
      a,
      view: assetView(a),
      segments: a.publishedRunId
        ? all('SELECT * FROM ad_segment WHERE runId=? ORDER BY sourceInSec,ordinal', a.publishedRunId)
        : [],
    }));
    const frozenContexts = new Map(
      assets
        .filter(({ a }) => a.publishedRunId)
        .map(({ a }) => [
          a.publishedRunId,
          JSON.parse(get('SELECT context FROM ad_run WHERE runId=?', a.publishedRunId).context).rule,
        ])
    );
    const assetCards = [];
    for (const { a, view, segments } of assets) {
      const missing = { assetId: a.assetId, status: view.status, reason: view.error };
      if (!a.publishedRunId) {
        unprocessedDetails.push(missing);
        continue;
      }
      if (!(await intact(project, a.mediaRef, view.size, view.mtime, a.contentHash))) {
        unprocessedDetails.push({ ...missing, status: 'failed', reason: '原片已丢失或损坏' });
        continue;
      }
      let damaged = false;
      if (view.outputKind === 'clip_index') {
        if (!view.assetIndex && !inventory) {
          unprocessedDetails.push({ ...missing, status: 'legacy', reason: '此原片尚未发布资产级描述索引' });
          refreshDetails.push({ ...missing, publishedRunId: a.publishedRunId, latestRunId: a.latestRunId });
          continue;
        }
        if (input.criteria?.category && input.criteria.category !== view.contentType) continue;
        if (view.assetIndex) assetCards.push(view.assetIndex);
        const frames = all('SELECT atSec FROM ad_frame WHERE runId=? ORDER BY atSec', a.publishedRunId);
        for (const item of view.indexSegments) {
          if (item.usability !== 'usable') continue;
          const assetTags = view.tags.filter((tag) => !openingLabel(tag))
            .concat(item.openingTags.map((tag) => '开场用途/' + tag));
          const representativeAtSec = frames.find(({ atSec }) => atSec >= item.fromSec && atSec < item.toSec)?.atSec;
          matches.push({
            ...item, score: 0, outputKind: 'clip_index', clipId: item.segmentId, category: view.contentType,
            tags: assetTags, assetTags: view.tags,
            sourceAssetId: a.assetId, sourceRef: a.mediaRef, sourceName: a.filename,
            sourceDuration: view.durationSec, sourceFingerprint: a.contentHash, skuId,
            publishRevision: a.publishedRunId, ruleId: frozenContexts.get(a.publishedRunId)?.ruleId ?? null,
            sourceIn: item.fromSec, sourceOut: item.toSec, sourceInSec: item.fromSec, sourceOutSec: item.toSec,
            representativeAtSec,
          });
        }
      } else if (outputKind === 'clip_index') {
        unprocessedDetails.push({ ...missing, status: 'legacy', reason: '此原片尚未构建描述索引' });
        refreshDetails.push({ ...missing, publishedRunId: a.publishedRunId, latestRunId: a.latestRunId });
        continue;
      }
      for (const [index, s] of segments.entries()) {
        if (!(await intact(project, s.previewRef, s.size, s.mtime, s.contentHash))) {
          damaged = true;
          continue;
        }
        const item = view.segments[index];
        if (wantedOpenings.length && !wantedOpenings.some((label) => item.openingTags.includes(label))) continue;
        const selection = frozenContexts.get(a.publishedRunId)?.selection;
        if (selection?.requireVisibleEvidence && (!item.description || !item.tags.length)) continue;
        if (input.criteria?.category && input.criteria.category !== item.category) continue;
        const tags = item.tags.map(tagKey),
          desc = normalize(item.description);
        let score = 0;
        for (const term of terms) {
          const key = tagKey(term);
          const scoped = key.includes('/');
          if (tags.some((tag) => tag === key || tag.startsWith(key + '/') || (!scoped && tag.split('/').includes(key))))
            score += 2;
          else if (!scoped && (tags.some((tag) => tag.includes(term)) || desc.includes(term))) score += 1;
        }
        if (!terms.length || score > 0) {
          const rule = frozenContexts.get(a.publishedRunId);
          matches.push({ ...item, score, ruleId: rule?.ruleId ?? null, selection: rule?.selection ?? null });
        }
      }
      if (damaged) unprocessedDetails.push({ ...missing, status: 'failed', reason: '部分短片丢失或损坏' });
      else searchedAssetIds.push(a.assetId);
      if (a.publishedRunId !== a.latestRunId)
        refreshDetails.push({
          assetId: a.assetId,
          status: view.status,
          publishedRunId: a.publishedRunId,
          latestRunId: a.latestRunId,
          reason: view.error,
        });
    }
    // Filesystem checks and model calls both yield to rebinds or new publications.
    function verifySnapshot() {
      activeSignal.throwIfAborted();
      verifyScope();
      const now = queryAssets();
      if (baseOpenings !== openingVersion(project.id) || now.length !== assets.length ||
          now.some((a, i) => a.assetId !== assets[i].a.assetId ||
            a.latestRunId !== assets[i].a.latestRunId || a.publishedRunId !== assets[i].a.publishedRunId ||
            a.bindingRevision !== assets[i].a.bindingRevision))
        throw mediaError('QUERY_CHANGED', '查找期间素材库已更新，请重查该规格。', 409);
    }
    verifySnapshot();
    matches.sort((a, b) => b.score - a.score || a.segmentId.localeCompare(b.segmentId));
    const publishRevision = createHash('sha256').update(JSON.stringify([
      project.id, skuId, baseOpenings, assets.map(({ a }) => [a.assetId, a.bindingRevision, a.publishedRunId]),
    ])).digest('hex');
    const selectionProfile = { ...profile(project.id), ...aiProfile };
    const selection = semantic
      ? await semanticSelection({
          input, assetCards, ranges: matches, profile: selectionProfile,
          signal: activeSignal, verifySnapshot,
        })
      : { matches };
    verifySnapshot();
    const candidates = new Map();
    for (const match of selection.matches) {
      if (match.outputKind !== 'clip_index') continue;
      const { assetId, sourceRef, sourceName, sourceDuration, publishRevision } = match;
      if (!candidates.has(assetId)) candidates.set(assetId, {
        assetId, sourceRef, sourceName, durationSec: sourceDuration, publishedRunId: publishRevision,
        summary: assetCards.find((card) => card.assetId === assetId)?.summary ?? "", ranges: [],
      });
      candidates.get(assetId).ranges.push({
        rangeId: match.segmentId, segmentIds: [match.segmentId], sourceIn: match.sourceIn,
        sourceOut: match.sourceOut, representativeAtSec: match.representativeAtSec,
        description: match.description, displayCount: match.displayCount ?? null, tags: match.tags, reason: match.reason,
      });
    }
    return {
      projectId: project.id,
      taskId: input.taskId,
      targetSkuId: skuId,
      queryId: input.queryId ?? randomUUID(),
      shotId: input.shotId,
      criteriaRevision: input.criteriaRevision,
      sellingPointId: input.sellingPointId,
      publishRevision,
      queryStatus: 'succeeded',
      outcome: selection.outcome ?? (selection.matches.length ? 'matched' : unprocessedDetails.length ? 'incomplete' : 'empty'),
      assetMatches: selection.assetMatches,
      decision: selection.decision,
      rejection: selection.rejection,
      ...(semantic ? { aiProvider: selectionProfile.providerRef === 'deepseek' ? 'deepseek' : selectionProfile.transport === 'codex' ? 'codex' : 'openai', modelId: selectionProfile.modelId, aiRevision: selectionProfile.aiRevision } : {}),
      selected: selection.selected,
      fallback: selection.fallback,
      matches: selection.matches.map(({ score, ...s }) => s),
      candidates: [...candidates.values()],
      coverage: { searchedAssetIds, unprocessedDetails, refreshDetails },
      unprocessedAssetIds: unprocessedDetails.map((a) => a.assetId),
    };
  }

  async function semanticSelection({ input, assetCards, ranges, profile, signal, verifySnapshot }) {
    const shot = input.selection ?? {};
    const visual = shot.visual ?? (typeof input.criteria === 'string' ? input.criteria : input.criteria?.description) ?? '';
    const requirements = shot.tagRequirements ?? input.criteria?.tags ?? [];
    const duration = shot.durationSec ?? input.criteria?.plannedDuration ??
      Math.max(1, ...assetCards.map(({ durationSec }) => durationSec));
    if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(requirements) ||
        requirements.some((term) => typeof term !== 'string'))
      throw mediaError('INVALID_CRITERIA', '选段需要有效的镜头时长和标签需求。');
    if (!assetCards.length) return { matches: [], assetMatches: [] };
    if (!ranges.length) return {
      matches: [], assetMatches: [], outcome: 'empty',
      decision: { selected: [], missing: '该规格已解析的素材缺少清晰可用的画面。' },
    };
    const copy = shot.copy ?? visual;
    const context = {
      shot: shot.shot ?? 1, total: shot.total ?? 1, visual,
      voiceover: shot.voiceover ?? '', subtitle: shot.subtitle ?? '',
      durationSec: duration, tagRequirements: requirements,
    };
    const { cards, fallbackMatches } = shortlistAssetCards(assetCards, requirements, input.criteria?.terms);
    const skill = legacySelectionSkill?.();
    let assetMatches = fallbackMatches;
    let fallback = true;
    let decision;
    let rejection;
    let available = true;
    try {
      const raw = await selectByModel({ stage: 'assets', payload: { ...context, copy, assets: cards }, profile, signal, skill, resolveDeepSeekKey });
      const picked = validateAssetMatches({ decision: raw, cards });
      if (picked.length) {
        assetMatches = picked;
        fallback = false;
      }
    } catch (cause) {
      signal.throwIfAborted();
      rejection = { reason: cause.status ? cause.message : '原片匹配请求失败，请重试。' };
      available = false;
    }
    verifySnapshot();
    const byAsset = new Map(cards.map((card) => [card.assetId, card]));
    const shortlisted = assetMatches.map(({ assetId }) => ({
      ...byAsset.get(assetId),
      segments: ranges.filter((range) => range.assetId === assetId).map((item) => ({
        rangeId: item.segmentId, fromSec: item.fromSec, toSec: item.toSec, description: item.description,
        usability: item.usability, publishRevision: item.publishRevision,
      })),
    }));
    const fallbackRanges = assetMatches.flatMap(({ assetId }) => ranges.filter((range) => range.assetId === assetId));
    if (available) {
      const asked = prepareSegmentSelection({ shot: context, copy, assets: shortlisted });
      const allRanges = shortlisted.flatMap((asset) => asset.segments);
      let correction;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          decision = await selectByModel({
            stage: 'segments', payload: correction ? { ...asked, correction } : asked, profile, signal, skill, resolveDeepSeekKey,
          });
        } catch (cause) {
          signal.throwIfAborted();
          rejection = { reason: cause.status ? cause.message : '区间选择请求失败，请重试。' };
          decision = undefined;
          break;
        }
        verifySnapshot();
        try {
          const checked = validateSelection({
            decision, durationSec: duration, ranges: allRanges,
            isCurrent: (range) => get('SELECT 1 FROM ad_asset WHERE publishedRunId=?', range.publishRevision) !== undefined,
          });
          const byRange = new Map(fallbackRanges.map((item) => [item.segmentId, item]));
          const matches = checked.selected.map(({ rangeId, fromSec, toSec, reason }) => {
            const item = byRange.get(rangeId);
            return {
              ...item, sourceIn: fromSec, sourceOut: toSec, sourceInSec: fromSec, sourceOutSec: toSec, reason,
              representativeAtSec: get('SELECT atSec FROM ad_frame WHERE runId=? AND atSec>=? AND atSec<? ORDER BY atSec LIMIT 1',
                item.publishRevision, fromSec, toSec)?.atSec,
            };
          });
          return { matches, assetMatches, decision, selected: checked.selected, fallback, outcome: matches.length ? 'matched' : 'empty' };
        } catch (error) {
          if (error.code === 'STALE_SELECTION')
            throw mediaError('QUERY_CHANGED', '查找期间素材库已更新，请重查该规格。', 409);
          /* The decision stands or falls whole (TB-09); why it fell is kept so a fallback can be explained. */
          rejection = {
            code: error.code ?? 'INVALID_SELECTION',
            reason: error.message,
            rejectedReasons: error.rejectedReasons ?? [],
          };
          /* One corrected ask, the way footage analysis retries: the refusal names what to fix. */
          correction = '上一版选择被拒：' +
            (rejection.rejectedReasons.length ? rejection.rejectedReasons.map((r) => r.rangeId + ' ' + r.reason).join('；') : rejection.reason) +
            '。请只返回确实看得懂的 rangeId，并把每条的 fromSec 与 toSec 同时设为 null（选整段），不要自己填时间。';
        }
      }
    }
    return { matches: fallbackRanges, assetMatches, decision, rejection, fallback, outcome: 'unavailable' };
  }

  async function getFrames(project, input, signal = stopping.signal) {
    signal.throwIfAborted();
    const asset = source(project.id, input.assetId);
    const { durationSec, size, mtime } = JSON.parse(asset.metadata);
    const times = input.times;
    if (!Array.isArray(times) || !times.length || times.length > 120 ||
      times.some((time) => !Number.isFinite(time) || time < 0 || time >= durationSec))
      throw mediaError('INVALID_TIMES', '请提供 1–120 个原片范围内的时码。');
    const runId = asset.publishedRunId;
    if (input.publishedRunId && input.publishedRunId !== runId)
      throw mediaError('QUERY_CHANGED', '素材索引已更新，请重新查片。', 409);
    if (!runId || !(await intact(project, asset.mediaRef, size, mtime, asset.contentHash)))
      throw mediaError('FRAMES_NOT_FOUND', '原片或已发布的帧序列不可用。', 404);
    activeSku(asset.boundSkuId);
    const next = db.prepare('SELECT atSec,ref FROM ad_frame WHERE runId=? AND atSec>=? ORDER BY atSec LIMIT 1');
    const tail = get('SELECT atSec,ref FROM ad_frame WHERE runId=? ORDER BY atSec DESC LIMIT 1', runId);
    if (!tail) throw mediaError('FRAMES_NOT_FOUND', '此原片还没有已发布的帧。', 404);
    if (input.skuId && asset.boundSkuId !== input.skuId)
      throw mediaError('QUERY_CHANGED', '取帧时原片绑定规格已改变。', 409);
    const frames = [];
    if (input.supplement && (!input.publishedRunId || times.length > 8 || !Number.isFinite(input.window?.fromSec) ||
      !Number.isFinite(input.window?.toSec) || input.window.toSec > durationSec || input.window.fromSec < 0 ||
      times.some((time) => time < input.window.fromSec || time >= input.window.toSec)))
      throw mediaError('INVALID_TIMES', '补抽需要已核对原片的有限时码窗口。');
    // A missing decoder affects this batch, not frames already published for
    // the same run. Recheck availability on the next explicit tool call.
    let decoderUnavailable;
    for (const requestedAtSec of times) {
      signal.throwIfAborted();
      let frame = next.get(runId, requestedAtSec) ?? tail;
      const exists = await stat(inside(project.path, frame.ref)).then((file) => file.isFile(), () => false);
      if (input.supplement && (!exists || Math.abs(frame.atSec - requestedAtSec) > 1e-6)) {
        const until = Math.min(requestedAtSec + 0.5, input.window.toSec);
        let decoded;
        let issue = decoderUnavailable;
        if (!issue) {
          try {
            [decoded] = await videoFrames(inside(project.path, asset.mediaRef), requestedAtSec, until, signal,
              { allowEmpty: true, includeTail: false });
          } catch (error) {
            signal.throwIfAborted();
            const code = error.extra?.code;
            if (!input.recoverFrames || !['FFMPEG_UNAVAILABLE', 'MEDIA_UNREADABLE', 'MEDIA_DECODE_TIMEOUT'].includes(code))
              throw error;
            issue = { code, detail: error.message };
            if (code === 'FFMPEG_UNAVAILABLE') decoderUnavailable = issue;
          }
        }
        signal.throwIfAborted();
        const current = source(project.id, asset.assetId);
        if (current.publishedRunId !== runId || current.bindingRevision !== asset.bindingRevision)
          throw mediaError('QUERY_CHANGED', '补抽期间原片索引或绑定已更新。', 409);
        if (issue) {
          // Never substitute a thumbnail, an earlier tail or a frame from a
          // different window. Preserve its actual PTS for evidence checks.
          const cached = exists && frame.atSec >= requestedAtSec && frame.atSec < until;
          frames.push({ requestedAtSec, frameAtSec: cached ? frame.atSec : null,
            frameRef: cached ? frame.ref : null, decodeIssue: issue });
          continue;
        }
        if (!decoded) {
          frames.push({ requestedAtSec, frameAtSec: null, frameRef: null });
          continue;
        }
        const existing = get('SELECT ref FROM ad_frame WHERE runId=? AND atSec=?', runId, decoded.atSec);
        const ref = existing?.ref ?? posix.join(posix.dirname(tail.ref), 'detail-' + Math.round(decoded.atSec * 1e6) + '.jpg');
        const dest = inside(project.path, ref);
        const temp = dest + '.' + randomUUID();
        await writeFile(temp, decoded.bytes);
        try {
          await rename(temp, dest);
          run('INSERT OR IGNORE INTO ad_frame(runId,atSec,ref) VALUES(?,?,?)', runId, decoded.atSec, ref);
          frame = get('SELECT atSec,ref FROM ad_frame WHERE runId=? AND atSec=?', runId, decoded.atSec);
          if (frame.ref !== ref) await rm(dest, { force: true });
        } finally { await rm(temp, { force: true }); }
      }
      const canRead = await stat(inside(project.path, frame.ref)).then((file) => file.isFile(), () => false);
      frames.push({ requestedAtSec, frameAtSec: frame.atSec, frameRef: canRead ? frame.ref : null });
    }
    const current = source(project.id, input.assetId);
    if (current.publishedRunId !== runId || current.bindingRevision !== asset.bindingRevision)
      throw mediaError('QUERY_CHANGED', '素材索引已更新，请重新查片。', 409);
    return { assetId: asset.assetId, publishedRunId: runId, frames };
  }

  function jobStatus(project, input) {
    const id = required(input.jobRef || input.runId, 'jobRef');
    const row = get(
      'SELECT r.*,a.publishedRunId FROM ad_run r JOIN ad_asset a ON a.assetId=r.assetId WHERE r.runId=? AND a.projectId=?',
      id,
      project.id
    );
    if (!row) throw mediaError('JOB_NOT_FOUND', '找不到此项目的作业。', 404);
    const context = JSON.parse(row.context);
    return {
      jobRef: id,
      runId: id,
      assetId: row.assetId,
      skuId: row.skuId,
      bindingRevision: row.bindingRevision,
      ruleId: context.rule?.ruleId,
      ...(context.profile?.aiRevision ? {
        aiProvider: context.profile.providerRef === 'deepseek' ? 'deepseek' : 'codex',
        modelId: context.profile.modelId,
        aiRevision: context.profile.aiRevision,
      } : {}),
      status: row.status,
      attempts: row.attempts,
      error: row.error,
      published: row.publishedRunId === id,
      history: all('SELECT attempt,startedAt,endedAt,reason FROM ad_attempt WHERE runId=? ORDER BY attempt', id),
    };
  }
  function cancel(project, input) {
    const job = jobStatus(project, input);
    if (job.status === 'running') {
      run("UPDATE ad_run SET status='cancel_requested' WHERE runId=? AND status='running'", job.runId);
      jobControllers.get(job.runId)?.abort();
    } else if (job.status === 'queued') {
      run("UPDATE ad_run SET status='cancelled' WHERE runId=? AND status='queued'", job.runId);
    }
    return jobStatus(project, input);
  }
  function affected(project, input, aiProfile) {
    const { product, sku } = activeSku(input.skuId);
    const savedProfile = { ...profile(project.id), ...aiProfile };
    const assets = all(
      "SELECT a.*,r.context FROM ad_asset a JOIN ad_run r ON a.latestRunId=r.runId WHERE a.projectId=? AND a.boundSkuId=? AND a.mediaKind='video' ORDER BY a.assetId",
      project.id,
      sku.skuId
    );
    const skill = assets.length ? loadPreprocessingSkill() : undefined;
    const changes = assets.flatMap((a) => {
      const expected = ruleKey(ruleInput(project.id, product, sku, a.uploadCategory, savedProfile, skill?.revision, outputKind));
      return JSON.parse(a.context).rule?.ruleId === expected
        ? []
        : [{ assetId: a.assetId, revision: a.bindingRevision, ruleId: expected }];
    });
    return { assets: changes, skill };
  }
  async function inspect(project, input) {
    const clipId = required(input.clipId, 'clipId');
    const indexRun = /^([\da-f-]+):\d+$/.exec(clipId)?.[1];
    let clip;
    if (indexRun) {
      const row = get(
        'SELECT boundSkuId FROM ad_asset WHERE projectId=? AND publishedRunId=?', project.id, indexRun
      );
      if (row && (!input.skuId || row.boundSkuId === input.skuId) &&
          (!input.targetSkuId || row.boundSkuId === input.targetSkuId)) {
        const result = await search(project, { targetSkuId: row.boundSkuId }, { inventory: true });
        clip = result.matches.find((item) => item.clipId === clipId && item.outputKind === 'clip_index');
      }
    } else {
      const actual = get(
        `SELECT a.assetId,r.runId,a.boundSkuId,s.previewRef,s.size,s.mtime,s.contentHash
         FROM ad_asset a JOIN ad_run r ON r.assetId=a.assetId JOIN ad_segment s ON s.runId=r.runId
         WHERE a.projectId=? AND r.status='completed' AND r.skuId=a.boundSkuId AND r.bindingRevision=a.bindingRevision
          AND s.segmentId=?`,
        project.id, clipId
      );
      if (actual && !(input.targetSkuId && input.targetSkuId !== actual.boundSkuId) &&
          !(input.skuId && input.skuId !== actual.boundSkuId)) {
        activeSku(actual.boundSkuId);
        const asset = source(project.id, actual.assetId);
        const meta = JSON.parse(asset.metadata);
        if (await intact(project, asset.mediaRef, meta.size, meta.mtime, asset.contentHash) &&
            await intact(project, actual.previewRef, actual.size, actual.mtime, actual.contentHash)) {
          const current = source(project.id, actual.assetId);
          if (asset.bindingRevision !== current.bindingRevision)
            throw mediaError('QUERY_CHANGED', '素材绑定已更新，请重新查片。', 409);
          clip = rowsFor({ ...current, publishedRunId: actual.runId }).find((item) => item.clipId === clipId);
        }
      }
    }
    if (!clip) throw mediaError('CLIP_NOT_FOUND', '该片段未发布或不在当前规格范围内。', 404);
    const from = input.sourceIn ?? input.start ?? clip.sourceIn,
      to = input.sourceOut ?? input.end ?? clip.sourceOut;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < clip.sourceIn || to > clip.sourceOut || from >= to)
      throw mediaError('INVALID_INTERVAL', '指定区间超出可用片段。', 422);
    return { ...clip, inspectedIn: from, inspectedOut: to };
  }
  return {
    assetIndexFor,
    openingVersion,
    recover,
    async execute(project, name, input = {}, options) {
      if (stopping.signal.aborted) throw mediaError('SERVICE_CLOSED', '服务正在关闭。', 503);
      recover(project);
      switch (name) {
        case 'getMediaProfile':
          return shownProfile({ ...profile(project.id), ...options?.aiProfile });
        case 'saveMediaProfile': {
          const saved = validProfile(input);
          const { revision = 0, ...previous } = profile(project.id);
          saved.revision = JSON.stringify(saved) === JSON.stringify(previous) ? revision : revision + 1;
          run(
            'INSERT INTO ad_profile VALUES(?,?) ON CONFLICT(projectId) DO UPDATE SET profile=excluded.profile',
            project.id,
            JSON.stringify(saved)
          );
          return shownProfile({ ...saved, ...options?.aiProfile });
        }
        case 'listAssets':
          return {
            assets: all('SELECT * FROM ad_asset WHERE projectId=? ORDER BY rowid DESC', project.id).map(assetView),
          };
        case 'registerAsset':
          return register(project, input);
        case 'getAsset':
          return assetView(source(project.id, input.assetId));
        case 'bindAsset':
        case 'process_footage':
          return enqueue(project, name, input, undefined, options?.aiProfile);
        case 'setOpeningTags':
          return setOpeningTags(project, input);
        case 'job_status':
          return jobStatus(project, input);
        case 'job_cancel':
          return cancel(project, input);
        case 'clip_inspect':
          return inspect(project, input);
        case 'listAffectedAssets':
          return { assets: affected(project, input, options?.aiProfile).assets };
        case 'refreshAffectedAssets': {
          if (!Array.isArray(input.assets) || !input.confirmed)
            throw mediaError('CONFIRM_REQUIRED', '请确认待重解析的原片。', 409);
          const { assets: current, skill } = affected(project, input, options?.aiProfile);
          const requested = new Map(input.assets.map((a) => [a.assetId, a]));
          const selected = current.filter(
            (a) => requested.get(a.assetId)?.ruleId === a.ruleId && requested.get(a.assetId)?.revision === a.revision
          );
          if (selected.length !== requested.size)
            throw mediaError('REVISION_CONFLICT', '待处理原片或规则已经改变，请刷新。', 409);
          return {
            jobs: selected.map((a) =>
              enqueue(
                project,
                'process_footage',
                {
                  assetId: a.assetId,
                  expectedBindingRevision: a.revision,
                  requestId: randomUUID(),
                },
                skill,
                options?.aiProfile
              )
            ),
          };
        }
        case 'find_clips':
          return search(project, input, options);
        case 'browseClips':
          return search(project, input, { ...options, inventory: true });
        case 'get_frames':
          return getFrames(project, input, options?.signal);
        default:
          throw mediaError('UNKNOWN_COMMAND', '未知素材操作。', 404);
      }
    },
    async close() {
      stopping.abort();
      if (pending) clearImmediate(pending);
      clearTimeout(wakeTimer);
      await Promise.allSettled([...active]);
    },
  };
}
