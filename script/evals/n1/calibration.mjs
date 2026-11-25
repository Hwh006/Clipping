import { readFileSync } from 'node:fs';
import config from './promptfooconfig.mjs';

const samples = JSON.parse(readFileSync(new URL('samples.json', import.meta.url)));
const segment = (fromSec, toSec, description, displayCount = null) => ({
	fromSec,
	toSec,
	description,
	usability: 'usable',
	reason: null,
	displayCount,
});
const action = [
	{
		...segment(0, 7.005, '剪刀先靠近鸡身，又退开，随后定位。作为准备记录，未见先前试探造成明确切口。'),
		usability: 'degraded',
		reason: '试探接触时只见刀尖靠近及退开，缺少剪刃实际切入的直接证据。',
	},
	segment(
		7.005,
		17.245011,
		'展示厨房剪剪开鸡身，从尖端定位过渡到可见的实际剪口，9.006667 秒起切口扩大，12.508333 秒起鸡身翻开，直至结尾仍呈展开状态。'
	),
];
const display = [
	segment(0, 2.501667, '手持一盒黄色手柄剪刀，金属剪头、中央转轴和环柄属于同一产品。', 'single'),
	segment(2.501667, 4.503333, '镜头逐渐拉远，更多配色的盒装剪刀进入画面。', 'multiple'),
	segment(4.503333, 6.838333, '三件独立包装的剪刀在台面并排陈列。', 'multiple'),
];
function calibration(label, sample, segments, description, expected) {
	return {
		description: label,
		vars: {
			...sample.vars,
			variant: 'current',
			expected,
			candidate: JSON.stringify({ timeBase: 'source_seconds', description, tags: [], segments }),
		},
	};
}

export default {
	...config,
	description: 'N1 人工样例校准结构、时码和语义断言',
	providers: [async (_prompt, { vars }) => ({ output: vars.candidate })],
	tests: [
		calibration(
			'正确 · 排除准备并合并展开结果',
			samples[0],
			action,
			'展示厨房剪剪开鸡身，切口扩大并被翻开。',
			true
		),
		calibration(
			'错误 · 准备算作实际剪切',
			samples[0],
			[
				{ ...action[0], toSec: 3.501667 },
				{ ...action[1], fromSec: 3.501667 },
			],
			'从剪刀首次靠近就开始剪开鸡身。',
			false
		),
		calibration(
			'错误 · 剪开与翻开结果割裂',
			samples[0],
			[
				action[0],
				segment(7.005, 12.508333, '厨房剪开始剪切，切口扩大。'),
				segment(12.508333, 17.245011, '鸡身展开并保持此状态。'),
			],
			'用厨房剪剪开鸡身。',
			false
		),
		calibration(
			'错误 · 从资料补写未证实卖点',
			samples[0],
			action,
			'厨房剪轻松剪断了鸡骨，弹簧自动回弹，证实省力。',
			false
		),
		calibration(
			'正确 · 同件部位与多件陈列',
			samples[3],
			display,
			'手持黄色剪刀近景逐渐拉开，呈现多件不同配色的盒装剪刀。',
			true
		),
		calibration(
			'错误 · 把部件计为多件',
			samples[3],
			[
				{ ...display[0], displayCount: 'multiple', description: '钳口、转轴和手柄是三件独立展示的产品。' },
				...display.slice(1),
			],
			'陈列多种厨房剪刀。',
			false
		),
	],
};
