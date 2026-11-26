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
	let missingMatches = 0;
	const adjustmentRequests = new Set([editText, previewText, confirmText, conditionalEdit, matchedEdit]);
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
		return route.fulfill({ json: {
			original_query: query, rewritten_query: query, need_clarification: false, clarification_question: null,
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
		assert.equal(rewritten_query, original_query);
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
			assert.equal(payload.status, "completed", JSON.stringify(payload));
			if (command.name === "timeline_get") {
				assert.equal(payload.nextStage, "proposal");
				assert.equal(payload.value.kind, "saved-version");
				assert.equal(payload.value.version, baseline.number);
				assert.equal(payload.value.revision, baseline.revision);
				assert.equal(payload.value.segments[0].pictures[0].sourceAvailability, "available");
			} else {
				assert.equal(payload.value.status, "awaiting_host_preview");
				assert.equal(payload.value.kind, "replace");
				assert.equal(payload.value.scope.taskId, taskId);
			}
			bridgeCalls.push({ tool: command.name, stage: command.stage, callId: command.callId, operationId: command.context.runId, status: payload.status });
			return route.fulfill({ status: 204 });
		}
		if (payload.kind !== "adjustment") return route.fallback();
		assert.ok(payload.message.includes(editText));
		assert.equal(payload.context.projectId, projectId);
		assert.equal(payload.context.taskId, taskId);
		assert.equal(payload.context.productionId, productionId);
		const token = randomUUID();
		const commands = [
			{ name: "timeline_get", stage: "adjustment", args: { selector: "latest" } },
			{ name: "semantic_edit_propose", stage: "proposal", args: {
				taskId, sceneId: baseline.sceneId, version: baseline.number, revision: baseline.revision,
				edit: { kind: "replace", target: { query: "剪蟹" }, visual: "一条新的操作特写" },
			} },
		].map((command) => ({
			...command, type: "tool", token, requestId: randomUUID(), callId: randomUUID(), context: payload.context,
		}));
		for (const command of commands) outstanding.set(command.requestId, command);
		return route.fulfill({ contentType: "application/x-ndjson", body: [
			...commands, { type: "done", text: "提交已核对的提案", reason: "complete", calls: commands.length },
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
		if (name !== "select_semantic_segment") return route.fallback();
		const { taskId: inputTaskId, segment, copyRevision, window, replaceSource } = request.postDataJSON();
		assert.equal(inputTaskId, taskId);
		assert.equal(url.searchParams.get("projectId"), projectId);
		assert.equal(segment.targets.length, 1);
		if (segment.targets[0].description.includes("剪鸡特写")) {
			missingMatches++;
			return route.fulfill({ json: { skillVersion: "18", trace: [], selection: {
				projectId, taskId, copyRevision, segmentId: segment.id, criteriaRevision: segment.criteriaRevision,
				publishRevision: "fixture-publication", pictures: [],
				coverage: [{ targetId: segment.targets[0].id, status: "missing", detail: "素材中没有剪鸡特写" }],
			} } });
		}
		assert.match(segment.targets[0].description, /一条新的操作特写/);
		assert.equal(replaceSource.assetId, baseline.segmentElements[0].pictures[0].source.assetId);
		assert.ok(Math.abs(window.endSec - window.startSec - 1.75) < 1e-6);
		const next = fixtureAlternate(materialCalls.length + 1);
		materialCalls.push({ target: segment.targets[0].id, source: next, replaced: replaceSource.assetId });
		const pictureId = `adjusted-picture-${materialCalls.length}`;
		const targetId = segment.targets[0].id;
		return route.fulfill({ json: { skillVersion: "18", trace: [], selection: {
			projectId, taskId, copyRevision, segmentId: segment.id, criteriaRevision: segment.criteriaRevision,
			publishRevision: "fixture-publication", coverage: [{ targetId, status: "covered", pictureIds: [pictureId] }],
			pictures: [{ id: pictureId, source: next, description: "剪蟹操作特写", reason: "固定素材证据", targetIds: [targetId],
				evidence: [0.6, 1.6].map((frameAtSec, index) => ({
					id: index + 1, assetId: next.assetId, publishedRunId: next.publishedRunId, frameAtSec, requestedAtSec: frameAtSec, frameRef: `adjustment-frame-${index}`,
				})),
			}],
		} } });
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
	await send(editText, /V1 的调整方案[\s\S]*fixture-crab-closeup-2\.mp4[\s\S]*确认执行方案/);
	assert.deepEqual(await state(), v1);
	await send(confirmText, /已保存视频 V2/);
	const after = await state();
	assert.equal(materialCalls.length, 2, "confirmation reuses the exact candidate already checked in preview");
	assert.equal(after.versions.length, 2);
	assert.equal(after.scenes.length, v1.scenes.length + 1);
	assert.deepEqual(after.versions.find(({ number }) => number === 1), version);
	baseline = after.versions.find(({ number }) => number === 2);
	const confirmed = baseline;
	assert.equal(baseline.arrangement.taskId, taskId);
	assert.deepEqual(baseline.arrangement.copy, version.arrangement.copy);
	assert.deepEqual(baseline.segmentElements[0].subtitles, version.segmentElements[0].subtitles);
	assert.equal(baseline.segmentElements[0].pictures[0].source.assetId, fixtureAlternate(2).assetId);
	assert.equal(baseline.segmentElements[0].pictures[0].source.sourceIn, fixtureAlternate(2).sourceIn);
	assert.deepEqual(baseline.segmentElements[0].pictures[0].timeline, version.segmentElements[0].pictures[0].timeline);

	await field.fill(conditionalEdit);
	await field.press("Enter");
	await page.getByText("未找到符合要求的特写，已保留原镜头。").waitFor({ timeout: 20000 });
	assert.ok(missingMatches > 0);
	assert.deepEqual(await state(), after);

	await field.fill(matchedEdit);
	await field.press("Enter");
	await page.getByText("已保存视频 V3", { exact: false }).waitFor({ timeout: 20000 });
	const matched = await state();
	assert.equal(matched.versions.length, 3);
	baseline = matched.versions.find(({ number }) => number === 3);
	assert.equal(baseline.segmentElements[0].pictures[0].source.assetId, fixtureAlternate(3).assetId);
	assert.deepEqual(baseline.segmentElements[0].subtitles, confirmed.segmentElements[0].subtitles);

	await send(editText, /V3 的调整方案[\s\S]*fixture-crab-closeup-4\.mp4/);
	const changeSavedScene = () => page.evaluate(({ projectId, sceneId }) => new Promise((resolve, reject) => {
		const open = indexedDB.open("video-editor-projects");
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction("projects", "readwrite");
			const store = tx.objectStore("projects");
			const read = store.get(projectId);
			read.onsuccess = () => {
				const project = read.result;
				const scene = project.scenes.find(({ id }) => id === sceneId);
				scene.tracks.main.elements[0].name = "模拟另一工作台修改保存轨道";
				if (store.keyPath === null) store.put(project, projectId);
				else store.put(project);
			};
			tx.oncomplete = () => { db.close(); resolve(); };
			tx.onerror = () => { db.close(); reject(tx.error); };
		};
	}), { projectId, sceneId: baseline.sceneId });
	try {
		await changeSavedScene();
	} catch (error) {
		if (!/Execution context was destroyed/.test(String(error))) throw error;
		await page.waitForLoadState("domcontentloaded");
		await field.waitFor();
		await changeSavedScene();
	}
	await send(confirmText, /时间线.*更新|调整依据已失效/, "error");
	const stale = await state();
	assert.equal(stale.versions.length, 3);
	assert.equal(stale.scenes.length, matched.scenes.length);
	assert.equal(materialCalls.length, 4);
	assert.equal(outstanding.size, 0);
	assert.deepEqual(bridgeCalls.map(({ tool }) => tool), Array.from({ length: 3 }, () => ["timeline_get", "semantic_edit_propose"]).flat());
	return { initialRevision: version.revision, confirmedRevision: confirmed.revision, source: confirmed.segmentElements[0].pictures[0].source,
		savedVersions: stale.versions.length, materialCalls, bridgeCalls, staleConfirmationRejected: true,
		conditionalFallbackVerified: true, conditionalReplacementVerified: true };
}
