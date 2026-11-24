import assert from 'node:assert/strict';
import { join } from 'node:path';

export async function verifyShotEdits({ page, board, taskId, send, readTask, trace, output }) {
	const editorUrl = new URL(page.url());
	editorUrl.search = '';
	await page.goto(editorUrl.href);
	await page.getByLabel('AI 服务', { exact: true }).selectOption('local');
	const before = await readTask();
	const shotId = before.shots[0].id;
	function afterCalls(start) {
		const subset = trace.N4.slice(start);
		assert.ok(subset.length >= 2 && subset.every((call) => call.shot === shotId));
		return subset;
	}
	async function stage(name, start, previous) {
		const task = await readTask();
		assert.deepEqual(task.shots[1], previous.shots[1]);
		const { id, subtitle, visual, tags, explicitVisualRequirements, skuId, duration, chosenRange } =
			task.shots[0];
		trace.stages.push({
			stage: name,
			revision: task.revision,
			shot: { id, subtitle, visual, tags, explicitVisualRequirements, skuId, duration, chosenRange },
			queryCalls: start === null ? [] : afterCalls(start),
		});
		return task;
	}
	await send('将第1镜的标签改为展示对象/厨房剪');
	const tagged = await readTask();
	assert.deepEqual(tagged.shots[0].tags, ['展示对象/厨房剪']);
	await send('第一镜画面追加看清厨房剪');
	const explicit = await readTask();
	assert.deepEqual(explicit.shots[0].explicitVisualRequirements, ['看清厨房剪']);
	const captionStart = trace.N4.length;
	await send('第1镜字幕改为剪开鸡身');
	const caption = await stage('single-caption-tool', null, explicit);
	assert.equal(caption.shots[0].subtitle, '剪开鸡身');
	assert.match(caption.shots[0].visual, /整鸡剪开/);
	assert.deepEqual(caption.shots[0].tags, explicit.shots[0].tags);
	assert.equal(trace.N4.length, captionStart);

	editorUrl.searchParams.set('storyboard', taskId);
	await page.goto(editorUrl.href);
	await board.getByRole('button', { name: '编辑', exact: true }).click();
	await board.getByLabel('第 1 镜字幕').fill('剪完挂回');
	const changeStart = trace.N4.length;
	await board.getByRole('button', { name: '保存', exact: true }).click();
	await board.getByRole('button', { name: '编辑', exact: true }).waitFor();
	const newCaption = await stage('saved-subtitle-replaces-derived-visual', changeStart, caption);
	const shot = newCaption.shots[0];
	assert.equal(shot.subtitle, '剪完挂回');
	assert.match(shot.visual, /剪完挂回/);
	assert.match(shot.visual, /看清厨房剪/);
	assert.doesNotMatch(shot.visual, /剪开鸡身|整鸡剪开/);
	assert.deepEqual(shot.tags, tagged.shots[0].tags);
	await board.screenshot({ path: join(output, 'updated-caption.png') });
	await board.getByRole('button', { name: '编辑', exact: true }).click();
	await board.getByLabel('第 1 镜结束秒数').fill('3');
	await board.getByLabel('第 1 镜结束秒数').press('Tab');
	const timeStart = trace.N4.length;
	await board.getByRole('button', { name: '保存', exact: true }).click();
	await board.getByRole('button', { name: '编辑', exact: true }).waitFor();
	const estimate = await stage('changed-estimate-keeps-explicit-visual', timeStart, newCaption);
	assert.equal(estimate.shots[0].duration, 3);
	assert.equal(estimate.shots[0].visual, shot.visual);
	assert.deepEqual(estimate.shots[0].tags, shot.tags);
	await board.getByRole('button', { name: '关闭', exact: true }).click();
	await page.getByLabel('AI 服务', { exact: true }).selectOption('local');
	const appendStart = trace.N4.length;
	await send('第一镜画面追加看清松手');
	const appended = await stage('append-visual-requirement', appendStart, estimate);
	assert.equal(appended.shots[0].subtitle, '剪完挂回');
	assert.deepEqual(appended.shots[0].explicitVisualRequirements, ['看清厨房剪', '看清松手']);
	assert.deepEqual(appended.shots[0].tags, shot.tags);
}
