// Only FFmpeg-generated pixels and a fictional catalog enter these two external model calls.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeHome } from '../../ad-library/seed.mjs';
import { beginAiOperation, updateAiSettings } from '../../ad-runtime/ai-settings.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'n1-synthetic-providers-'));
const home = join(scratch, 'library');
process.env.OPENCUT_AD_HOME = home;
process.env.OPENCUT_AD_FIXTURE = scratch;
process.env.OPENFILM_HOME = scratch;
process.env.OPENFILM_AD_LUNA_TRANSPORT = 'codex';
process.env.OPENCUT_AD_CODEX_MEDIA_MODEL = 'gpt-5.6-luna';
await initializeHome(home, scratch, false);
const { handle } = await import('../../ad-library/local-library.mjs');
const ffmpeg = fileURLToPath(
	new URL('../../../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/ffmpeg', import.meta.url)
);
const out = new URL('../../../docs/v3.1/evidence/n1/synthetic-providers.json', import.meta.url);
const log = { fixture: '由 FFmpeg 生成 2 秒浅灰底白色纸卡，中央有红色方形。商品和规格均为虚构。', calls: [] };
const project = 'generated-card-test';
const root = 'http://localhost/api/ad-library/';
async function post(parts, params, body, ticket) {
	const headers = { host: 'localhost' };
	if (ticket) headers['x-opencut-ai-operation'] = ticket.token;
	if (!Buffer.isBuffer(body)) {
		headers['content-type'] = 'application/json';
		body = JSON.stringify(body);
	}
	const url = new URL(parts.join('/'), root);
	for (const [key, value] of Object.entries({ projectId: project, ...params }))
		url.searchParams.set(key, value);
	const res = await handle(new Request(url, { method: 'POST', headers, body }), parts);
	const value = await res.json();
	assert.equal(res.status, 200, value.error);
	return value;
}
const command = (name, body, ticket) => post(['command', name], {}, body, ticket);
try {
	const video = join(scratch, 'generated.mp4');
	execFileSync(ffmpeg, [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=c=gray:s=240x160:r=8:d=2',
		'-vf',
		'drawbox=x=30:y=15:w=180:h=130:color=white:t=fill,drawbox=x=90:y=50:w=60:h=60:color=red:t=fill',
		'-an',
		'-pix_fmt',
		'yuv420p',
		'-c:v',
		'libx264',
		video,
	]);
	const bytes = await readFile(video);
	log.sha256 = createHash('sha256').update(bytes).digest('hex');
	const product = await command('saveProduct', {
		name: '虚构几何色卡',
		sellingPoints: '白色纸卡中央绘有红色方形',
	});
	const sku = await command('saveSku', { productId: product.productId, name: '演示方块版' });
	const accepted = [];
	for (const provider of ['codex', 'deepseek']) {
		const settings = await updateAiSettings({ provider }, AbortSignal.timeout(30_000));
		const ticket = await beginAiOperation(new Request('http://localhost/api/ai-settings'), randomUUID());
		assert.equal(ticket.provider, provider);
		assert.equal(ticket.revision, settings.revision);
		const asset = await post(
			['upload'],
			{ name: provider + '-generated.mp4', uploadCategory: '产品展示' },
			bytes
		);
		const job = await command(
			'bindAsset',
			{
				assetId: asset.assetId,
				skuId: sku.skuId,
				expectedBindingRevision: asset.bindingRevision,
				requestId: randomUUID(),
			},
			ticket
		);
		accepted.push({ provider, assetId: asset.assetId, runId: job.jobRef, revision: ticket.revision });
	}
	const db = new DatabaseSync(join(home, 'ad.sqlite'), { readOnly: true });
	try {
		for (const { provider, assetId, revision, runId } of accepted) {
			let asset;
			for (let tries = 0; tries < 480; tries++) {
				asset = await command('getAsset', { assetId });
				if (['completed', 'failed'].includes(asset.status)) break;
				await delay(500);
			}
			const run = db
				.prepare('SELECT context,status,attempts,errorCode,error FROM ad_run WHERE runId=?')
				.get(runId);
			const { profile, rule, source } = JSON.parse(run.context);
			assert.equal(profile.aiRevision, revision);
			assert.equal(profile.providerRef, provider === 'codex' ? 'openai' : 'deepseek');
			assert.equal(source.contentHash, log.sha256);
			const frameTimes = db
				.prepare('SELECT atSec FROM ad_frame WHERE runId=? ORDER BY atSec')
				.all(runId)
				.map((r) => r.atSec);
			log.calls.push({
				provider,
				model: profile.modelId,
				transport: profile.transport,
				configurationRevision: revision,
				runId,
				ruleId: rule.ruleId,
				skillRevision: rule.input.skillRevision,
				status: run.status,
				attempts: run.attempts,
				publishedRunId: asset.publishedRunId,
				error: run.error,
				errorCode: run.errorCode,
				frameTimes,
				description: asset.description,
				tags: asset.tags,
				index: asset.indexSegments,
			});
		}
	} finally {
		db.close();
	}
	assert.ok(
		log.calls.every(
			(c) => c.status === 'completed' && c.publishedRunId === c.runId && c.frameTimes.length > 0
		),
		'A synthetic provider run did not publish; see receipts.'
	);
} finally {
	await writeFile(out, JSON.stringify(log, null, 2) + '\n');
	await rm(scratch, { recursive: true, force: true });
}
