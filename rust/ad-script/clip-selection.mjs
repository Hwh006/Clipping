// The model sees an index to choose its next read. Only decoded images can establish either boundary.
const props = {
  action: { type: 'string', enum: ['get_frames', 'select', 'missing'] },
  assetId: { type: 'string' }, times: { type: 'array', items: { type: 'number' } },
  supplement: { type: 'boolean' }, fromSec: { type: ['number', 'null'] }, toSec: { type: ['number', 'null'] },
  evidenceIds: { type: 'array', items: { type: 'integer' } }, reason: { type: 'string' },
};
export const selectionStepSchema = { type: 'object', additionalProperties: false, required: Object.keys(props), properties: props };
const protocol = '先在 JSON 中填 action=get_frames、候选 assetId 和 times，由宿主读取实图并在下一轮传回，不需要调用模型自身的工具。每次只报 1–4 个时码，严格小于原片总长。常规读帧用 supplement=false，可读原片任何合法时码。要补抽细帧，先常规读到目标两侧；supplement=true 仅限该候选已粗读时码向两侧各延伸 0.5 秒的窗口，且不能到窗口右端。终局以 select 或 missing 返回。逐项核对 shot.visual 的明示条件；有前后关系时请在 reason 分别写明变化前、变化发生、变化后的可见状态和实际帧。动作起效需对比紧邻的实帧，说明目标物自身发生了什么变化。仅凭刀具下的暗线、工具姿势或物体受压不足以确认发生改变；若目标部位被遮挡，优先取变化明确可见的一帧。结果首次出现后，再核对一张后续实帧，确认结果稳定可辨。候选只显示完成态就 missing，注明未观察到哪个阶段。附件顺序一一对应 context.images，单条原片的图片按实际时码排列。evidenceIds 使用 context.images 原 id，不用附件位置或自行重编号。选出时至少引用起点和结果两张不同的帧。变化前或用于排除候选的帧只写进 reason，不能放进 evidenceIds。evidenceIds 只包含从入点起、严格早于出点的可播放帧。select.fromSec 必须是起效或特征清楚的实际帧时码，toSec 是含结束证据帧在内的左闭右开区间出点。missing 时若已核对的某个范围同时有跨段保存疑问，可附该原片、时码和已读帧编号供宿主检查；reason 写主要缺失的证据。未使用字段用空串、空数组、null、false。';
export async function runClipSelection({ shot, candidates, productFacts, pending = [], skill, decide, getFrames, signal, frameBudget = 24, turnBudget = 9 }) {
  const trace = [{ tool: 'clip_search', assets: candidates.map((c) => c.assetId), pending }];
  const evidence = [], seen = new Set(), requests = new Set(), reviewWindows = [];
  const finish = (status, reason, extra = {}) => ({ status, reason, trace, reviewWindows,
    frames: evidence.map(({ bytes, mimeType, ...reference }) => reference), ...extra });
  if (!candidates.length) return finish(pending.length ? 'blocked' : 'missing',
    pending.length ? '该规格仍有素材待解析或不可读。' : '该规格没有已发布的可用画面。');
  const onlySource = candidates.length === 1 ? candidates[0].assetId : null;
  const outputSchema = onlySource ? { ...selectionStepSchema, properties: {
    ...selectionStepSchema.properties, assetId: { type: 'string', enum: ['', onlySource] }
  } } : selectionStepSchema;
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
      const orderedFrames = [...evidence].sort((a, b) => a.assetId.localeCompare(b.assetId) || a.frameAtSec - b.frameAtSec);
      step = await decide({
        instructions: skill + '\n' + protocol + (trace.at(-1)?.error ? '\n上一次决策被宿主拒绝。' + trace.at(-1).error : ''),
        outputSchema,
        context: { shot, candidates, productFacts, remainingFrames: remaining, trace, reviewWindows,
          images: orderedFrames.map(({ bytes, mimeType, ...ref }) => ref) },
        frames: orderedFrames.map(({ bytes, mimeType }) => ({ bytes, mimeType })), signal,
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
    if (!reason) {
      const error = '本轮没有可核对的取证理由。请在 reason 说明要核对的画面或已有的证据，再提交决策。';
      if (correct(observedStep, error)) continue;
      return finish('blocked', error);
    }
    if (step.action === 'missing') {
      if (!evidence.length || !candidates.every((entry) => seen.has(entry.assetId))) {
        const error = '有已发布的候选原片尚未读图。请返回 action=get_frames、候选 assetId 和取帧 times，由宿主读取原片。';
        if (correct(observedStep, error)) continue;
        return finish('blocked', '仍有候选原片未核对或不可读。' + reason);
      }
      if (pending.length)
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
    if (!asset) {
      const error = '请从 context.candidates 中原样复制 assetId' + (onlySource ? '，此处为 ' + onlySource : '') + '。';
      if (correct(observedStep, error)) continue;
      return finish('blocked', '模型引用了本规格候选之外的原片。');
    }
    if (step.action === 'select') {
      const refs = [...new Set(Array.isArray(step.evidenceIds) ? step.evidenceIds : [])].map((id) => evidence[id]);
      if (refs.length < 2 || !Number.isFinite(step.fromSec) || !Number.isFinite(step.toSec) ||
          refs.some((ref) => !ref || ref.assetId !== asset.assetId || ref.publishedRunId !== asset.publishedRunId ||
            ref.frameAtSec < step.fromSec || ref.frameAtSec >= step.toSec) ||
          !refs.some((ref) => ref.frameAtSec === step.fromSec) ||
          !(Math.max(...refs.map((ref) => ref.frameAtSec)) > step.fromSec)) {
        const excluded = refs.filter((ref) => ref && ref.frameAtSec >= step.toSec);
        const before = refs.filter((ref) => ref && ref.frameAtSec < step.fromSec);
        const error = before.length
          ? '变化前的证据帧 ' + before.map((ref) => ref.id + '（' + ref.frameAtSec + ' 秒）').join('、') +
            '早于入点。请在 reason 保留这些画面说明，并从 evidenceIds 移除。'
          : excluded.length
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
    let window;
    if (step.supplement) {
      const observed = trace.filter((t) => t.tool === 'get_frames' && t.assetId === asset.assetId && !t.supplement)
        .flatMap((t) => t.reads.flatMap((r) => [r.requestedAtSec, r.frameAtSec]).filter(Number.isFinite));
      if (!observed.length) {
        const error = '请先用 supplement=false 粗读待确认边界的索引帧，再补抽。';
        if (correct(observedStep, error)) continue;
        return finish('blocked', error);
      }
      window = { fromSec: Math.max(0, Math.min(...observed) - 0.5),
        toSec: Math.min(asset.durationSec, Math.max(...observed) + 0.5) };
      if (step.times.some((time) => time < window.fromSec || time >= window.toSec)) {
        const error = '补抽窗口为 [' + window.fromSec + ', ' + window.toSec +
          ') 秒。若要看窗口外，先使用 supplement=false 常规读原片该时点。';
        if (correct(observedStep, error)) continue;
        return finish('blocked', error);
      }
    }
    requests.add(key);
    remaining -= step.times.length;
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
