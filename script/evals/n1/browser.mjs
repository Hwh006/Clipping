// Real local footage, deterministic model responses; the browser never calls an AI service.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeHome } from '../../ad-library/seed.mjs';
import { loadVideoPreprocessingRules } from '../../ad-library/video-preprocessing/load-rules.mjs';
import { openCatalog } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs';
import { createMediaService } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs';
import { videoFrames } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs';

const historicalLibrary = process.env.N1_HISTORICAL_ROOT;
if (!process.env.N1_MEDIA_DIR && !historicalLibrary)
	throw Error('Set N1_MEDIA_DIR to isolated review samples or N1_HISTORICAL_ROOT to a backed-up library.');
const origin = process.env.OPENCUT_AD_ORIGIN || 'http://127.0.0.1:3111';
const toolkit = new URL('../../../../OpenFilm-Ads/packages/openfilm/', import.meta.url);
const output = fileURLToPath(new URL('../../../docs/v3.1/evidence/n1/', import.meta.url));
const { chromium } = createRequire(new URL('package.json', toolkit))('playwright-core');
const scratch = await mkdtemp(join(tmpdir(), 'classic-n1-browser-'));
const home = join(scratch, 'library');
process.env.OPENCUT_AD_HOME = home;
process.env.PATH = fileURLToPath(new URL('.dev/tools/bin', toolkit)) + ':' + process.env.PATH;
let { projectId } = await initializeHome(home, scratch, false);
let oldAsset;
if (historicalLibrary) {
	const oldDb = new DatabaseSync(join(historicalLibrary, 'db', 'ad.sqlite'), { readOnly: true });
	try {
		oldAsset = oldDb
			.prepare(
				'SELECT assetId, projectId, filename, mediaRef, uploadCategory, publishedRunId FROM ad_asset WHERE filename=? AND uploadCategory IS NULL AND publishedRunId IS NOT NULL'
			)
			.get('IMG_1886.MP4');
		assert.ok(oldAsset);
		await backup(oldDb, join(home, 'ad.sqlite'));
	} finally {
		oldDb.close();
	}
	projectId = oldAsset.projectId;
	await writeFile(join(home, 'library.json'), JSON.stringify({ projectId }));
	const dest = join(home, 'media', oldAsset.mediaRef);
	await mkdir(dirname(dest), { recursive: true });
	await copyFile(join(historicalLibrary, 'originals', oldAsset.assetId, oldAsset.filename), dest);
}
const project = { id: projectId, path: join(home, 'media') };
const catalog = openCatalog(home);
const profiles = { providerRef: 'openai', modelId: 'gpt-5.6-luna', acceptedMediaTypes: ['video'] };
const samples = [
	{
		name: 'IMG_5647.MP4',
		label: 'demo',
		category: '操作演示',
		cut: 8.005,
		texts: ['剪刀靠近鸡身，第二次定位。', '剪口扩大，鸡身翻开。'],
		tags: [
			'展示对象/整鸡',
			'景别/近景',
			'拍摄方位/正面俯拍',
			'操作阶段/剪鸡',
			'场所/桌面',
			'内容类别/操作呈现/剪鸡',
		],
	},
	{
		name: 'IMG_3394 (2).MP4',
		label: 'display',
		category: '产品展示',
		cut: 2.501667,
		texts: ['手持一件黄色剪刀的包装盒。', '绿色、紫色、黄色剪刀盒并列陈列。'],
		tags: ['展示对象/包装剪刀', '拍摄方位/正面', '俯仰/俯拍', '内容类别/展示呈现/摆拍'],
	},
	{
		name: 'IMG_1886.MP4',
		label: 'storage-demo',
		category: '操作演示',
		cut: 4.031667,
		texts: ['从收纳位置拿下紫剪，中间位置空出。', '紫剪挂回后松手，保持并列。'],
		tags: ['展示对象/厨房剪', '拍摄方位/右前方俯拍', '操作阶段/取下挂回', '内容类别/操作呈现/取放'],
	},
];
const media = createMediaService(catalog, {
	preprocessingSkill: loadVideoPreprocessingRules,
	outputKind: 'clip_index',
	analyze: async ({ asset, file, signal, retainFrames }) => {
		const { texts, tags, cut, category } = samples.find((sample) => sample.name === asset.filename);
		const frames = await videoFrames(file, 0, asset.durationSec, signal);
		await retainFrames(frames);
		return {
			timeBase: 'source_seconds',
			description: texts.join(''),
			tags,
			segments: texts.map((description, i) => ({
				fromSec: i ? cut : 0,
				toSec: i ? asset.durationSec : cut,
				description,
				usability: 'usable',
				reason: null,
				displayCount: category === '操作演示' ? null : i ? 'multiple' : 'single',
			})),
		};
	},
});
let browser;
try {
	const rows = [];
	if (oldAsset) {
		const current = await media.execute(project, 'getAsset', { assetId: oldAsset.assetId });
		assert.equal(current.publishedRunId, oldAsset.publishedRunId);
		assert.equal(current.uploadCategory, null);
		rows.push(current);
	} else {
		const product = catalog.saveProduct({ name: '厨房剪刀', sellingPoints: '剪鸡、外观陈列' });
		const sku = catalog.saveSku({ name: '实拍样本规格', productId: product.productId });
		await media.execute(project, 'saveMediaProfile', profiles);
		for (const { name: filename, category } of samples) {
			const mediaRef = 'assets/' + filename;
			await copyFile(join(process.env.N1_MEDIA_DIR, filename), join(project.path, mediaRef));
			let asset = await media.execute(project, 'registerAsset', {
				mediaRef,
				uploadCategory: category,
			});
			assert.equal(asset.latestRunId, null);
			await media.execute(project, 'bindAsset', {
				assetId: asset.assetId,
				skuId: sku.skuId,
				expectedBindingRevision: 0,
				requestId: 'bind-' + filename,
			});
			for (let n = 0; n < 400; n++) {
				asset = await media.execute(project, 'getAsset', { assetId: asset.assetId });
				if (asset.status === 'completed' || asset.status === 'failed') break;
				await delay(100);
			}
			assert.equal(asset.status, 'completed', asset.error);
			rows.push(asset);
		}
	}
	const { handle } = await import('../../ad-library/local-library.mjs');
	browser = await chromium.launch({ channel: 'chrome', headless: true });
	const page = await browser.newPage({
		viewport: { width: 1500, height: 1000 },
		recordVideo: { dir: scratch, size: { width: 1200, height: 800 } },
	});
	const recording = page.video();
	await page.route('**/api/ad-library/**', async (route) => {
		const req = route.request(),
			url = new URL(req.url());
		const res = await handle(
			new Request(url, {
				method: req.method(),
				headers: { ...req.headers(), host: url.host },
				body: req.postDataBuffer() || undefined,
			}),
			url.pathname.slice('/api/ad-library/'.length).split('/')
		);
		await route.fulfill({
			status: res.status,
			headers: Object.fromEntries(res.headers),
			body: Buffer.from(await res.arrayBuffer()),
		});
	});
	await page.addInitScript(() => {
		localStorage.setItem('hasSeenOnboarding', 'true');
		localStorage.setItem('opencut-storage-persist-dismissed', 'true');
	});
	page.setDefaultTimeout(45000);
	await page.goto(origin + '/projects', { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: '创建第一个项目' }).click();
	await page.getByRole('button', { name: '媒体', exact: true }).click();
	const detail = page.getByRole('region', { name: '素材详情' });
	const results = [];
	for (const [i, asset] of rows.entries()) {
		await page.getByRole('option', { name: asset.filename, exact: true }).click();
		const fields = detail.locator(':scope > dl');
		await fields.getByText(asset.uploadCategory || '未分类', { exact: true }).waitFor();
		if (asset.description) await fields.getByText(asset.description, { exact: true }).waitFor();
		await detail.screenshot({
			path: join(output, (oldAsset ? 'historical' : samples[i].label) + '.png'),
		});
		const result = {
			filename: asset.filename,
			fields: await fields.innerText(),
			sourceDurationSec: asset.durationSec,
		};
		if (oldAsset) {
			result.originalDatabaseRow = oldAsset;
			await detail.getByRole('button', { name: '预览原片' }).click();
			const player = page.getByRole('dialog').locator('video');
			await player.waitFor();
			await player.evaluate(async (video) => {
				await video.play();
			});
			await page.waitForFunction(() => {
				const v = document.querySelector('[role=dialog] video');
				return v && v.currentTime > 0.1 && v.videoWidth > 0;
			});
			result.played = await player.evaluate((v) => ({
				currentTime: v.currentTime,
				width: v.videoWidth,
				height: v.videoHeight,
			}));
			await player.evaluate((v) => v.pause());
			await page.screenshot({ path: join(output, 'historical-player.png') });
		} else {
			const { rule, source } = JSON.parse(
				catalog.db.prepare('SELECT context FROM ad_run WHERE runId=?').get(asset.publishedRunId).context
			);
			result.frozen = {
				ruleId: rule.ruleId,
				skillRevision: rule.input.skillRevision,
				category: source.uploadCategory,
				contentHash: source.contentHash,
			};
			assert.equal(result.frozen.category, samples[i].category);
			if (i === 2) await fields.getByText('右前方俯拍').waitFor();
			if (i === 1) {
				await detail.getByText('多个产品同时展示').waitFor();
				await detail.getByText('单个产品展示').waitFor();
				assert.equal(await fields.getByText('正面俯拍').count(), 0);
			}
			if (i === 0) await fields.getByText('正面俯拍').waitFor();
			const seg = asset.indexSegments[1];
			await detail
				.getByRole('button', { name: seg.fromSec.toFixed(2) + '–' + seg.toSec.toFixed(2) + ' 秒' })
				.click();
			const player = page.getByRole('dialog').locator('video');
			await player.waitFor();
			await page.waitForFunction((t) => {
				const v = document.querySelector('[role=dialog] video');
				return v && v.readyState >= 2 && v.currentTime >= t - 0.08;
			}, seg.fromSec);
			result.played = await player.evaluate((v) => ({
				currentTime: v.currentTime,
				width: v.videoWidth,
				height: v.videoHeight,
			}));
			assert.ok(result.played.currentTime < seg.toSec && result.played.width > 0);
			await player.evaluate((v) => v.pause());
			await page.screenshot({ path: join(output, samples[i].label + '-player.png') });
			await page.keyboard.press('Escape');
		}
		results.push(result);
	}
	await page.close();
	await recording.saveAs(join(output, oldAsset ? 'historical-replay.webm' : 'detail-review.webm'));
	await writeFile(
		join(output, oldAsset ? 'historical.json' : 'browser.json'),
		JSON.stringify(results, null, 2) + '\n'
	);
} finally {
	await browser?.close();
	await media.close();
	catalog.close();
	await rm(scratch, { recursive: true, force: true });
}
