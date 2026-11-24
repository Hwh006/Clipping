// Chrome uses the real editor. The API adapter uses a fresh library and a deterministic local-only vision provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeHome } from '../ad-library/seed.mjs';
import { verifyShotEdits } from './v31-shot-edits.mjs';

const origin = process.env.OPENCUT_AD_ORIGIN || 'http://127.0.0.1:3111';
if (new URL(origin).hostname !== '127.0.0.1' || !process.env.N1_MEDIA_DIR)
	throw Error('This check requires an isolated local editor and reviewed source copies.');
const root = fileURLToPath(new URL('../../', import.meta.url));
const toolkit = new URL('../../../OpenFilm-Ads/packages/openfilm/', import.meta.url);
const output = join(root, 'docs/v3.1/evidence/T24');
const scratch = await mkdtemp(join(tmpdir(), 'opencut-v31-workbench-'));
const home = join(scratch, 'library');
const { chromium } = createRequire(new URL('package.json', toolkit))('playwright-core');
const bin = fileURLToPath(new URL('.dev/tools/bin/', toolkit));
const mockUrl = 'http://127.0.0.1:1';
Object.assign(process.env, {
	OPENCUT_AD_HOME: home,
	OPENCUT_AD_FIXTURE: scratch,
	OPENFILM_HOME: scratch,
	OPENFILM_OPENAI_URL: mockUrl,
	OPENFILM_AD_LUNA_TRANSPORT: 'api',
	OPENAI_API_KEY: 'local-fixture',
	PATH: bin + ':' + process.env.PATH,
});
await initializeHome(home, scratch, false);
await mkdir(output, { recursive: true });
const { handle } = await import('../ad-library/local-library.mjs');
const { readAiSettings, beginAiOperation } = await import('../ad-runtime/ai-settings.mjs');
const trace = { model: 'in-process fixed responses', N1: [], N4: [], chat: [], stages: [], pageErrors: [] };
const sources = [
	{
		name: 'IMG_5647.MP4',
		category: '操作演示',
		cut: 8.005,
		description: '厨房剪在整鸡上剪出不断扩大的切口，鸡身翻开。',
		tags: ['展示对象/厨房剪', '展示对象/整鸡', '操作阶段/剪鸡', '内容类别/操作呈现/剪鸡'],
		texts: ['固定整鸡并定位刀尖。', '剪切后鸡身翻开。'],
	},
	{
		name: 'IMG_1886.MP4',
		category: '产品展示',
		cut: 5.508333,
		description: '三把厨房剪在金属表面并列陈列，紫剪可以取放。',
		tags: ['展示对象/厨房剪', '状态/并列悬挂', '内容类别/展示呈现/摆拍'],
		texts: ['三把剪刀并列，紫色剪刀取下后挂回。', '三把剪刀并列悬挂。'],
	},
];
globalThis.fetch = async (url, init) => {
	assert.equal(String(url), mockUrl + '/v1/responses', 'Unexpected destination');
	const body = JSON.parse(init.body),
		parts = body.input[0].content,
		payload = JSON.parse(parts[0].text);
	const frameCount = parts.filter((p) => p.type === 'input_image').length;
	let value;
	if (body.text.format.name === 'ad_footage_analysis') {
		assert.equal(frameCount, payload.frameTimesSec.length);
		const sample = sources.find((s) => s.category === payload.rule.input.uploadCategory);
		value = {
			timeBase: 'source_seconds',
			description: sample.description,
			tags: sample.tags,
			segments: sample.texts.map((description, i) => ({
				fromSec: i ? sample.cut : 0,
				toSec: i ? payload.durationSec : sample.cut,
				description,
				reason: null,
				usability: 'usable',
				displayCount: sample.category === '产品展示' ? 'multiple' : null,
			})),
		};
		trace.N1.push({
			name: sample.name,
			frameCount,
			ruleId: payload.rule.ruleId,
			uploadCategory: payload.rule.input.uploadCategory,
			returnedTags: value.tags,
		});
	} else {
		assert.equal(body.text.format.name, 'shot_selection_step');
		const demo = /整鸡|鸡身|剪鸡/.test(payload.shot.subtitle);
		const sample = sources[demo ? 0 : 1],
			asset = payload.candidates.find((c) => c.sourceName === sample.name);
		assert.ok(asset);
		const common = { assetId: asset.assetId, supplement: false, reason: sample.texts[1] };
		if (frameCount === 0)
			value = {
				...common,
				action: 'get_frames',
				times: demo ? [8.005, 12.508333] : [5.508333, 6.013333],
				fromSec: null,
				toSec: null,
				evidenceIds: [],
			};
		else
			value = {
				...common,
				action: 'select',
				times: [],
				fromSec: payload.images[0].frameAtSec,
				toSec: demo ? 15.51 : 6.516667,
				evidenceIds: [payload.images[0].id, payload.images.at(-1).id],
			};
		trace.N4.push({
			shot: payload.shot.id,
			asset: asset.sourceName,
			frameCount,
			action: value.action,
			range: [value.fromSec, value.toSec],
		});
	}
	return Response.json({
		status: 'completed',
		output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
	});
};
const routeLib = async (request) => {
	const url = new URL(request.url);
	request.headers.set('host', url.host);
	const response = await handle(request, url.pathname.slice('/api/ad-library/'.length).split('/'));
	return response;
};
const readStore = (page, db, table) =>
	page.evaluate(
		async ({ db, table }) =>
			new Promise((resolve, reject) => {
				const open = indexedDB.open(db);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const conn = open.result;
					const req = conn.transaction(table).objectStore(table).getAll();
					req.onsuccess = () => {
						conn.close();
						resolve(req.result);
					};
					req.onerror = () => reject(req.error);
				};
			}),
		{ db, table }
	);
let browser, page;
try {
	browser = await chromium.launch({ channel: 'chrome', headless: true });
	page = await browser.newPage({ viewport: { width: 1500, height: 980 } });
	page.setDefaultTimeout(22000);
	page.on('pageerror', (e) => trace.pageErrors.push(e.message));
	await page.route('**/*', async (route) => {
		const req = route.request(),
			url = new URL(req.url());
		if (url.origin !== origin && !['blob:', 'data:'].includes(url.protocol)) return route.abort();
		if (
			url.pathname === '/api/ad-script' &&
			req.method() === 'POST' &&
			req.postDataJSON().action === 'tag_conflicts'
		) {
			const { shots } = req.postDataJSON();
			assert.ok(shots.length && shots.every((shot) => !shot.subtitle.includes('不要展示')));
			trace.stages.push({ stage: 'mock-caption-tag-review', shots });
			return route.fulfill({ json: { conflicts: [] } });
		}
		if (url.pathname.startsWith('/api/ad-script') || url.pathname.startsWith('/api/ad-runtime/turn'))
			return route.fulfill({ status: 422, json: { error: '本次模拟验收仅启用本地对话。' } });
		if (url.pathname !== '/api/ai-settings' && !url.pathname.startsWith('/api/ad-library/'))
			return route.continue();
		const request = new Request(url, {
			method: req.method(),
			headers: { ...req.headers(), host: url.host },
			body: req.postDataBuffer() || undefined,
		});
		if (url.pathname === '/api/ai-settings') {
			if (request.method === 'GET') return route.fulfill({ json: await readAiSettings() });
			const body = await request.json();
			assert.equal(body.action, 'operation');
			return route.fulfill({ json: await beginAiOperation(request, body.operationId) });
		}
		const res = await routeLib(request);
		if (res.status >= 400 && req.method() === 'POST')
			console.error(req.url(), res.status, await res.clone().text());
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
	await page.goto(origin + '/projects', { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: '创建第一个项目' }).click();
	await page.waitForURL('**/editor/**');
	const id = new URL(page.url()).pathname.split('/').at(-1);
	trace.projectId = id;
	const command = async (name, body) => {
		const res = await routeLib(
			new Request(origin + '/api/ad-library/command/' + name + '?projectId=' + id, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})
		);
		assert.equal(res.status, 200, await res.clone().text());
		return res.json();
	};
	assert.equal((await command('listAssets', {})).assets.length, 0);
	const product = await command('saveProduct', { name: '厨房剪刀', sellingPoints: '剪鸡、并列收纳' });
	const sku = await command('saveSku', { productId: product.productId, name: '磁吸款' });
	await command('saveMediaProfile', {
		providerRef: 'openai',
		modelId: 'gpt-5.6-luna',
		acceptedMediaTypes: ['video'],
	});
	await page.getByRole('button', { name: '媒体', exact: true }).click();
	for (const sample of sources) {
		await page.getByRole('button', { name: '更多媒体操作' }).click();
		const [chooser] = await Promise.all([
			page.waitForEvent('filechooser'),
			page.getByRole('menuitem', { name: '上传' + sample.category }).click(),
		]);
		await chooser.setFiles(join(process.env.N1_MEDIA_DIR, sample.name));
		const importDialog = page.getByRole('dialog', { name: '导入媒体' });
		const uploaded = page.waitForResponse(
			(r) => r.url().includes('/api/ad-library/upload?') && r.request().method() === 'POST'
		);
		await importDialog.getByRole('button', { name: '导入媒体' }).click();
		const apiUpload = await uploaded;
		assert.equal(apiUpload.status(), 200);
		let asset = (await command('listAssets', {})).assets.find((a) => a.filename === sample.name);
		assert.ok(asset, 'Uploaded original is visible in the isolated library');
		assert.equal(asset.latestRunId, null);
		await importDialog.waitFor({ state: 'hidden' });
		await page
			.getByRole('listbox', { name: '素材', exact: true })
			.getByRole('option', { name: sample.name, exact: true })
			.first()
			.click();
		const details = page.getByRole('region', { name: '素材详情' });
		await details.getByLabel('绑定规格').selectOption(sku.skuId);
		await details.getByRole('button', { name: '绑定并解析' }).click();
		for (let n = 0; n < 400; n++) {
			asset = await command('getAsset', { assetId: asset.assetId });
			if (['failed', 'completed'].includes(asset.status)) break;
			await delay(100);
		}
		assert.equal(asset.status, 'completed', asset.error);
		await details.getByText(sample.description, { exact: true }).waitFor();
		if (sample.category === '产品展示') {
			await details.getByText('摆拍', { exact: true }).waitFor();
			await details.screenshot({ path: join(output, 'storage-display.png') });
		}
		await details.getByRole('button', { name: '关闭素材详情' }).click();
		trace.stages.push({
			stage: 'upload-bind-publish',
			name: asset.filename,
			assetId: asset.assetId,
			runId: asset.publishedRunId,
		});
	}
	await page.reload();
	await page.getByLabel('AI 服务', { exact: true }).selectOption('local');
	async function send(text) {
		const entry = page.getByLabel('给剪辑 Agent 发消息');
		const count = await page.locator('[data-role="assistant"]').count();
		await entry.fill(text);
		await entry.press('Enter');
		await page.waitForFunction(
			(n) => {
				const els = [...document.querySelectorAll('[data-role="assistant"]')];
				return els.length > n && ['done', 'error'].includes(els.at(-1)?.getAttribute('data-state'));
			},
			count,
			{ timeout: 65000 }
		);
		const answer = await page.locator('[data-role="assistant"]').last().innerText();
		trace.chat.push({ text, answer });
		console.log(answer);
	}
	const manuscript = '整鸡剪开给你看\n\n三把剪刀并列挂好';
	await send('请为厨房剪刀磁吸款制作广告视频，沿用原文。\n文案是：\n' + manuscript);
	if (!(await page.getByRole('button', { name: /查看分镜脚本/ }).count()))
		await send('侧重使用演示，直接采用上述原文，保留原字原行。');
	const card = page.getByRole('button', { name: /查看分镜脚本/ }).last();
	await card.click();
	const board = page.getByRole('dialog', { name: /分镜脚本/ });
	await board.waitFor();
	let task = (await readStore(page, 'opencut-ad-storyboards', 'tasks'))[0];
	const initialEstimate = task.shots[0].duration;
	assert.deepEqual(
		task.shots.map((s) => s.subtitle),
		['整鸡剪开给你看', '三把剪刀并列挂好']
	);
	assert.equal(task.shots.filter((s) => s.chosenRange).length, 2, JSON.stringify(task.failures));
	assert.equal(task.adoptedCopy.text, manuscript);
	assert.equal(await board.getByRole('columnheader', { name: '画面描述' }).count(), 0);
	await board.screenshot({ path: join(output, 'draft.png') });
	trace.stages.push({
		stage: 'original-script-and-saved-selection',
		task: task.id,
		shots: task.shots.map((s) => ({
			id: s.id,
			text: s.subtitle,
			estimate: s.duration,
			range: s.chosenRange,
		})),
	});
	await board.getByRole('button', { name: '查看片段' }).nth(1).click();
	const second = page.locator('.ad-inspector[role=dialog]');
	await page.waitForFunction((t) => {
		const v = document.querySelector('video[aria-label^="原片预览"]');
		return v && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - t) < 0.1;
	}, task.shots[1].chosenRange.sourceIn);
	const secondVideo = second.locator('video').first();
	await secondVideo.evaluate((v) => v.play());
	await delay(180);
	await secondVideo.evaluate((v) => v.pause());
	trace.stages.push({
		stage: 'second-shot-preview',
		sourceTime: await secondVideo.evaluate((v) => v.currentTime),
	});
	await second.screenshot({ path: join(output, 'display-preview.png') });
	await second.getByRole('button', { name: '关闭', exact: true }).click();
	await second.waitFor({ state: 'hidden' });
	if (!(await board.isVisible())) await card.click();
	await board.getByRole('button', { name: '查看片段' }).first().click();
	const inspector = page.locator('.ad-inspector[role=dialog]');
	const player = inspector.locator('video').first();
	await player.waitFor();
	await page.waitForFunction(() => {
		const v = document.querySelector('video[aria-label^="原片预览"]');
		return v && !v.seeking && v.readyState >= 2 && v.currentTime > 8;
	});
	await player.evaluate((v) => v.play());
	await delay(350);
	assert.ok(await player.evaluate((v) => v.videoWidth > 0));
	await player.evaluate((v) => v.pause());
	const out = inspector.getByRole('slider', { name: '出点' });
	await out.focus();
	await out.press('ArrowLeft');
	const trimmedTo = Number(await out.inputValue());
	await inspector.getByRole('button', { name: '保存选段' }).click();
	await inspector.waitFor({ state: 'hidden' });
	trace.stages.push({ stage: 'manual-preview-boundary', trimmedTo });
	const reopen = new URL(page.url());
	reopen.searchParams.set('storyboard', task.id);
	await page.goto(reopen.href, { waitUntil: 'domcontentloaded' });
	await board.waitFor();
	await board.getByRole('button', { name: '查看片段' }).first().click();
	assert.equal(Number(await inspector.getByRole('slider', { name: '出点' }).inputValue()), trimmedTo);
	await page.waitForFunction((t) => {
		const v = document.querySelector('video[aria-label^="原片预览"]');
		return v && v.readyState >= 2 && !v.seeking && v.currentTime >= t - 0.001;
	}, task.shots[0].chosenRange.sourceIn);
	await player.evaluate((v, t) => {
		v.currentTime = t - 0.15;
	}, trimmedTo);
	await player.evaluate((v) => v.play());
	await page.waitForFunction((t) => {
		const v = document.querySelector('video[aria-label^="原片预览"]');
		return v && v.paused && Math.abs(v.currentTime - t) < 0.1;
	}, trimmedTo);
	trace.stages.push({
		stage: 'manual-end-after-refresh',
		sourceOut: trimmedTo,
		player: await player.evaluate((v) => ({ currentTime: v.currentTime, paused: v.paused })),
	});
	await inspector.screenshot({ path: join(output, 'manual-end-after-refresh.png') });
	await inspector.getByRole('button', { name: '关闭', exact: true }).click();
	await board.getByRole('button', { name: '生成', exact: true }).click();
	await board.waitFor({ state: 'hidden', timeout: 60000 });
	task = (await readStore(page, 'opencut-ad-storyboards', 'tasks'))[0];
	assert.ok(task.receipt?.shots?.length === 2);
	const [first, secondReceipt] = task.receipt.shots.map((s) => s.segments[0]);
	assert.equal(first.sourceIn, 8.005);
	assert.equal(first.sourceOut, trimmedTo);
	assert.equal(secondReceipt.start, first.duration);
	assert.ok(first.duration > initialEstimate);
	assert.equal(first.duration, task.shots[0].duration);
	trace.stages.push({ stage: 'timeline-generation', receipt: task.receipt });
	await page.screenshot({ path: join(output, 'timeline.png') });
	const v1 = page.getByRole('button', { name: '查看分镜脚本 V1' });
	await v1.click();
	await board.getByRole('button', { name: '以此版本编辑' }).click();
	assert.equal(await board.getByRole('button', { name: /删除第 [12] 镜/ }).count(), 2);
	assert.equal(await board.getByRole('columnheader', { name: /候选视频/ }).count(), 0);
	await board.screenshot({ path: join(output, 'edit.png') });
	const secondRow = board.locator('tbody tr').nth(1);
	if (!(await secondRow.getByRole('button', { name: '删除标签 并列悬挂' }).count())) {
		await secondRow.getByRole('button', { name: '添加标签' }).click();
		const picker = page.getByRole('dialog', { name: '添加标签' });
		await picker.getByRole('checkbox', { name: /并列悬挂/ }).check();
		await picker.getByRole('button', { name: '添加所选标签' }).click();
	}
	await board.getByLabel('第 2 镜字幕').fill('不要展示并列悬挂');
	const beforeConflict = trace.N4.length;
	await board.getByRole('button', { name: '保存', exact: true }).click();
	await board.getByText('分镜脚本 · 未生成新版本', { exact: true }).waitFor();
	await secondRow.getByText(/异常标签.*并列悬挂/).waitFor();
	const conflicted = (await readStore(page, 'opencut-ad-storyboards', 'tasks'))[0];
	assert.ok(conflicted.shots[1].tagConflicts.some((c) => c.tag === '状态/并列悬挂'));
	assert.equal(conflicted.shots[1].chosenRange, undefined);
	assert.equal(conflicted.shots[0].chosenRange.sourceOut, trimmedTo);
	assert.equal(trace.N4.length, beforeConflict);
	await board.screenshot({ path: join(output, 'tag-conflict.png') });
	trace.stages.push({
		stage: 'saved-tag-conflict',
		shot: conflicted.shots[1].id,
		revision: conflicted.revision,
		conflict: conflicted.shots[1].tagConflicts,
		n4Calls: 0,
	});
	await board.getByLabel('第 2 镜字幕').fill('三把厨房剪并列挂好');
	const countBefore = trace.N4.length;
	await board.getByRole('button', { name: '保存', exact: true }).click();
	await board.getByText('分镜脚本 · 未生成新版本', { exact: true }).waitFor();
	await board.getByRole('button', { name: '生成', exact: true }).waitFor();
	task = (await readStore(page, 'opencut-ad-storyboards', 'tasks'))[0];
	assert.equal(task.shots[1].subtitle, '三把厨房剪并列挂好');
	assert.equal(task.shots[1].tagConflicts?.length ?? 0, 0);
	assert.equal(task.versions.length, 1);
	await board.screenshot({ path: join(output, 'saved-draft.png') });
	assert.ok(
		trace.N4.length > countBefore && trace.N4.slice(countBefore).every((t) => t.shot === task.shots[1].id)
	);
	assert.equal(task.shots[0].chosenRange.sourceOut, trimmedTo);
	trace.stages.push({
		stage: 'single-shot-edit',
		task: task.id,
		revision: task.revision,
		editedShotId: task.shots[1].id,
		queryCalls: trace.N4.slice(countBefore),
	});
	await board.getByRole('button', { name: '生成', exact: true }).click();
	await board.waitFor({ state: 'hidden', timeout: 60000 });
	await page.getByRole('button', { name: '查看分镜脚本 V2' }).waitFor();
	await v1.click();
	await board.getByText('三把剪刀并列挂好', { exact: true }).first().waitFor();
	assert.equal(await board.getByText('三把厨房剪并列挂好', { exact: true }).count(), 0);
	await page.keyboard.press('Escape');
	const properties = async () => {
		const t = (await readStore(page, 'opencut-ad-storyboards', 'tasks'))[0];
		const project = (await readStore(page, 'video-editor-projects', 'projects')).find(
			(pr) => pr.metadata.id === id
		);
		const scene = project.scenes.find((s) => s.id === t.sceneId);
		return {
			version: t.versions.at(-1).number,
			scene: scene.id,
			adjustments: t.adjustments || [],
			elements: scene.tracks.main.elements
				.filter((e) => e.type === 'video')
				.map((e) => ({
					id: e.id,
					row: e.ad?.rowId,
					mediaId: e.mediaId,
					start: e.startTime,
					duration: e.duration,
					trimStart: e.trimStart,
					trimEnd: e.trimEnd,
					speed: e.retime?.rate ?? 1,
					scale: e.params['transform.scaleX'] ?? 1,
				})),
		};
	};
	const before = await properties();
	await send('第2镜倍速改为2倍');
	const faster = await properties();
	await send('第2镜尺寸改为80%');
	const scaled = await properties();
	await send('恢复第2镜倍速');
	const restored = await properties();
	const targetRow = task.shots[1].id;
	const changed = (state) => state.elements.find((e) => e.row === targetRow);
	assert.deepEqual(
		[before, faster, scaled, restored].map((s) => changed(s).speed),
		[1, 2, 2, 1]
	);
	assert.deepEqual(
		[before, faster, scaled, restored].map((s) => changed(s).scale),
		[1, 1, 0.8, 0.8]
	);
	assert.deepEqual(
		[before, faster, scaled, restored].map((s) => s.version),
		[2, 2, 2, 2]
	);
	trace.stages.push({ stage: 'versions-and-adjustment', before, faster, scaled, restored });
	await send('恢复到V1');
	await page.getByRole('button', { name: '查看分镜脚本 V3' }).waitFor();
	const versions = (await readStore(page, 'opencut-ad-storyboards', 'storyboardWrites')).filter(
		(row) => row.version
	);
	assert.deepEqual(versions.map((v) => v.version.number).sort(), [1, 2, 3]);
	function effects(v) {
		return {
			settings: v.settings,
			shots: (v.task.initial ?? v.task).shots.map((s) => ({
				id: s.id,
				text: s.subtitle,
				range: s.chosenRange,
			})),
			tracks: { ...v.scene.tracks, main: { ...v.scene.tracks.main, adGeneration: undefined } },
		};
	}
	assert.deepEqual(effects(versions[0]), effects(versions[2]));
	const cards = await page.getByRole('button', { name: /查看分镜脚本 V[123]/ }).allTextContents();
	for (const v of [1, 2, 3]) assert.equal(cards.filter((text) => text.includes('V' + v)).length, 1);
	trace.stages.push({
		stage: 'restored-version',
		versions: versions.map((v) => v.version),
		cards,
		fullRestoredEffectsHash: createHash('sha256')
			.update(JSON.stringify(effects(versions[2])))
			.digest('hex'),
	});
	await page.screenshot({ path: join(output, 'versions.png') });
	await page.getByRole('button', { name: '导出', exact: true }).click();
	const download = page.waitForEvent('download', { timeout: 180000 });
	await page.getByRole('button', { name: '确认版本并导出', exact: true }).click();
	const path = join(scratch, 'result.mp4');
	await (await download).saveAs(path);
	const probe = JSON.parse(
		execFileSync(join(bin, 'ffprobe'), [
			'-v',
			'error',
			'-of',
			'json',
			'-show_entries',
			'format=duration:stream=codec_name,width,height,duration',
			path,
		])
	);
	execFileSync(join(bin, 'ffmpeg'), ['-v', 'error', '-i', path, '-f', 'null', '-']);
	trace.stages.push({
		stage: 'rendered-export',
		probe,
		sha256: createHash('sha256')
			.update(await readFile(path))
			.digest('hex'),
	});
	assert.ok(probe.streams.some((s) => s.codec_name === 'h264' && s.width === 1080 && s.height === 1920));
	assert.ok(probe.streams.some((s) => s.codec_name === 'aac'));
	assert.equal(trace.pageErrors.length, 0);
	await copyFile(path, join(output, 'export.mp4'));
	await verifyShotEdits({
		page,
		board,
		taskId: task.id,
		send,
		trace,
		output,
		readTask: async () => (await readStore(page, 'opencut-ad-storyboards', 'tasks'))[0],
	});
	await Promise.all(
		['last-screen.png', 'last-failure.json'].map((name) => rm(join(output, name), { force: true }))
	);
} catch (error) {
	trace.failure = error.message;
	if (page) {
		console.error((await page.locator('body').innerText()).slice(-3200));
		await page.screenshot({ path: join(output, 'last-screen.png') });
	}
	throw error;
} finally {
	await writeFile(
		join(output, trace.failure ? 'last-failure.json' : 'browser.json'),
		JSON.stringify(trace, null, 2) + '\n'
	);
	await browser?.close();
	await rm(scratch, { force: true, recursive: true });
}
