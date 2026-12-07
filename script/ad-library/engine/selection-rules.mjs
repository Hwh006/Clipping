import { ALLOWED_TAG_DIMENSIONS, canonicalTag } from './media-rules.mjs';

/** The most asset cards one model call is given. Assets are ranked first, so the cap keeps the likeliest. */
const modelAssetLimit = 12;
const shortlistedAssetLimit = 5;
/**
 * What a full tag hit, a same-dimension hit and a description hit weigh in the ranking. A description that names
 * the thing is better evidence than sharing only its dimension (`操作阶段/剪断` shares one with `操作阶段/收纳归位`
 * while picturing a different action), so a description hit outranks a bare dimension match.
 */
const HIT = { tag: 3, dimension: 1, term: 2, termCap: 3 };

function assetCard({ assetId, summary, tags, contentType, durationSec }) {
  return { assetId, summary, tags, contentType, durationSec };
}

const leaf = (tag) => canonicalTag(tag).split('/')[0];
const known = (tag) => ALLOWED_TAG_DIMENSIONS.has(leaf(tag));
const words = (value) => (Array.isArray(value) ? value : []).map((t) => String(t ?? '').trim().toLowerCase()).filter((t) => t.length > 1);

/**
 * Ranks assets for the first stage: a full tag (`操作阶段/收纳归位`) counts, not just its dimension, and the
 * asset's own description counts too. The order decides which cards fit under the cap and which five stand in
 * when the model is unavailable; no asset is dropped for scoring zero (TB-07).
 */
export function shortlistAssetCards(assets, tagRequirements = [], terms = []) {
  const cards = assets.map(assetCard);
  const wanted = [...new Set(words(tagRequirements).map(canonicalTag))].filter(known);
  const wantedDimensions = new Set(wanted.map(leaf));
  const wantedTerms = [...new Set(words(terms))];
  const ranked = cards.map((card) => {
    const present = [...new Set((card.tags ?? []).map(canonicalTag))].filter(known);
    const held = new Set(present);
    const dimensions = new Set(present.map(leaf));
    const matchedTags = wanted.filter((tag) => held.has(tag));
    const exactDimensions = new Set(matchedTags.map(leaf));
    const matchedDimensions = [...wantedDimensions].filter((name) => dimensions.has(name) && !exactDimensions.has(name));
    const summary = String(card.summary ?? '').toLowerCase();
    const matchedTerms = wantedTerms.filter((term) => summary.includes(term)).slice(0, HIT.termCap);
    const score = matchedTags.length * HIT.tag + matchedDimensions.length * HIT.dimension + matchedTerms.length * HIT.term;
    const reason = [
      matchedTags.length ? '命中标签：' + matchedTags.join('、') : '',
      matchedDimensions.length ? '同维度：' + matchedDimensions.join('、') : '',
      matchedTerms.length ? '描述命中：' + matchedTerms.join('、') : '',
    ].filter(Boolean).join('；') || '没有命中标签或描述，保留供判断';
    return { card, assetId: card.assetId, matchedTags, matchedDimensions, matchedTerms, score, reason, fallback: true };
  }).sort((a, b) => b.score - a.score);
  return {
    cards: cards.length > modelAssetLimit ? ranked.slice(0, modelAssetLimit).map(({ card }) => card) : cards,
    fallbackMatches: ranked.slice(0, shortlistedAssetLimit).map(({ card: _card, ...match }) => match),
  };
}

function selectionError(code, rejectedReasons) {
  return Object.assign(new Error(rejectedReasons[0].reason), { code, rejectedReasons });
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateAssetMatches({ decision, cards }) {
  if (!Array.isArray(decision?.assetMatches))
    throw selectionError('INVALID_SELECTION', [{ reason: '选原片结果缺少资产列表。' }]);
  const known = new Set(cards.map(({ assetId }) => assetId));
  const used = new Set();
  return decision.assetMatches.slice(0, shortlistedAssetLimit).map((match) => {
    if (!known.has(match?.assetId) || used.has(match.assetId) || !nonempty(match.reason))
      throw selectionError('INVALID_SELECTION', [{ assetId: match?.assetId, reason: '资产重复、超出输入范围或缺少选中理由。' }]);
    used.add(match.assetId);
    return { assetId: match.assetId, reason: match.reason };
  });
}

export function prepareSegmentSelection({ shot, copy, assets }) {
  const { shot: number, total, voiceover, subtitle, visual, durationSec, tagRequirements } = shot;
  return {
    copy, shot: number, total, voiceover, subtitle, visual, durationSec, tagRequirements,
    assets: assets.map((asset) => ({
      ...assetCard(asset),
      segments: asset.segments.flatMap(({ rangeId, fromSec, toSec, description, usability }) =>
        usability === 'usable' ? [{ rangeId, fromSec, toSec, description, usability }] : []),
    })),
  };
}

export function validateSelection({ decision, ranges, durationSec, isCurrent = () => true }) {
  if (!Array.isArray(decision?.selected) || !Number.isFinite(durationSec) || durationSec <= 0)
    throw selectionError('INVALID_SELECTION', [{ reason: '选段结果或镜头时长无效。' }]);
  if (decision.selected.length ? decision.missing !== null : !nonempty(decision.missing))
    throw selectionError('INVALID_SELECTION', [{ reason: '有候选时缺口需为空，无候选时需说明缺少的画面。' }]);

  const byId = new Map(ranges.map((range) => [range.rangeId, range]));
  const used = new Set();
  const rejected = [];
  const selected = [];
  for (const item of decision.selected) {
    const rangeId = item?.rangeId;
    const range = byId.get(rangeId);
    const outOfDate = range && !isCurrent(range);
    const whole = item?.fromSec == null && item?.toSec == null;
    const fromSec = whole ? range?.fromSec : item?.fromSec;
    const toSec = whole ? range?.toSec : item?.toSec;
    let reason;
    if (!range) reason = '区间不在输入清单。';
    else if (outOfDate) reason = '原片索引版本已更新。';
    else if (used.has(rangeId)) reason = '同一索引区间重复。';
    else if (range.usability !== 'usable') reason = '索引区间不符合可用要求。';
    else if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) ||
      fromSec < range.fromSec || toSec > range.toSec || fromSec >= toSec)
      reason = '子区间超出索引时码或起止点无效。';
    else if (toSec - fromSec > durationSec + Number.EPSILON * Math.max(Math.abs(fromSec), Math.abs(toSec), durationSec) * 4)
      reason = '子区间超过镜头时长。';
    else if (!nonempty(item.reason)) reason = '缺少选段理由。';
    if (reason) rejected.push({ rangeId, reason, code: outOfDate ? 'STALE_SELECTION' : 'INVALID_SELECTION' });
    else selected.push({ rangeId, fromSec, toSec, reason: item.reason });
    used.add(rangeId);
  }
  if (rejected.length)
    throw selectionError(rejected.some(({ code }) => code === 'STALE_SELECTION') ? 'STALE_SELECTION' : 'INVALID_SELECTION', rejected);
  return { selected, missing: decision.missing };
}

// A V3.1 interval is half-open in the source timebase. Estimated shot length has no bearing on continuity.
export function validateContinuousRange({ ranges, assetId, publishedRunId, fromSec, toSec }) {
  const invalid = (reason) => { throw selectionError('INVALID_SELECTION', [{ reason }]); };
  if (!nonempty(assetId) || !nonempty(publishedRunId) || !Number.isFinite(fromSec) ||
      !Number.isFinite(toSec) || fromSec < 0 || toSec <= fromSec) invalid('连续区间时码或原片身份无效。');
  const covering = ranges.filter((r) => r.assetId === assetId && r.publishRevision === publishedRunId &&
    r.toSec > fromSec && r.fromSec < toSec).sort((a, b) => a.fromSec - b.fromSec);
  let cursor = fromSec;
  for (const r of covering) {
    if (r.usability !== 'usable' || r.fromSec > cursor + 1e-6) invalid('连续区间跨过不可用画面或索引断档。');
    cursor = Math.max(cursor, r.toSec);
  }
  if (!covering.length || cursor + 1e-6 < toSec) invalid('指定区间超出同一已发布原片的连续可用范围。');
  return covering.map((r) => r.rangeId ?? r.segmentId);
}
