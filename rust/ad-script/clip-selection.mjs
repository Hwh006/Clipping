// The model sees an index to choose its next read. Only decoded images can establish either boundary.
const props = {
  action: { type: 'string', enum: ['get_frames', 'select', 'missing'] },
  assetId: { type: 'string' }, times: { type: 'array', items: { type: 'number' } },
  supplement: { type: 'boolean' }, fromSec: { type: ['number', 'null'] }, toSec: { type: ['number', 'null'] },
  evidenceIds: { type: 'array', items: { type: 'integer' } }, reason: { type: 'string' },
};
export const selectionStepSchema = { type: 'object', additionalProperties: false, required: Object.keys(props), properties: props };
const protocol = '先调用 get_frames 核对实图；补抽时 supplement=true，每次 1–4 帧。终局以 select 或 missing 返回。evidenceIds 使用当前已发送图片的编号，选出时至少引用起点和结果两张不同的帧。select.fromSec 必须是起效或特征清楚的实际帧时码，toSec 是含结束证据帧在内的左闭右开区间出点。missing 时若已核对的某个范围同时有跨段保存疑问，可附该原片、时码和已读帧编号供宿主检查；reason 写主要缺失的证据。未使用字段用空串、空数组、null、false。';
export async function runClipSelection({ shot, candidates, productFacts, pending = [], skill, decide, getFrames, signal, frameBudget = 24, turnBudget = 9 }) {
  const trace = [{ tool: 'clip_search', assets: candidates.map((c) => c.assetId), pending }];
  const evidence = [], seen = new Set(), requests = new Set(), reviewWindows = [];
  const finish = (status, reason, extra = {}) => ({ status, reason, trace, reviewWindows,
    frames: evidence.map(({ bytes, mimeType, ...reference }) => reference), ...extra });
  if (!candidates.length) return finish(pending.length ? 'blocked' : 'missing',
    pending.length ? '该规格仍有素材待解析或不可读。' : '该规格没有已发布的可用画面。');
  let remaining = frameBudget;
  let corrections = 0;
  const correct = (decision, error) => {
    trace.push({ tool: 'decision_validation', decision, error });
    return ++corrections <= 2;
  };
  for (let turn = 0; turn < turnBudget; turn++) {
    signal.throwIfAborted();
    let step;
    try {
      step = await decide({
        instructions: skill + '\n' + protocol + (trace.at(-1)?.error ? '\n上一次决策被宿主拒绝。' + trace.at(-1).error : ''),
        outputSchema: selectionStepSchema,
        context: { shot, candidates, productFacts, remainingFrames: remaining, trace, reviewWindows,
          images: evidence.map(({ bytes, mimeType, ...ref }) => ref) },
        frames: evidence.map(({ bytes, mimeType }) => ({ bytes, mimeType })), signal,
      });
    } catch (err) {
      signal.throwIfAborted();
      return finish('blocked', err.message || '视觉模型调用失败。');
    }
    signal.throwIfAborted();
    const asset = candidates.find((entry) => entry.assetId === step?.assetId);
    const observedStep = { action: step?.action, assetId: step?.assetId, times: step?.times, supplement: step?.supplement,
      fromSec: step?.fromSec, toSec: step?.toSec, evidenceIds: step?.evidenceIds, reason: step?.reason };
    const reason = typeof step?.reason === 'string' && step.reason.trim().slice(0, 1600);
    if (!reason) return finish('blocked', '模型未给出可核对的取证理由。');
    if (step.action === 'missing') {
      if (!evidence.length || !candidates.every((entry) => seen.has(entry.assetId)) || pending.length)
        return finish('blocked', '仍有候选原片未核对或不可读。' + reason);
      const review = reviewWindows.find((w) => !w.resolved && evidence.filter((r) => r.assetId === w.assetId).length < 2);
      if (review) return finish('blocked', '多个请求返回同一帧，仍需补看 ' + review.fromSec + '–' + review.toSec + ' 秒。' + reason);
      const refs = (Array.isArray(step.evidenceIds) ? step.evidenceIds : []).map(id => evidence[id]);
      const examined = asset && Number.isFinite(step.fromSec) && Number.isFinite(step.toSec) &&
        step.fromSec >= 0 && step.fromSec < step.toSec && step.toSec <= asset.durationSec && refs.length >= 2 &&
        refs.every(f => f && f.assetId === asset.assetId && f.frameAtSec >= step.fromSec && f.frameAtSec < step.toSec);
      return finish('missing', reason, examined ? { reviewedRange:{assetId:asset.assetId,publishedRunId:asset.publishedRunId,
        sourceIn:step.fromSec,sourceOut:step.toSec}, evidenceIds:refs.map(f=>f.id) } : {});
    }
    if (!asset) return finish('blocked', '模型引用了本规格候选之外的原片。');
    if (step.action === 'select') {
      const refs = [...new Set(Array.isArray(step.evidenceIds) ? step.evidenceIds : [])].map((id) => evidence[id]);
      if (refs.length < 2 || !Number.isFinite(step.fromSec) || !Number.isFinite(step.toSec) ||
          refs.some((ref) => !ref || ref.assetId !== asset.assetId || ref.publishedRunId !== asset.publishedRunId ||
            ref.frameAtSec < step.fromSec || ref.frameAtSec >= step.toSec) ||
          !refs.some((ref) => ref.frameAtSec === step.fromSec) ||
          !(Math.max(...refs.map((ref) => ref.frameAtSec)) > step.fromSec)) {
        const excluded = refs.filter((ref) => ref && ref.frameAtSec >= step.toSec);
        const error = excluded.length
          ? '出点 ' + step.toSec + ' 秒播放不到所引的帧 ' + excluded.map((r) => r.id + '（' + r.frameAtSec + ' 秒）').join('、') +
            '。保留该结果时，出点必须大于最后一张证据帧的时码；在同一可用段内取后续一帧时码或该段合法末端。'
          : '选择缺少同源可播放的起点或结果帧证据；请读足证据，入点取证据帧的实际时码，结果证据帧严格早于出点。';
        if (correct(observedStep, error)) continue;
        return finish('blocked', error);
      }
      const covered = asset.ranges.filter((r) => r.sourceIn < step.toSec && r.sourceOut > step.fromSec);
      if (covered.length > 1 && covered.some((r) => !evidence.some((f) => f.assetId === asset.assetId &&
          f.frameAtSec >= Math.max(r.sourceIn, step.fromSec) && f.frameAtSec < Math.min(r.sourceOut, step.toSec)))) {
        const error = '跨逻辑段区间需要在每个覆盖段内核对真实图像，读完相邻段再决定连续性。';
        if (correct(observedStep, error)) continue;
        return finish('blocked', error);
      }
      return finish('selected', reason, { assetId: asset.assetId, publishedRunId: asset.publishedRunId,
        fromSec: step.fromSec, toSec: step.toSec, evidenceIds: refs.map((ref) => ref.id) });
    }
    if (step.action !== 'get_frames' || !Array.isArray(step.times) || !step.times.length ||
        step.times.length > 4 || step.times.some((t) => !Number.isFinite(t) || t < 0 || t >= asset.durationSec)) {
      const error = '取帧需给 1 到 4 个原片时码，每个时码必须大于等于零且严格小于 ' + asset.durationSec + ' 秒。';
      if (correct(observedStep, error)) continue;
      return finish('blocked', error);
    }
    if (step.times.length > remaining) return finish('blocked', '本镜帧预算已用尽。');
    const key = JSON.stringify([asset.assetId, step.times, step.supplement]);
    if (requests.has(key)) return finish('blocked', '相同时码未取得新证据，请补充原片或重试。');
    requests.add(key);
    remaining -= step.times.length;
    let window;
    if (step.supplement) {
      const observed = trace.filter((t) => t.tool === 'get_frames' && t.assetId === asset.assetId && !t.supplement)
        .flatMap((t) => t.reads.flatMap((r) => [r.requestedAtSec, r.frameAtSec]).filter(Number.isFinite));
      if (!observed.length) return finish('blocked', '请先粗读待确认边界的索引帧再补抽。');
      window = { fromSec: Math.max(0, Math.min(...observed) - 0.5),
        toSec: Math.min(asset.durationSec, Math.max(...observed) + 0.5) };
      if (step.times.some((time) => time < window.fromSec || time >= window.toSec))
        return finish('blocked', '补抽时码超出已粗读的边界窗口。');
    }
    try {
      const frames = await getFrames({ asset, times: step.times, supplement: step.supplement === true, window, signal });
      const reads = [];
      for (const { bytes, ...frame } of frames) {
        const valid = Number.isFinite(frame.frameAtSec) && frame.frameAtSec >= 0 && frame.frameAtSec < asset.durationSec &&
          step.times.includes(frame.requestedAtSec) && typeof frame.frameRef === 'string' && !!frame.frameRef;
        let present = valid && evidence.find((ref) => ref.assetId === asset.assetId && ref.frameAtSec === frame.frameAtSec);
        if (valid && !present && bytes?.length) {
          present = { id: evidence.length, ...frame, assetId: asset.assetId, publishedRunId: asset.publishedRunId,
            bytes, mimeType: 'image/jpeg' };
          evidence.push(present);
          seen.add(asset.assetId);
        }
        reads.push({ requestedAtSec: frame.requestedAtSec, frameAtSec: frame.frameAtSec, imageId: present?.id ?? null });
      }
      trace.push({ tool: 'get_frames', assetId: asset.assetId, supplement: step.supplement === true, window, reads, reason });
      if (step.supplement) {
        for (const review of reviewWindows) {
          if (review.assetId === asset.assetId && reads.some((r) => r.imageId != null && r.frameAtSec !== review.frameAtSec &&
              r.requestedAtSec >= review.fromSec && r.requestedAtSec <= review.toSec)) review.resolved = true;
        }
      } else {
        const prior = trace.filter((r) => r.tool === 'get_frames' && !r.supplement && r.assetId === asset.assetId).flatMap((r) => r.reads);
        for (const frame of reads.filter((r) => r.imageId != null)) {
          const times = prior.filter((r) => r.imageId === frame.imageId).map((r) => r.requestedAtSec);
          const fromSec = Math.min(...times), toSec = Math.max(...times);
          if (toSec > fromSec && !reviewWindows.some((r) => r.assetId === asset.assetId && r.fromSec === fromSec && r.toSec === toSec))
            reviewWindows.push({ assetId: asset.assetId, fromSec, toSec, frameAtSec: frame.frameAtSec, resolved: false });
        }
      }
    } catch (err) {
      signal.throwIfAborted();
      return finish('blocked', err.message || '原片取帧失败。');
    }
  }
  return finish('blocked', '本镜工具轮数已用尽。');
}
