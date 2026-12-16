import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import check from './assertion.mjs';
import {
	indexAnalysisSchema,
	previousIndexAnalysisSchema,
} from '../../ad-library/engine/luna-schema.mjs';

const schema = (name) => JSON.parse(readFileSync(new URL('schemas/' + name + '.json', import.meta.url)));
test('evaluation JSON schemas are exactly the production schemas', () => {
	assert.deepEqual(indexAnalysisSchema, schema('index-analysis'));
	assert.deepEqual(previousIndexAnalysisSchema, schema('baseline-index'));
});
const segment = (fromSec, toSec, displayCount = null) => ({
	fromSec,
	toSec,
	displayCount,
	description: '可见的商品活动',
	usability: 'usable',
	reason: null,
});
const result = (segments) =>
	JSON.stringify({ timeBase: 'source_seconds', description: '实拍样本。', tags: [], segments });
const base = { variant: 'current', durationSec: 4, actionWindows: [], displayCountChecks: [] };
test('excludes preparation, split actions, unverifiable extra fields and JSON fences', () => {
	const vars = {
		...base,
		uploadCategory: '操作演示',
		actionWindows: [{ startMinSec: 1, startMaxSec: 1.5, resultSec: 3 }],
	};
	const good = result([segment(0, 1), segment(1, 4)]);
	assert.equal(check(good, { vars }).pass, true);
	for (const wrong of [
		result([segment(0, 4)]),
		result([segment(0, 1), segment(1, 2), segment(2, 4)]),
		result([segment(0, 1), { ...segment(1, 4), frameRef: 'imaginary' }]),
		'```json\n' + good + '\n```',
	])
		assert.equal(check(wrong, { vars }).pass, false);
});
test('display counts use independent pieces and leave unsupported counts unknown', () => {
	const vars = {
		...base,
		uploadCategory: '产品展示',
		displayCountChecks: [
			{ atSec: 0.5, expected: 'single' },
			{ atSec: 2, expected: 'multiple' },
			{ atSec: 3.5, expected: null },
		],
	};
	const segments = [segment(0, 1, 'single'), segment(1, 3, 'multiple'), segment(3, 4)];
	assert.equal(check(result(segments), { vars }).pass, true);
	assert.equal(
		check(result([{ ...segments[0], displayCount: 'multiple' }, ...segments.slice(1)]), { vars }).pass,
		false
	);
	assert.equal(check(result([...segments.slice(0, 2), segment(3, 4, 'single')]), { vars }).pass, false);
});

test('each N1 category loads one example accepted by the index parser and its own evidence checks', async () => {
	const { loadVideoPreprocessingRules } = await import('../../ad-library/video-preprocessing/load-rules.mjs');
	const { filterTagDimensions } = await import('../../ad-library/engine/media-rules.mjs');
	const { rules } = loadVideoPreprocessingRules();
	for (const vars of [
		{
			...base,
			uploadCategory: '操作演示',
			actionWindows: [{ startMinSec: 1, startMaxSec: 1, resultSec: 3 }],
		},
		{
			...base,
			uploadCategory: '产品展示',
			durationSec: 5,
			displayCountChecks: [
				{ atSec: 0, expected: 'single' },
				{ atSec: 2, expected: 'multiple' },
			],
		},
	]) {
		const prompt = rules.indexPrompts[vars.uploadCategory];
		assert.ok(prompt.includes(vars.uploadCategory));
		assert.ok(!prompt.includes(vars.uploadCategory === '操作演示' ? '产品展示' : '操作演示'));
		const examples = prompt.match(/^\{[\s\S]*?^\}/gm);
		assert.equal(examples?.length, 1);
		const verdict = check(examples[0], { vars });
		assert.ok(verdict.pass, verdict.reason);
		assert.deepEqual(filterTagDimensions(JSON.parse(examples[0]).tags).dropped, []);
		assert.match(prompt, /frameTimesSec/);
		assert.match(prompt, /correction/);
	}
});

test('N1 sends the configured category prompt and preserves frames, selling points and raw model output', async (t) => {
	const { rawIndexResponse, indexContext } =
		await import('../../ad-library/engine/media-analysis.mjs');
	const { buildRule, ruleInput } =
		await import('../../ad-library/engine/media-rules.mjs');
	const { loadVideoPreprocessingRules } = await import('../../ad-library/video-preprocessing/load-rules.mjs');
	const { product, sku } = JSON.parse(readFileSync(new URL('catalog.json', import.meta.url)));
	const frames = [0, 0.5].map((atSec, i) => ({ atSec, bytes: Buffer.from([1 + i]), mimeType: 'image/jpeg' }));
	const profile = {
		providerRef: 'openai',
		transport: 'api',
		modelId: 'gpt-5.6-luna',
		acceptedMediaTypes: ['video'],
		configured: true,
		credentialRef: 'fixture-reference',
	};
	const requests = [];
	for (const [key, value] of Object.entries({
		OPENAI_API_KEY: 'fixture',
		OPENFILM_OPENAI_URL: 'http://127.0.0.1:1',
		OPENFILM_AD_LUNA_TRANSPORT: 'api',
	})) {
		const old = process.env[key];
		process.env[key] = value;
		t.after(() => {
			if (old === undefined) delete process.env[key];
			else process.env[key] = old;
		});
	}
	const wrong = '\u0060\u0060\u0060json\n{}\n\u0060\u0060\u0060';
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		assert.equal(url, 'http://127.0.0.1:1/v1/responses');
		requests.push(JSON.parse(init.body));
		return Response.json({
			status: 'completed',
			output: [{ type: 'message', content: [{ type: 'output_text', text: wrong }] }],
		});
	});
	const { revision, rules: currentRules } = loadVideoPreprocessingRules();
	const baselineRules = JSON.parse(readFileSync(new URL('baseline-rules.json', import.meta.url)));
	for (const { category, rules } of [
		{ category: '产品展示', rules: baselineRules },
		{ category: '产品展示', rules: currentRules },
		{ category: '操作演示', rules: currentRules },
	]) {
		const rule = buildRule(ruleInput('test', product, sku, category, profile, revision, 'clip_index'), rules);
		if (rules === currentRules)
			assert.deepEqual(rule.frameSampling, category === '产品展示' ? { sampleGapSec: 1, includeTail: false } : undefined);
		const context = indexContext({
			asset: { mediaKind: 'video', durationSec: 1 },
			product,
			sku,
			rule,
			frames,
		});
		assert.equal(
			await rawIndexResponse({ context, profile, frames, signal: new AbortController().signal }),
			wrong
		);
	}
	assert.deepEqual(requests[0].text.format.schema, previousIndexAnalysisSchema);
	for (const [request, category] of [[requests[1], '产品展示'], [requests[2], '操作演示']]) {
		assert.deepEqual(request.text.format.schema, indexAnalysisSchema);
		assert.deepEqual(request.input[0].content.slice(1), requests[0].input[0].content.slice(1));
		const payload = JSON.parse(request.input[0].content[0].text);
		assert.deepEqual(payload.frameTimesSec, [0, 0.5]);
		assert.equal(payload.sellingPoints, product.sellingPoints);
		assert.equal(payload.rule.input.uploadCategory, category);
		assert.ok(!JSON.stringify(request).includes('fixture-reference'));
		assert.equal(request.instructions, currentRules.indexPrompts[category]);
	}
});
