// Exercise the real edit history using the chat sender and saved-version reader of the edits workbench.
import assert from "node:assert/strict";

export async function verifyMixedUndoOrder({ send, current, log }) {
	const baseline = await current();
	assert.equal(baseline.segments.length, 4);
	const firstCaption = "弹簧辅助开合";
	const secondCaption = "处理食材更省力";
	const original = "最聪明";
	const replacement = "很特别";
	assert.ok(baseline.segments[3].text.includes(original));
	const firstId = baseline.segments[0].id;
	const secondId = baseline.segments[1].id;
	const get = (version, id) => {
		const segment = version.segments.find(row => row.id === id);
		assert.ok(segment, `V${version.number} 缺少段落 ${id}`);
		return segment;
	};
	let latest = baseline;
	async function saved(message, kind) {
		const reply = await send(message);
		const next = await current();
		assert.equal(next.number, latest.number + 1, reply);
		assert.equal(next.edit, kind, reply);
		assert.equal(next.taskId, baseline.taskId);
		assert.ok(next.operationId && next.operationId !== latest.operationId);
		await log({ phase: "mixed-undo-save", message, version: next.number, kind, operationId: next.operationId,
			undoes: next.undoes, revision: next.revision });
		latest = next;
		return next;
	}

	const first = await saved(`把第一段字幕改成「${firstCaption}」并保存。`, "subtitle");
	assert.equal(get(first, firstId).subtitles[0].text, firstCaption);
	assert.equal(first.copy, baseline.copy);

	// The instruction deliberately mentions captions while the actual saved action is a manuscript edit.
	const manuscript = await saved(`把第四段采用稿里的「${original}」改为「${replacement}」并保存。这次改口播文案，字幕随文案更新。`, "copy");
	assert.equal(manuscript.copy, baseline.copy.replace(original, replacement));
	assert.deepEqual(get(manuscript, firstId), get(first, firstId));

	const second = await saved(`把第二段字幕改成「${secondCaption}」并保存。`, "subtitle");
	assert.equal(get(second, secondId).subtitles[0].text, secondCaption);
	assert.equal(second.copy, manuscript.copy);

	const undoFirst = await saved("在这个任务的字幕修改记录里，撤销倒数第二次字幕修改并保存。", "undo");
	assert.equal(undoFirst.undoes, first.operationId, "须按字幕修改的顺序选择，其他动作和对话轮次不计入");
	assert.equal(undoFirst.copy, manuscript.copy);
	assert.deepEqual(get(undoFirst, firstId), get(baseline, firstId));
	assert.deepEqual(undoFirst.segments.filter(s => s.id !== firstId), second.segments.filter(s => s.id !== firstId));

	const undoManuscript = await saved("撤销上一次改稿", "undo");
	assert.equal(undoManuscript.undoes, manuscript.operationId, "改稿指令中提到字幕仍应归入改稿历史");
	assert.equal(undoManuscript.copy, baseline.copy);
	assert.deepEqual(get(undoManuscript, secondId), get(second, secondId));
	assert.deepEqual(undoManuscript.segments.filter(s => s.id !== secondId), baseline.segments.filter(s => s.id !== secondId));
	await log({ phase: "verified-mixed-undo-order", taskId: baseline.taskId,
		edits: [first, manuscript, second].map(v => ({ version: v.number, kind: v.edit, operationId: v.operationId })),
		reversed: [undoFirst, undoManuscript].map(v => ({ version: v.number, undoes: v.undoes })) });
}
