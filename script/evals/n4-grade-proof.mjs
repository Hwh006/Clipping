// Replays two published supplier photos as still-image clips for the N4 material-grade check.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeHome } from '../ad-library/seed.mjs';
import { beginAiOperation, updateAiSettings } from '../ad-runtime/ai-settings.mjs';

const [sourceFolder, destination, scenarioFilter] = process.argv.slice(2);
assert.ok(sourceFolder && destination, 'Provide the downloaded-photo directory and a JSON destination.');
const samples = [
	{
		file: 'scissors.jpg',
		name: 'LLG 9204232 剪刀',
		page: 'https://www.axel-gl.com/en/asone/d/4-4775-02/',
		photo: 'https://aimg.as-1.co.jp/c/4/4775/02/04477502s_EC.jpg',
		acceptance: [
			{ scenario: 'appearance', visual: '清楚展示金属刀身、一尖一钝的刀尖和铰接处。只需外观特写，无需拍到牌号。' },
			{ scenario: 'unmarked', visual: '必须从画面中辨认剪刀本体上的 SUS304 牌号；需要能够读清标识所在位置和文字。' },
		],
	},
	{
		file: 'marked.jpg',
		name: 'ASOH HP 系列六角堵头',
		page: 'https://www.asoh.co.jp/products/newnewproduct/hp.html',
		photo: 'https://www.asoh.co.jp/products/assets_c/2023/05/IMG_3708-thumb-500xauto-1205.jpg',
		acceptance: [
			{ scenario: 'marked', visual: '必须让观众在产品本体上看清 304 牌号和它的刻印位置。' },
		],
	},
];
assert.ok(!scenarioFilter || samples.some(({ acceptance }) => acceptance.some(({ scenario }) => scenario === scenarioFilter)),
	'The optional scenario must be appearance, marked, or unmarked.');

const model = 'gpt-5.6-luna';
const ffmpeg = fileURLToPath(new URL('../../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/ffmpeg', import.meta.url));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const evidence = {
	fixture: '两张供应商公开实物照片各制成八帧每秒的静止短片，保持原照片内容。项目原剪刀规格为 420J2。',
	provider: 'codex',
	model,
	samples: [],
};
const scratch = await mkdtemp(join(tmpdir(), 'n4-grade-proof-'));
const home = join(scratch, 'library');
process.env.OPENCUT_AD_HOME = home;
process.env.OPENFILM_AD_LUNA_TRANSPORT = 'codex';
process.env.OPENCUT_AD_CODEX_MEDIA_MODEL = model;
const projectId = 'public-product-grade-proof';
let handle;

async function post(parts, body, ticket, params = {}) {
	const url = new URL('http://localhost/api/ad-library/' + parts.join('/'));
	for (const [name, value] of Object.entries({ projectId, ...params })) url.searchParams.set(name, value);
	const headers = { host: 'localhost' };
	if (ticket) headers['x-opencut-ai-operation'] = ticket.token;
	if (!Buffer.isBuffer(body)) {
		headers['content-type'] = 'application/json';
		body = JSON.stringify(body);
	}
	const response = await handle(new Request(url, { method: 'POST', headers, body }), parts);
	const value = await response.json();
	assert.equal(response.status, 200, JSON.stringify(value));
	return value;
}
const command = (name, body, ticket) => post(['command', name], body, ticket);
const newTicket = () => beginAiOperation(new Request('http://localhost/api/ai-settings'), randomUUID());

try {
	await initializeHome(home, scratch, false);
	({ handle } = await import('../ad-library/local-library.mjs'));
	const settings = await updateAiSettings({ provider: 'codex' }, AbortSignal.timeout(30_000));
	evidence.configurationRevision = settings.revision;
	for (const [index, sample] of samples.entries()) {
		const cases = sample.acceptance.filter(({ scenario }) => !scenarioFilter || scenario === scenarioFilter);
		if (!cases.length) continue;
		const input = join(sourceFolder, sample.file);
		const photo = await readFile(input);
		const video = join(scratch, 'sample-' + index + '.mp4');
		execFileSync(ffmpeg, [
			'-v', 'error', '-loop', '1', '-framerate', '8', '-i', input, '-t', '3',
			'-an', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', video,
		]);
		const bytes = await readFile(video);
		const result = {
			name: sample.name,
			page: sample.page,
			photo: sample.photo,
			sourceSha256: digest(photo),
			testClipSha256: digest(bytes),
			declaredGrade: 'SUS304',
			queries: [],
		};
		evidence.samples.push(result);
		const product = await command('saveProduct', { name: sample.name, sellingPoints: '供应商规格所载材质：SUS304。' });
		const sku = await command('saveSku', { productId: product.productId, name: '供应商标明 SUS304 的规格' });
		const asset = await post(['upload'], bytes, undefined, { name: 'sample-' + index + '.mp4', uploadCategory: '产品展示' });
		const init = await command('bindAsset', {
			assetId: asset.assetId, skuId: sku.skuId, expectedBindingRevision: asset.bindingRevision, requestId: randomUUID(),
		}, await newTicket());
		let processed;
		for (let tries = 0; tries < 360; tries++) {
			processed = await command('getAsset', { assetId: asset.assetId });
			if (['completed', 'failed'].includes(processed.status)) break;
			await delay(500);
		}
		result.index = { jobRef: init.jobRef, status: processed.status, index: processed.indexSegments };
		assert.equal(processed.status, 'completed', JSON.stringify(result.index));
		for (const { scenario, visual } of cases) {
			const request = {
				taskId: 'material-proof', shotId: scenario, targetSkuId: sku.skuId, queryId: randomUUID(), criteriaRevision: 1,
				selection: { subtitle: '看看' + sample.name, visual, durationSec: 2, tagRequirements: [], subject: sample.name },
			};
			try {
				const reply = await command('select_shot', request, await newTicket());
				result.queries.push({ scenario, request, reply });
			} catch (error) {
				result.queries.push({ scenario, request, error: error.message });
			}
		}
		await writeFile(destination, JSON.stringify(evidence, null, 2) + '\n');
	}
} finally {
	try {
		await writeFile(destination, JSON.stringify(evidence, null, 2) + '\n');
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}
