import assert from 'node:assert/strict';
import test from 'node:test';
import { ALLOWED_TAG_DIMENSIONS, canonicalTag, filterTagDimensions } from './media-rules.mjs';

test('normalizes seven historical dimensions before applying the whitelist', () => {
  const tags = [
    '商品/磁吸收纳板', '收纳/挂壁', '颜色/白色', '部件/刀套', '展示/三把剪刀',
    '动作/贴回', '对象/剪刀', '结果/齐挂', '场所/厨房',
  ];
  assert.deepEqual(filterTagDimensions(tags.map(canonicalTag)), {
    kept: [
      '展示对象/磁吸收纳板', '操作阶段/挂壁', '展示对象/三把剪刀', '操作阶段/贴回',
      '展示对象/剪刀', '结果展示/齐挂', '场所/厨房',
    ],
    dropped: ['颜色/白色', '部件/刀套'],
  });
  assert.equal(canonicalTag(' 方位 → 正面 '), '拍摄方位/正面');
});

test('retains 18 of the 24 tags from the recorded acceptance sample', () => {
  const tags = [
    '场所/厨房台面', '商品/厨房剪钳', '收纳/竖直悬挂', '颜色/粉色紫色白色',
    '部件/金属钳口', '部件/环形手柄', '展示/三把剪钳', '颜色/粉紫白',
    '景别/中近景', '方位/正面', '动作/取下', '对象/紫色厨房剪钳',
    '部件/手柄', '结果/中间位置空出', '展示/两把剪钳', '收纳/中间位置空置',
    '颜色/粉色白色', '动作/移回', '结果/靠近中间挂位', '动作/挂回',
    '收纳/重新悬挂', '结果/三把剪钳归位', '收纳/并排悬挂', '结果/全部归位',
  ];
  assert.deepEqual(filterTagDimensions(tags.map(canonicalTag)), {
    kept: [
      '场所/厨房台面', '展示对象/厨房剪钳', '操作阶段/竖直悬挂', '展示对象/三把剪钳',
      '景别/中近景', '拍摄方位/正面', '操作阶段/取下', '展示对象/紫色厨房剪钳',
      '结果展示/中间位置空出', '展示对象/两把剪钳', '操作阶段/中间位置空置', '操作阶段/移回',
      '结果展示/靠近中间挂位', '操作阶段/挂回', '操作阶段/重新悬挂', '结果展示/三把剪钳归位',
      '操作阶段/并排悬挂', '结果展示/全部归位',
    ],
    dropped: ['颜色/粉色紫色白色', '部件/金属钳口', '部件/环形手柄', '颜色/粉紫白', '部件/手柄', '颜色/粉色白色'],
  });
});

test('keeps all ten authorized dimensions and drops malformed tags', () => {
  const tags = [
    '展示对象/剪刀', '操作阶段/收纳剪刀', '结果展示/归位', '景别/中景', '拍摄方位/正面',
    '俯仰/平视', '开场用途/结果开场', '场所/厨房', '内容类别/操作演示', '状态/中间空位',
  ];
  assert.deepEqual(new Set(tags.map((tag) => tag.split('/')[0])), ALLOWED_TAG_DIMENSIONS);
  const malformed = ['状态', '状态/', '/空位', 'constructor/异常'];
  assert.deepEqual(filterTagDimensions([...tags, ...malformed].map(canonicalTag)), {
    kept: tags,
    dropped: malformed,
  });
});
