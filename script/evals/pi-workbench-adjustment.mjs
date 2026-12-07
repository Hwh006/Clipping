import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// The caller mounts an actual workbench with one saved V1 in an isolated Chrome context.
// Only the model protocol and material evidence are fixed. The browser executes each host step.
export async function checkPiWorkbenchAdjustment({ page, version, context, mediaSource, file, product }) {
	const { projectId, taskId, productionId } = context;
	let baseline = version;
	const materialCalls = [];
	const bridgeCalls = [];
	const outstanding = new Map();
	const editText = "把剪蟹那段换成一条新的操作特写";
	const previewText = `只看方案：${editText}`;
	const confirmText = "确认执行方案";
	const conditionalEdit = "找到剪鸡特写，就换掉第一镜，找不到就保留原镜头。";
	const matchedEdit = "找到一条新的操作特写，就换掉第一镜，找不到就保留原镜头。";
	const copyEdit = "把成片中的文案「放回」改成「放入」";
	const undoEdit = "撤销第一次调整";
	const overlappingUndo = "撤销第三次调整";
	let thirdOperationId;
	const legacyEdit = "请" + editText;
	const budgetEdit = "麻烦" + editText;
	const numberedEdit = "将第一段的视频内容换成剪鱼的";
	const rewrittenNumbered = "将当前视频的第一段视频内容替换为剪鱼的视频。";
	let confirmationModelRequests = 0;
	const subtitleEdit = "把第一段的字幕改成哈哈哈";
	const undoSubtitle = "回退上一次改字幕";
	const longSubtitle = "这条字幕由用户主动输入并且允许超过自动分卡时采用的建议长度";
	const literalSubtitleEdit = `把成片中的字幕「哈哈哈」改成「${longSubtitle}」`;
	const unavailableEdit = "把剪蟹那段换成剪鸡特写";
	let lostAck = false;
	let missingMatches = 0;
	let firstOperationId;
	const adjustmentRequests = new Set([editText, previewText, confirmText, conditionalEdit, matchedEdit, copyEdit, undoEdit, legacyEdit, budgetEdit, numberedEdit, unavailableEdit, overlappingUndo, subtitleEdit, literalSubtitleEdit, undoSubtitle]);
	const fixtureAlternate = (index) => ({
		...mediaSource,
		assetId: `adjustment-asset-${index}`,
		clipId: `adjustment-clip-${index}`,
		sourceFingerprint: `adjustment-fingerprint-${index}`,
		sourceName: `fixture-crab-closeup-${index}.mp4`,
		sourceIn: 0.25,
		sourceOut: 2,
	});
	const state = async () => page.evaluate(async (projectId) => {
		const read = (database, store, key) => new Promise((resolve, reject) => {
			const open = indexedDB.open(database);
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const records = db.transaction(store).objectStore(store);
				const request = key ? records.get(key) : records.getAll();
				request.onerror = () => { db.close(); reject(request.error); };
				request.onsuccess = () => { db.close(); resolve(request.result); };
			};
		});
		const [rows, project] = await Promise.all([
			read("opencut-ad-storyboards", "storyboardWrites"),
			read("video-editor-projects", "projects", projectId),
		]);
		return { versions: rows.filter((row) => row.format === "semantic-cut-v1"), scenes: project.scenes };
	}, projectId);

	await page.route("**/api/ad-runtime/query-rewrite", (route) => {
		const { query } = route.request().postDataJSON();
		if (!adjustmentRequests.has(query)) return route.fallback();
		if (query === confirmText) confirmationModelRequests++;
		return route.fulfill({ json: {
			original_query: query, rewritten_query: query === numberedEdit ? rewrittenNumbered : query, need_clarification: false, clarification_question: null,
		} });
	});
	await page.route("**/api/ad-runtime/intent", (route) => {
		const { original_query, rewritten_query } = route.request().postDataJSON();
		if (original_query === conditionalEdit || original_query === matchedEdit) {
			const visual = original_query === conditionalEdit ? "剪鸡特写" : "一条新的操作特写";
			return route.fulfill({ json: {
			status: "recognized", tasks: [
				{ query_task_id: "q1", intent: "script_adjust", user_request: `找到${visual}，就换掉第一镜`, rewritten_request: `将第一镜换成${visual}` },
				{ query_task_id: "q2", intent: "fallback", user_request: "找不到就保留原镜头", rewritten_request: "保留原镜头" },
			], execution_order: ["q1", "q2"], relations: [
				{ type: "conditional", to: "q1", condition: "找到" + visual },
				{ type: "fallback_branch", from: "q1", to: "q2", condition: "找不到" + visual },
			], response_constraints: [], clarification_question: null,
			} });
		}
		if (!adjustmentRequests.has(original_query)) return route.fallback();
		assert.equal(rewritten_query, original_query === numberedEdit ? rewrittenNumbered : original_query);
		return route.fulfill({ json: {
			status: "recognized",
			tasks: [{
				query_task_id: "q1", intent: "script_adjust", user_request: original_query, rewritten_request: rewritten_query,
				...(original_query === previewText && { execution_constraints: ["只看方案"] }),
			}],
			execution_order: ["q1"], relations: [], response_constraints: [], clarification_question: null,
		} });
	});
	await page.route("**/api/ad-runtime/pi", (route) => {
		const request = route.request();
		if (request.method() === "GET") return route.fallback();
		const payload = request.postDataJSON();
		if (request.method() === "PUT") {
			const command = outstanding.get(payload.requestId);
			if (!command) return route.fallback();
			outstanding.delete(payload.requestId);
			assert.deepEqual(payload.context, command.context);
			assert.equal(payload.token, command.token);
			if (command.name === "timeline_undo_edit" && command.args.editId === thirdOperationId) {
				assert.equal(payload.status, "waiting");
				assert.match(payload.value.text, /后续编辑.*重叠/);
			} else if (command.name === "timeline_write_segment" && command.args.edit?.visual === "剪鸡特写") {
				assert.equal(payload.status, "waiting", JSON.stringify(payload));
				assert.match(payload.value.text, /剪鸡特写[\s\S]*原轨已保留/);
			} else assert.equal(payload.status, "completed", JSON.stringify(payload));
			if (command.name === "timeline_get") {
				assert.equal(payload.nextStage, "proposal");
				assert.equal(payload.value.kind, "saved-version");
				assert.equal(payload.value.version, baseline.number);
				assert.equal(payload.value.revision, baseline.revision);
				assert.equal(payload.value.segments[0].pictures[0].sourceAvailability, "available");
			} else if (command.name === "timeline_edit_list") {
				assert.equal(payload.value[0].operationId, firstOperationId);
			} else if (command.name !== "semantic_edit_propose") {
				if (payload.status === "completed") {
					assert.ok(payload.value.semanticCard);
					assert.ok(payload.value.edit.changes.length);
					assert.equal(payload.value.edit.after.version, payload.value.semanticCard.number);
					assert.equal(payload.value.edit.before.version, baseline.number);
					assert.equal(payload.value.edit.operationId, payload.value.semanticCard.operationId);
				}
			} else {
				assert.equal(payload.value.status, command.mode === "budget" ? "awaiting_host_write" : "awaiting_host_preview");
				assert.equal(payload.value.kind, "replace");
				assert.equal(payload.value.scope.taskId, taskId);
			}
			bridgeCalls.push({ tool: command.name, stage: command.stage, callId: command.callId, operationId: command.context.runId, status: payload.status });
			if (command.name === "timeline_write_segment" && !lostAck && payload.status === "completed") {
				lostAck = true;
				return route.abort("connectionreset");
			}
			return route.fulfill({ status: 204 });
		}
		if (payload.kind !== "adjustment") return route.fallback();
		assert.ok(adjustmentRequests.has(payload.message), payload.message);
		assert.notEqual(payload.message, confirmText);
		assert.notEqual(payload.message, numberedEdit);
		assert.notEqual(payload.message, subtitleEdit);
		assert.notEqual(payload.message, literalSubtitleEdit);
		assert.notEqual(payload.message, undoSubtitle);
		assert.equal(payload.context.projectId, projectId);
		assert.equal(payload.context.taskId, taskId);
		assert.equal(payload.context.productionId, productionId);
		const token = randomUUID();
		const bind = { taskId, sceneId: baseline.sceneId, version: baseline.number, revision: baseline.revision };
		const commands = [
			{ name: "timeline_get", stage: "adjustment", args: { selector: "latest" } },
			...([undoEdit, overlappingUndo].includes(payload.message) ? [
				{ name: "timeline_edit_list", stage: "proposal", args: { taskId } },
				{ name: "timeline_undo_edit", stage: "proposal", args: { taskId, sceneId: bind.sceneId, version: bind.version, expectedRevision: bind.revision, editId: payload.message === overlappingUndo ? thirdOperationId : firstOperationId } },
			] : payload.message === copyEdit ? [
				{ name: "timeline_revise_copy", stage: "proposal", args: { ...bind, edit: { kind: "copy", original: "放回", replacement: "放入" } } },
			] : [{ name: [editText, unavailableEdit].includes(payload.message) ? "timeline_write_segment" : "semantic_edit_propose", stage: "proposal", args: {
				...bind, edit: { kind: "replace", target: payload.message === legacyEdit ? { segmentNumber: 1 } : { query: "剪蟹" }, visual: payload.message === unavailableEdit ? "剪鸡特写" : "一条新的操作特写" },
			} }]),
		].map((command) => ({
			...command, type: "tool", token, requestId: randomUUID(), callId: randomUUID(), context: payload.context,
			mode: payload.message === budgetEdit ? "budget" : undefined,
		}));
		for (const command of commands) outstanding.set(command.requestId, command);
		return route.fulfill({ contentType: "application/x-ndjson", body: [
			...commands, { type: "done", text: "提交已核对的提案", reason: payload.message === budgetEdit ? "model-budget" : "complete", calls: commands.length },
		].map((frame) => JSON.stringify(frame) + "\n").join("") });
	});
	await page.route("**/api/ad-library/**", (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const name = url.pathname.split("/").at(-1);
		if (name === "asset_get") {
			const { assetId } = request.postDataJSON();
			return route.fulfill({ json: { assetId, mediaRef: assetId } });
		}
		if (name === "media" && request.method() === "HEAD") return route.fulfill({ status: 200 });
		if (name === "media" && url.searchParams.get("ref")?.startsWith("adjustment-asset-"))
			return route.fulfill({ path: file, contentType: "video/mp4" });
		if (name === "inspect_semantic_picture") {
			const { source } = request.postDataJSON();
			if (!source.assetId.startsWith("adjustment-asset-")) return route.fallback();
			return route.fulfill({ json: { clip: {
				id: source.clipId, productId: product.id, skuId: source.skuId, sourceAssetId: source.assetId,
				sourceName: source.sourceName, sourceIn: source.sourceIn, sourceOut: source.sourceOut,
				sourceUrl: `/api/ad-library/media?ref=${source.assetId}`, previewUrl: "", outputKind: "clip_index", label: "固定特写", tags: [],
			} } });
		}
		return route.fallback();
	});
	await page.route("**/api/ad-runtime/pi/segment", (route) => {
		const { projectId: actualProjectId, input: { taskId: inputTaskId, segment, copyRevision, window, replaceSource, selectionMode } } = route.request().postDataJSON();
		assert.equal(selectionMode, "adjust");
		assert.equal(inputTaskId, taskId);
		assert.equal(actualProjectId, projectId);
		assert.equal(segment.targets.length, 1);
		if (segment.targets[0].description.includes("剪鸡特写")) {
			missingMatches++;
			return route.fulfill({ json: { skillVersion: "18", skillFingerprint: "f".repeat(64), trace: [], selection: {
				projectId, taskId, copyRevision, segmentId: segment.id, criteriaRevision: segment.criteriaRevision,
				publishRevision: "fixture-publication", pictures: [], searches: [
					{ queryId: "initial", terms: ["剪鸡特写"], targetId: segment.targets[0].id, candidates: [] },
					{ queryId: "recheck", terms: ["剪切禽肉"], targetId: segment.targets[0].id, candidates: [] },
				],
				coverage: [{ targetId: segment.targets[0].id, status: "missing", detail: "素材中没有剪鸡特写" }],
			} } });
		}
		const numbered = segment.targets[0].description === "剪鱼的";
		if (numbered) assert.deepEqual(segment.targets[0].tags, []);
		else assert.match(segment.targets[0].description, /一条新的操作特写/);
		assert.equal(replaceSource.assetId, baseline.segmentElements[0].pictures[0].source.assetId);
		assert.ok(Math.abs(window.endSec - window.startSec - 1.75) < 1e-6);
		const next = fixtureAlternate(materialCalls.length + 1);
		materialCalls.push({ target: segment.targets[0].id, source: next, replaced: replaceSource.assetId, visual: segment.targets[0].description });
		const pictureId = `adjusted-picture-${materialCalls.length}`;
		const targetId = segment.targets[0].id;
		return route.fulfill({ json: { skillVersion: "18", skillFingerprint: "f".repeat(64), trace: [], selection: {
			projectId, taskId, copyRevision, segmentId: segment.id, criteriaRevision: segment.criteriaRevision,
			publishRevision: "fixture-publication", coverage: [{ targetId, status: "covered", pictureIds: [pictureId] }],
			pictures: [{ id: pictureId, source: next, description: "剪蟹操作特写", reason: "固定素材证据", targetIds: [targetId],
				evidence: [0.6, 1.6].map((frameAtSec, index) => ({
					id: index + 1, assetId: next.assetId, publishedRunId: next.publishedRunId, frameAtSec, requestedAtSec: frameAtSec, frameRef: `adjustment-frame-${index}`,
				})),
			}],
		} } });
	});

	await page.route("**/api/ad-runtime/semantic", (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		const input = route.request().postDataJSON();
		if (input.action === "reanalyze") {
			const old = input.baseline.segments[0], text = input.baseline.copy.text.replace("放回", "放入");
			assert.equal(input.replacement, "放入");
			const segment = { id: old.id, criteriaRevision: input.criteriaRevision, text, range: old.range,
				meaning: old.meaning, targets: old.targets, estimatedSeconds: old.estimatedSeconds };
			return route.fulfill({ json: { copy: { ...input.baseline.copy, text, revision: input.copyRevision },
				segments: [segment], affectedSegmentIds: [old.id], changedTextSegmentIds: [old.id] } });
		}
		if (input.action === "captions") return route.fulfill({json: {skill: {version: "18"}, captions: [
			{segmentId: input.segments[0].id, ranges: [input.segments[0].range]},
		]}});
		return route.fallback();
	});

	const field = page.getByLabel("给剪辑 Agent 发消息");
	const rows = page.locator('[data-role="assistant"]');
	async function send(message, expected, status = "done") {
		const before = await rows.count();
		await field.fill(message);
		await field.press("Enter");
		await page.waitForFunction((before) => {
			const assistants = document.querySelectorAll('[data-role="assistant"]');
			return assistants.length > before && ["done", "error"].includes(assistants[assistants.length - 1].getAttribute("data-state"));
		}, before, { timeout: 20000 });
		const reply = await rows.last().innerText();
		assert.match(reply, expected);
		assert.equal(await rows.last().getAttribute("data-state"), status);
		return reply;
	}
	const v1 = await state();
	assert.deepEqual(v1.versions.map(({ number }) => number), [1]);
	const review = await send(previewText, /V1 的调整方案[\s\S]*fixture-crab-closeup-1\.mp4/);
	assert.doesNotMatch(review, /确认执行方案/);
	assert.deepEqual(await state(), v1);
	await send(editText, /已保存视频 V2/);
	const after = await state();
	assert.equal(materialCalls.length, 2, "the explicit write uses its own verified candidate");
	assert.equal(after.versions.length, 2);
	assert.equal(after.scenes.length, v1.scenes.length + 1);
	assert.deepEqual(after.versions.find(({ number }) => number === 1), version);
	baseline = after.versions.find(({ number }) => number === 2);
	const confirmed = baseline;
	firstOperationId = baseline.operationId;
	assert.equal(baseline.arrangement.taskId, taskId);
	assert.deepEqual(baseline.arrangement.copy, version.arrangement.copy);
	assert.deepEqual(baseline.segmentElements[0].subtitles, version.segmentElements[0].subtitles);
	assert.equal(baseline.segmentElements[0].pictures[0].source.assetId, fixtureAlternate(2).assetId);
	assert.equal(baseline.segmentElements[0].pictures[0].source.sourceIn, fixtureAlternate(2).sourceIn);
	assert.deepEqual(baseline.segmentElements[0].pictures[0].timeline, version.segmentElements[0].pictures[0].timeline);

	await send(copyEdit, /已保存视频 V3/);
	baseline = (await state()).versions.find((item) => item.number === 3);
	assert.equal(baseline.arrangement.copy.text, version.arrangement.copy.text.replace("放回", "放入"));
	await send(undoEdit, /已撤销第 1 次/);
	baseline = (await state()).versions.find((item) => item.number === 4);
	assert.equal(baseline.segmentElements[0].pictures[0].source.assetId, mediaSource.assetId);
	assert.equal(baseline.arrangement.copy.text, version.arrangement.copy.text.replace("放回", "放入"));
	const undone = await state();
	await send(unavailableEdit, /剪鸡特写[\s\S]*原轨已保留/);
	assert.deepEqual(await state(), undone);
	const failedSearch = await page.evaluate(({projectId, unavailableEdit}) => new Promise((resolve, reject) => {
		const open = indexedDB.open("opencut-ad-storyboards");
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const read = db.transaction("storyboardWrites").objectStore("storyboardWrites").getAll();
			read.onerror = () => reject(read.error);
			read.onsuccess = () => {
				const run = read.result.find((r) => r.projectId === projectId && r.instruction === unavailableEdit);
				db.close(); resolve({wait: run?.workbenchWait, trace: Object.values(run?.selectionTraces ?? {})[0]});
			};
		};
	}), { projectId, unavailableEdit });
	assert.equal(failedSearch.wait.reason, "footage");
	assert.deepEqual(failedSearch.trace.selection.searches.map((q) => q.queryId), ["initial", "recheck"]);

	await field.fill(conditionalEdit);
	await field.press("Enter");
	await page.getByText("未找到符合要求的特写，已保留原镜头。").waitFor({ timeout: 20000 });
	assert.ok(missingMatches > 0);
	assert.deepEqual(await state(), undone);

	await field.fill(matchedEdit);
	await field.press("Enter");
	await page.getByText("已保存视频 V5", { exact: false }).waitFor({ timeout: 20000 });
	const matched = await state();
	assert.equal(matched.versions.length, 5);
	baseline = matched.versions.find(({ number }) => number === 5);
	assert.equal(baseline.segmentElements[0].pictures[0].source.assetId, fixtureAlternate(3).assetId);
	assert.deepEqual(baseline.segmentElements[0].subtitles, undone.versions.at(-1).segmentElements[0].subtitles);

	thirdOperationId = baseline.operationId;
	await send(editText, /已保存视频 V6/);
	const overlapping = await state();
	baseline = overlapping.versions.find(({ number }) => number === 6);
	await send(overlappingUndo, /后续编辑.*重叠/);
	assert.deepEqual(await state(), overlapping);
	const directAfterBudget = await send(budgetEdit, /已保存视频 V7/);
	assert.doesNotMatch(directAfterBudget, /确认执行方案|model-budget/);
	baseline = (await state()).versions.find(({ number }) => number === 7);

	const explicit = await send(numberedEdit, /已保存视频 V8/);
	assert.doesNotMatch(explicit, /确认执行方案/);
	baseline = (await state()).versions.find(({ number }) => number === 8);
	assert.equal(materialCalls.at(-1).visual, "剪鱼的");
	assert.deepEqual(baseline.segmentElements[0].subtitles, overlapping.versions.at(-1).segmentElements[0].subtitles);

	await send(legacyEdit, /V8 的调整方案[\s\S]*fixture-crab-closeup-7\.mp4/);
	const searchesBeforeConfirmation = materialCalls.length;
	await send(confirmText, /已保存视频 V9/);
	const confirmedLegacy = await state();
	assert.equal(materialCalls.length, searchesBeforeConfirmation);
	baseline = confirmedLegacy.versions.find(({ number }) => number === 9);
	assert.equal(baseline.segmentElements[0].pictures[0].source.assetId, fixtureAlternate(7).assetId);
	await send(legacyEdit, /V9 的调整方案[\s\S]*fixture-crab-closeup-8\.mp4/);
	await send(numberedEdit, /已保存视频 V10/);
	const newer = await state();
	await send(confirmText, /找不到当前对话中可执行的方案|时间线.*更新/);
	const stale = await state();
	assert.equal(stale.versions.length, 10);
	assert.deepEqual(stale, newer);
	assert.equal(materialCalls.length, 9);
	assert.equal(confirmationModelRequests, 0);
	assert.equal(outstanding.size, 0);
	assert.ok(lostAck);
	const beforeSubtitle = stale.versions.at(-1);
	await send(subtitleEdit, /已保存视频 V11/);
	const short = (await state()).versions.at(-1);
	assert.deepEqual(short.arrangement.copy, beforeSubtitle.arrangement.copy);
	assert.deepEqual(short.segmentElements[0].pictures, beforeSubtitle.segmentElements[0].pictures);
	assert.deepEqual(short.snapshot.scene.tracks.audio, beforeSubtitle.snapshot.scene.tracks.audio);
	const readSubtitle = (v) => v.snapshot.scene.tracks.overlay
		.flatMap(({ elements }) => elements).filter((e) => e.ad?.role === "subtitle");
	const beforeCards = readSubtitle(beforeSubtitle);
	const shortCards = readSubtitle(short);
	assert.equal(shortCards[0].params.content, "哈哈哈");
	assert.equal(shortCards[0].startTime, beforeCards[0].startTime);
	assert.equal(shortCards[0].duration, beforeCards[0].duration);
	await send(literalSubtitleEdit, /已保存视频 V12/);
	const long = (await state()).versions.at(-1);
	assert.equal(readSubtitle(long)[0].params.content, longSubtitle);
	assert.equal(long.edit.request.kind, "subtitle");
	await send(undoSubtitle, /已保存视频 V13/);
	const reverted = (await state()).versions.at(-1);
	assert.equal(readSubtitle(reverted)[0].params.content, "哈哈哈");
	assert.deepEqual(reverted.arrangement.copy, short.arrangement.copy);
	assert.deepEqual(reverted.segmentElements[0].pictures, short.segmentElements[0].pictures);
	assert.deepEqual(reverted.snapshot.scene.tracks.audio, short.snapshot.scene.tracks.audio);
	assert.deepEqual(reverted.arrangement.segments[0].subtitles, short.arrangement.segments[0].subtitles);
	assert.equal(reverted.edit.request.operationId, long.operationId);
	assert.equal(materialCalls.length, 9);
	assert.deepEqual(bridgeCalls.map(({ tool }) => tool), [
		"timeline_get", "semantic_edit_propose", "timeline_get", "timeline_write_segment", "timeline_get", "timeline_revise_copy",
		"timeline_get", "timeline_edit_list", "timeline_undo_edit", "timeline_get", "timeline_write_segment",
		"timeline_get", "timeline_write_segment", "timeline_get", "timeline_edit_list", "timeline_undo_edit", "timeline_get", "semantic_edit_propose",
		"timeline_get", "semantic_edit_propose", "timeline_get", "semantic_edit_propose",
	]);
	return { initialRevision: version.revision, confirmedRevision: confirmed.revision, source: confirmed.segmentElements[0].pictures[0].source,
		savedVersions: reverted.number, subtitleShortAndLongVerified: true, materialCalls, bridgeCalls, staleConfirmationRejected: true, confirmedLegacyWithoutSearch: true, directWriteAfterModelBudget: true,
		conditionalFallbackVerified: true, conditionalReplacementVerified: true, singleEditUndoPreservedLaterCopy: true, overlappingUndoPreservedLatest: true, verifiedAckLoss: lostAck, gapQueries: ["initial", "recheck"] };
}
