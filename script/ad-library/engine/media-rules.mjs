import { createHash } from 'node:crypto';

export const categories = ['操作演示', '产品展示'];
export const ALLOWED_TAG_DIMENSIONS = new Set([
  '展示对象', '操作阶段', '结果展示', '景别', '拍摄方位', '俯仰', '开场用途', '场所', '内容类别', '状态',
]);
const directories = {
  拍摄景别: '景别',
  拍摄俯仰: '俯仰',
  相机角度: '俯仰',
  方位: '拍摄方位',
  展示: '展示对象',
  对象: '展示对象',
  商品: '展示对象',
  结果: '结果展示',
  动作: '操作阶段',
  收纳: '操作阶段',
};
const synonyms = [
  ['拍摄方位/侧面', '侧拍', '侧视'],
  ['拍摄方位/正面', '正面拍摄', '正视'],
  ['俯仰/俯拍', '俯视', '从上往下拍'],
  ['俯仰/平视', '水平拍摄'],
  ['俯仰/仰拍', '仰视', '从下往上拍'],
  ['景别/特写', '特写镜头'],
  ['画面问题/主体遮挡', '主体被挡住', '主体被遮挡'],
  ['画面问题/失焦', '对焦不准'],
];
export function canonicalTag(raw) {
  const parts = raw
    .normalize('NFKC')
    .trim()
    .replace(/\s*[→/]\s*/g, '/')
    .split('/');
  const leaf = parts.pop();
  const dimensionName = parts.at(-1);
  const directory = Object.hasOwn(directories, dimensionName) ? directories[dimensionName] : dimensionName;
  for (const [value, ...aliases] of synonyms) {
    const [dimension, term] = value.split('/');
    if ((!directory || directory === dimension) && (term === leaf || aliases.includes(leaf))) return value;
  }
  if (directory) parts[parts.length - 1] = directory;
  return [...parts, leaf].join('/');
}

export function filterTagDimensions(tags) {
  const kept = [];
  const dropped = [];
  for (const tag of tags) {
    const separator = tag.indexOf('/');
    const allowed = separator > 0 && separator < tag.length - 1 &&
      ALLOWED_TAG_DIMENSIONS.has(tag.slice(0, separator));
    (allowed ? kept : dropped).push(tag);
  }
  return { kept, dropped };
}

export function uploadedCategory(value) {
  return categories.includes(value) ? value : null;
}
export function evidenceTags(tags) {
  return [...new Set(tags.map(canonicalTag).filter((tag) =>
    !categories.includes(tag) && !categories.some((category) => tag === '内容类别/' + category)
  ))];
}
export function ruleInput(projectId, product, sku, uploadCategory, profile, skillRevision, outputKind) {
  return {
    version: outputKind === 'clip_index' ? 6 : 4,
    ...(outputKind === 'clip_index' ? { outputKind } : {}),
    ...(skillRevision ? { skillRevision } : {}),
    projectId,
    productId: product.productId,
    skuId: sku.skuId,
    uploadCategory,
    productRevision: product.revision,
    skuRevision: sku.revision,
    productName: product.name,
    ...(outputKind === 'clip_index' ? { productDescription: product.basicInfo } : {}),
    functions: product.functions,
    uses: product.uses,
    problemsSolved: product.problemsSolved,
    sellingPoints: product.sellingPoints,
    skuName: sku.name,
    skuDescription: sku.description,
    profile: { ...profile, acceptedMediaTypes: [...(profile.acceptedMediaTypes || [])].sort() },
  };
}
export const ruleKey = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
// Built-in defaults are the single source of segmentation and tagging strategy when no
// skill rules are injected; the analysis prompt never carries these semantics.
const defaultSegmentation = {
  操作演示:
    '先在实际帧序列中定位商品与对象首次接触、产生可见改变及最后结果已出现的画面。区间从接触或开始实际操作起，到可确认的最后结果止，起止各容许偏差一秒。仅展示、等待、商品离开后的后续整理不作为操作时长。相同主体、对象和用途持续不变时，把相邻重复操作作为一个连续动作组；过程中短时调整、松开或回弹后继续相同操作的，保留完整上下文。换对象、换操作或工具离开后另立片段。只有开始、经过和新结果分别可见才另报独立动作；同一结果的继续移动、反弹、停留不构成第二个结果。分开静态展示与不同动作，排除模糊、遮挡和废段。',
  产品展示:
    '优先辨认商品全貌、部件和清晰展示角度。按可见证据保留连续区间，分开静态展示与不同动作，排除模糊、遮挡和废段。',
};
const defaultTagging =
  '逐段按可见事实标注操作阶段、展示对象、景别、拍摄方位和俯仰、开场用途、场所；不确定的标签省略。资料中的卖点仅作观察重点。';
const assetTagging =
  '整条原片只按可见事实输出一份标签，维度限于' + [...ALLOWED_TAG_DIMENSIONS].join('、') +
  '。描述片段的实际对象、动作与结果，不为片段单独出标签。资料中的卖点仅作观察重点。';
export function buildRule(input, rules) {
  const declaredCategory = uploadedCategory(input.uploadCategory);
  const category = declaredCategory ?? '操作演示';
  if (input.outputKind === 'clip_index') {
    const indexPrompt = declaredCategory && rules?.indexPrompts?.[declaredCategory];
    if (indexPrompt) {
      return {
        ruleId: ruleKey(input),
        input,
        indexInstructions: indexPrompt,
        ...(category === '产品展示' ? { frameSampling: { sampleGapSec: 1, includeTail: false } } : {}),
      };
    }
    // Unclassified legacy footage cannot opt into a category-specific V3.1 contract.
    if ((rules?.indexInstructions || rules?.indexPrompts) && !declaredCategory) rules = undefined;
    return {
      ruleId: ruleKey(input),
      input,
      ...(declaredCategory && rules?.indexInstructions
        ? { indexInstructions: rules.indexInstructions } : {}),
      segmentation: rules?.segmentation?.[category] ?? defaultSegmentation[category],
      tagging: rules?.tagging ?? assetTagging,
      descriptionEvidence: {
        observationFocus: [input.productName, input.sellingPoints, input.productDescription, input.skuDescription].filter(Boolean),
        outcomeEvidence: rules?.descriptionEvidence?.outcomeEvidence ??
          '记录对象的可见状态变化和结果。仅根据这段实际出现的证据描述。',
        repetitionCall: rules?.descriptionEvidence?.repetitionCall ??
          '有新的可见结果或清晰角度变化时另立一段。同一结果的移动与停留沿用原段。',
        subjectClarity: rules?.descriptionEvidence?.subjectClarity ??
          '记录干扰及其影响。商品或关键结果无法辨认时标为不可用。',
      },
    };
  }
  return {
    ruleId: ruleKey(input),
    input,
    segmentation: rules?.segmentation[category] ?? defaultSegmentation[category],
    observationFocus: [input.functions, input.sellingPoints, input.skuDescription].filter(Boolean),
    tagging: rules?.tagging ?? defaultTagging,
    selection: {
      requireVisibleEvidence: true,
      withinPublishedRange: true,
      categoryFromUpload: true,
      ...(rules?.selection?.editingWindows === true ? { editingWindows: true } : {}),
      guidance:
        rules?.selection?.[category] ??
        (category === '产品展示'
          ? '从稳定可辨的商品或部件展示中截取，选择能够直接证明当前卖点的画面。'
          : '表达操作效果时保留动作与可见结果；单独的静态特写按展示用途选用。'),
    },
  };
}
