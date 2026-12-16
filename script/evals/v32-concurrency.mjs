// Isolated browser clients share IndexedDB and Web Locks. The model and media APIs return fixed receipts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
	selectSemanticSegment,
	semanticSource,
} from "../../rust/ad-script/semantic-selection.mjs";

const origin = process.env.OPENCUT_AD_ORIGIN ?? "http://127.0.0.1:3117";
assert.equal(new URL(origin).hostname, "127.0.0.1");
const { chromium } = createRequire(import.meta.url)("playwright-core");
const sourceFile = fileURLToPath(
	new URL(
		"../../verification/ad-workbench/kitchen-scissors.mp4",
		import.meta.url,
	),
);
const copy = "推荐厨房剪刀展示弹簧开合";
const foodCopy = "展示剪鸡、剪鱼和剪蟹的过程";
const productionQuery = "用这段文案生成视频，商品是并发测试剪刀。";
const skillFingerprint = "c".repeat(64);
const foodPictureDuration = [...foodCopy].length / 12;
const foodTargets = [
	{ id: "chicken", description: "剪鸡" },
	{ id: "fish", description: "剪鱼" },
	{ id: "crab", description: "剪蟹" },
].map((target) => ({ ...target, level: "must", tags: [] }));
const product = {
	id: "concurrency-product",
	name: "并发测试剪刀",
	skus: [{ id: "concurrency-sku", name: "测试规格" }],
};
const skuId = product.skus[0].id;
const settings = {
	provider: "codex",
	revision: "fixture",
	chatModel: "fixture",
	mediaModel: "fixture",
	deepseekSource: null,
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext();
const prepared = [];
const captioned = [];
const selectionCalls = [];
const selectionCheckpoints = new Map();
const selectionTraces = [];
const frameReads = [];
const productionCommands = new Map();
let publication = 1;
let newTasksEnabled = true;
let closedEntryCheck;
let firstProjectId;
let blockInitialSecondSegment;
let competing;
let foodSearch = "frame-error";

async function reached(gate, description) {
	const timeout = AbortSignal.timeout(15000);
	await Promise.race([
		gate.promise,
		new Promise((_, reject) => {
			timeout.addEventListener("abort", () => reject(new Error(description)), {
				once: true,
			});
		}),
	]);
}

await context.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
	const fixture = (window.__opencutConcurrencyFixture = {
		publicationAborts: 0,
		recoveryLocks: [],
	});
	const add = IDBObjectStore.prototype.add;
	IDBObjectStore.prototype.add = function (value, key) {
		const request = Reflect.apply(add, this, arguments);
		if (
			fixture.abortPublication &&
			this.name === "storyboardWrites" &&
			key?.[0] === "semantic-version"
		) {
			fixture.abortPublication = false;
			request.addEventListener("success", () => {
				fixture.publicationAborts++;
				this.transaction.abort();
			});
		}
		return request;
	};
	const put = IDBObjectStore.prototype.put;
	IDBObjectStore.prototype.put = function (value) {
		const request = Reflect.apply(put, this, arguments);
		if (
			fixture.dropNextCard &&
			this.name === "chats" &&
			value?.messages?.some(
				(message) => message.semanticCard?.number === fixture.dropNextCard,
			)
		) {
			fixture.dropNextCard = undefined;
			request.addEventListener("success", () => this.transaction.abort());
		}
		return request;
	};
	const requestLock = LockManager.prototype.request;
	LockManager.prototype.request = function (name, options, callback) {
		if (
			!name.startsWith("ad-chat-turn:") ||
			typeof options !== "object" ||
			!options.ifAvailable
		)
			return Reflect.apply(requestLock, this, arguments);
		return Reflect.apply(requestLock, this, [
			name,
			options,
			async (lock) => {
				fixture.recoveryLocks.push({ name, acquired: Boolean(lock) });
				if (lock && fixture.holdRecovery)
					await new Promise((resolve) => {
						fixture.releaseRecovery = resolve;
					});
				return callback(lock);
			},
		]);
	};
});

await context.route("**/api/ad-runtime/**", (route) => route.abort("blockedbyclient"));
await context.route("**/api/ad-runtime/query-rewrite", (route) => {
	const { query } = route.request().postDataJSON();
	return route.fulfill({ json: { original_query: query, rewritten_query: query, need_clarification: false, clarification_question: null } });
});
await context.route("**/api/ad-runtime/intent", (route) => {
	const { original_query, rewritten_query } = route.request().postDataJSON();
	assert.equal(original_query, productionQuery);
	return route.fulfill({ json: {
		status: "recognized", tasks: [{
			query_task_id: "q1", intent: "script_generate", user_request: original_query, rewritten_request: rewritten_query,
		}], execution_order: ["q1"], relations: [], response_constraints: [], clarification_question: null,
	} });
});
await context.route("**/api/ad-runtime/pi", (route) => {
	const request = route.request();
	if (request.method() === "GET")
		return route.fulfill({ json: { enabled: false, productionEnabled: true } });
	const payload = request.postDataJSON();
	if (request.method() === "PUT") {
		const command = productionCommands.get(payload.requestId);
		assert.ok(command, "unknown production acknowledgement");
		assert.equal(payload.token, command.token);
		assert.deepEqual(payload.context, command.context);
		assert.ok(["completed", "waiting", "retryable"].includes(payload.status));
		productionCommands.delete(payload.requestId);
		return route.fulfill({ status: 204 });
	}
	assert.equal(payload.kind, "production");
	assert.equal(request.headers()["x-opencut-ai-operation"], "fixture");
	const { context: binding, initialStage } = payload;
	assert.ok(binding.productionId && binding.taskId && binding.runId);
	const food = binding.projectId !== firstProjectId;
	const tools = [
		["manuscript", "adopt_manuscript"],
		["analysis", "analyze_manuscript"],
		["selection", "select_semantic_segment"],
		...(!food ? [["selection", "select_semantic_segment"]] : []),
		...(!food || foodSearch === "confirmed-missing" ? [
			["assembly", "assemble_timeline"], ["generate", "timeline_generate"],
		] : []),
	];
	const start = tools.findIndex(([stage]) => stage === initialStage);
	assert.ok(start >= 0, `unexpected production stage ${initialStage}`);
	const token = randomUUID();
	const commands = tools.slice(start).map(([stage, name]) => {
		const command = { type: "tool", name, stage, args: {}, token, requestId: randomUUID(), callId: randomUUID(), context: binding };
		productionCommands.set(command.requestId, command);
		return command;
	});
	return route.fulfill({ contentType: "application/x-ndjson", body:
		[...commands, { type: "done", text: "已按工作台回执推进", reason: "complete", calls: commands.length }]
			.map((frame) => JSON.stringify(frame) + "\n").join(""),
	});
});

await context.route("**/api/ai-settings", async (route) => {
	if (route.request().method() === "GET")
		return route.fulfill({ json: settings });
	const input = route.request().postDataJSON();
	return route.fulfill({
		json: input.action === "operation" ? { token: "fixture" } : settings,
	});
});
await context.route("**/api/ad-runtime/semantic", async (route) => {
	if (route.request().method() === "GET") {
		if (!newTasksEnabled) closedEntryCheck?.resolve();
		return route.fulfill({ json: { newTasksEnabled } });
	}
	const input = route.request().postDataJSON();
	if (input.action === "manuscript") {
		assert.equal(input.request.mode, "adopt");
		return route.fulfill({ json: { copy: { ...input.request.copy, skuId, revision: input.copyRevision }, skills: [] } });
	}
	if (input.action === "analyze") {
		prepared.push(input);
		const adopted = input.copy.text;
		assert.ok([copy, foodCopy].includes(adopted));
		const segments =
			adopted === foodCopy
				? [
						{
							id: "food",
							text: foodCopy,
							meaning: "食材操作",
							range: { start: 0, end: foodCopy.length },
							criteriaRevision: input.criteriaRevision,
							targets: foodTargets,
						},
					]
				: ["推荐", "弹簧"].map((meaning, index) => ({
						id: `s${index + 1}`,
						text: copy.slice(6 * index, 6 * (index + 1)),
						meaning,
						range: { start: 6 * index, end: 6 * (index + 1) },
						criteriaRevision: input.criteriaRevision,
						targets: [
							{
								id: `t${index + 1}`,
								description: meaning,
								level: "must",
								tags: [],
							},
						],
					}));
		return route.fulfill({
			json: {
				copy: input.copy,
				segments,
				skills: [{ name: "storyboard", version: "14" }],
			},
		});
	}
	assert.equal(input.action, "captions");
	assert.equal(input.skillFingerprint, skillFingerprint);
	captioned.push(input.projectId);
	return route.fulfill({
		json: {
			captions: input.segments.map(({ id: segmentId, range }) => ({
				segmentId,
				ranges: [range],
			})),
			skill: { name: "clip-selection", version: "11" },
		},
	});
});
await context.route("**/api/ad-runtime/pi/segment", (route) => {
	const { projectId, input, expectedSkillFingerprint, continuingAcceptedTask } = route.request().postDataJSON();
	assert.equal(continuingAcceptedTask, true);
	assert.ok(expectedSkillFingerprint === undefined || expectedSkillFingerprint === skillFingerprint);
	return fixtureSelection(route, input, projectId);
});
await context.route("**/api/ad-library/**", async (route) => {
	const url = new URL(route.request().url());
	const action = url.pathname.split("/").at(-1);
	if (action === "catalog")
		return route.fulfill({ json: { products: [product], clips: [] } });
	if (action === "listProducts") return route.fulfill({ json: [] });
	if (action === "media")
		return route.fulfill({ path: sourceFile, contentType: "video/mp4" });
	const input = route.request().postDataJSON();
	if (action === "lookup_product")
		return route.fulfill({
			json: { taskId: input.taskId, status: "resolved", targetSkuId: skuId },
		});
	if (action === "inspect_semantic_picture") {
		const { source } = input;
		return route.fulfill({
			json: {
				clip: {
					id: source.clipId,
					productId: product.id,
					skuId,
					sourceIn: source.sourceIn,
					sourceOut: source.sourceOut,
					sourceAssetId: source.assetId,
					sourceName: source.sourceName,
					sourceUrl:
						"/api/ad-library/media?ref=" + encodeURIComponent(source.assetId),
					previewUrl: "",
					outputKind: "clip_index",
					label: "并发验收夹具",
					tags: [],
				},
			},
		});
	}
	if (action !== "select_semantic_segment")
		return route.fulfill({ json: { assets: [] } });
	assert.ok(input.productionTaskId || input.replaceSource, "new production bypassed the scoped selection gate");
	return fixtureSelection(route, input, url.searchParams.get("projectId"));
});

async function fixtureSelection(route, input, projectId) {
	const { segment, copyRevision, window } = input;
	const taskId = input.productionTaskId ?? input.taskId;
	const adjustment = Boolean(input.productionTaskId || input.replaceSource);
	selectionCalls.push({
		segmentId: segment.id,
		taskId,
		copyRevision,
		adjustment,
	});
	if (blockInitialSecondSegment && !adjustment && segment.id === "s2") {
		const gate = blockInitialSecondSegment;
		gate.entered.resolve();
		await gate.release.promise;
		await route.abort().catch(() => {});
		return;
	}
	if (adjustment && competing) {
		competing.waiting.push(segment.id);
		if (competing.waiting.length === 2) competing.entered.resolve();
		await competing.release.promise;
	}
	const food = segment.id === "food";
	const assetId = `${adjustment ? "alternate" : "original"}-${segment.id}`;
	const targetId = segment.targets[0].id;
	const publishedRunId = `fixture-index-${!adjustment && segment.id === "s1" ? publication : 1}`;
	const candidate = (assetId, sourceIn, description) => ({
		assetId,
		publishedRunId,
		sourceName: `${assetId}.mp4`,
		durationSec: 6,
		ranges: [
			{
				rangeId: `clip-${assetId}`,
				sourceIn,
				sourceOut: sourceIn + (food ? foodPictureDuration : 1),
				description,
				tags: [],
			},
		],
	});
	const candidates = food
		? [candidate("chicken", 0, "剪鸡画面"), candidate("crab", 2, "剪蟹画面")]
		: [candidate(assetId, adjustment ? 2 : 0, segment.meaning + "画面")];
	const index = {
		queryStatus: "succeeded",
		publishRevision: `fixture-publication-${publication}`,
		candidates,
		matches: candidates.map(({ assetId, ranges }) => ({
			assetId,
			publishRevision: publishedRunId,
			segmentId: ranges[0].rangeId,
			skuId,
			sourceFingerprint: `fingerprint-${assetId}`,
		})),
	};
	const key = JSON.stringify([
		projectId,
		taskId,
		copyRevision,
		segment.id,
		window,
		input.replaceSource,
	]);
	const result = await selectSemanticSegment({
		scope: { projectId, taskId, copyRevision },
		segment,
		manuscript: input.manuscript,
		window,
		prior: selectionCheckpoints.get(key),
		checkpoint: (receipt) => selectionCheckpoints.set(key, receipt),
		signal: new AbortController().signal,
		skill: { version: "11", body: "固定模型回包测试。" },
		search: async () =>
			food && foodSearch === "index-error" ? { queryStatus: "failed" } : index,
		readIndex: async () =>
			food && foodSearch === "index-error" ? { queryStatus: "failed" } : index,
		inspect: (currentIndex, source) =>
			semanticSource({
				index: currentIndex,
				source,
				current: () => true,
				validateContinuousRange: ({ assetId, fromSec, toSec }) => {
					const [range] = candidates.find(
						(row) => row.assetId === assetId,
					).ranges;
					assert.ok(fromSec >= range.sourceIn && toSec <= range.sourceOut);
					return [range.rangeId];
				},
			}),
		readFrames: async ({ asset: { assetId }, times }) => {
			frameReads.push({ segmentId: segment.id, assetId, publishedRunId });
			if (food && foodSearch === "frame-error" && times.includes(2.15))
				throw Object.assign(new Error("剪鱼候选取帧失败"), {
					code: "FRAMES_NOT_FOUND",
				});
			return times.map((time) => ({
				requestedAtSec: time,
				frameAtSec: time,
				frameRef: `${publishedRunId}/${assetId}/${time}`,
				bytes: Buffer.from([1, 2, 3]),
			}));
		},
		decide: async ({ context: { activeTarget, feedback, images, searched, toolError } }) => {
			if (!searched && !toolError) return { action: "clip_search", terms: [] };
			if (toolError) return { action: "resolve", outcome: "blocked", detail: toolError.detail };
			const framesOf = (id) => images.filter(({ assetId }) => assetId === id);
			const read = ({ assetId, ranges }, offsets) => ({
				action: "get_frames",
				assetId,
				times: offsets.map((offset) => ranges[0].sourceIn + offset),
				supplement: false,
			});
			if (food && activeTarget.id === "fish") {
				const unread = candidates.find(
					({ assetId }) => !framesOf(assetId).length,
				);
				return unread && !feedback
					? read(unread, [0.15, 0.35])
					: {
							action: "resolve",
							outcome: "missing",
							detail: "已核对授权区间，未找到剪鱼实拍。",
						};
			}
			const target = food
				? candidates.find(({ assetId }) => assetId === activeTarget.id)
				: candidates[0];
			const {
				assetId,
				ranges: [range],
			} = target;
			const evidence = framesOf(assetId);
			return evidence.length
				? {
						action: "resolve",
						outcome: "covered",
						pictures: [
							{
								assetId,
								sourceIn: range.sourceIn,
								sourceOut: range.sourceOut,
								description: range.description,
								reason: "固定回包中的已核对帧",
								evidenceIds: evidence.map(({ id }) => id),
							},
						],
					}
				: read(target, [0.1, 0.3]);
		},
	});
	if (!food) assert.equal(result.selection.coverage[0]?.status, "covered");
	selectionTraces.push({
		segmentId: segment.id,
		targetId,
		trace: result.trace,
	});
	await route.fulfill({ json: { ...result, skillFingerprint } });
}

async function durable(page, projectId) {
	return page.evaluate(async (projectId) => {
		const read = ({ name, store, key }) =>
			new Promise((resolve, reject) => {
				const request = indexedDB.open(name);
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const db = request.result;
					if (!db.objectStoreNames.contains(store)) return resolve(undefined);
					const table = db.transaction(store).objectStore(store);
					const result = key ? table.get(key) : table.getAll();
					result.onsuccess = () => {
						db.close();
						resolve(result.result);
					};
					result.onerror = () => {
						db.close();
						reject(result.error);
					};
				};
			});
		const [data, project, chats] = await Promise.all([
			read({ name: "opencut-ad-storyboards", store: "storyboardWrites" }),
			read({
				name: "video-editor-projects",
				store: "projects",
				key: projectId,
			}),
			read({ name: "opencut-ad-conversations", store: "chats" }),
		]);
		const runs =
			data?.filter(
				(row) =>
					row?.projectId === projectId && row?.operationId && row?.request,
			) ?? [];
		const versions =
			data?.filter(
				(row) =>
					row?.format === "semantic-cut-v1" &&
					row.arrangement.projectId === projectId,
			) ?? [];
		const operationIds = new Set(runs.map(({ operationId }) => operationId));
		const publications =
			data?.filter(
				(row) =>
					row?.number && operationIds.has(row.operationId) && !row?.format,
			) ?? [];
		const messages =
			chats?.flatMap((chat) =>
				chat.messages.filter((message) => message.projectId === projectId),
			) ?? [];
		return {
			versions,
			publications,
			runs,
			messages,
			scenes: project?.scenes ?? [],
		};
	}, projectId);
}

const replies = (page) => page.locator('[data-role="assistant"]');
const recovery = (page) =>
	page.getByRole("button", { name: "恢复项目任务" }).last();
async function send(page, text) {
	const field = page.getByLabel("给剪辑 Agent 发消息");
	await field.fill(text);
	await field.press("Enter");
}
async function waitForReply(page, state, text) {
	await page.waitForFunction(
		({ state, text }) => {
			const last = [...document.querySelectorAll('[data-role="assistant"]')].at(
				-1,
			);
			return (
				last?.getAttribute("data-state") === state &&
				last.textContent.includes(text)
			);
		},
		{ state, text },
		{ timeout: 60000 },
	);
}
async function enableCodex(page) {
	await page.getByRole("button", { name: "AI 服务", exact: true }).click();
	await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
}
async function stopBeforeSecondSegment(page, start) {
	blockInitialSecondSegment = {
		entered: Promise.withResolvers(),
		release: Promise.withResolvers(),
	};
	await start();
	await reached(
		blockInitialSecondSegment.entered,
		"second segment was never requested",
	);
	await page.getByRole("button", { name: "停止回复" }).click();
	await waitForReply(page, "stopped", "已停止");
	blockInitialSecondSegment.release.resolve();
	blockInitialSecondSegment = undefined;
}
function countCards(state, number) {
	return state.messages.filter(
		({ semanticCard }) => semanticCard?.number === number,
	).length;
}

let first;
let second;
let foodPage;
try {
	first = await context.newPage();
	const projects = await first.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	assert.ok(projects?.ok(), `fixture projects page returned HTTP ${projects?.status()}`);
	await first.getByRole("button", { name: "创建第一个项目" }).click();
	await first.waitForURL("**/editor/**");
	const editorUrl = first.url();
	const projectId = new URL(editorUrl).pathname.split("/").at(-1);
	firstProjectId = projectId;
	await enableCodex(first);
	await send(first, "文案：\n" + copy);
	await waitForReply(first, "done", "采用稿已保存");

	await stopBeforeSecondSegment(first, () =>
		send(first, productionQuery),
	);
	const stopped = await durable(first, projectId);
	assert.equal(stopped.versions.length, 0);
	assert.equal(stopped.runs.length, 1);
	assert.deepEqual(
		stopped.runs[0].selections.map(({ segmentId }) => segmentId),
		["s1"],
	);
	const operationId = stopped.runs[0].operationId;
	const sceneId = stopped.runs[0].sceneId;
	assert.ok(!stopped.scenes.some((scene) => scene.id === sceneId));
	assert.equal(prepared.length, 1);
	assert.deepEqual(
		frameReads.map(({ segmentId }) => segmentId),
		["s1"],
	);

	await first.reload({ waitUntil: "domcontentloaded" });
	newTasksEnabled = false;
	closedEntryCheck = Promise.withResolvers();
	const stoppedCallCount = selectionCalls.length;
	await recovery(first).click();
	await reached(closedEntryCheck, "recovery did not check the closed creation entry");
	await recovery(first).waitFor();
	closedEntryCheck = undefined;
	assert.equal(selectionCalls.length, stoppedCallCount);
	assert.deepEqual((await durable(first, projectId)).versions, []);
	newTasksEnabled = true;
	await stopBeforeSecondSegment(first, () => recovery(first).click());
	const unchanged = selectionTraces[1];
	assert.deepEqual(
		unchanged.trace.find(({ tool }) => tool === "checkpoint_resume")?.targetIds,
		[unchanged.targetId],
	);
	assert.deepEqual(
		frameReads.map(({ segmentId }) => segmentId),
		["s1"],
	);
	assert.deepEqual(
		(await durable(first, projectId)).runs[0].selections,
		stopped.runs[0].selections,
	);
	publication = 2;

	// Abort the IDB version transaction after native scene save. Two tabs then retry that same operation.
	await first.evaluate(() => {
		window.__opencutConcurrencyFixture.abortPublication = true;
	});
	await recovery(first).click();
	await first.waitForFunction(
		() => window.__opencutConcurrencyFixture.publicationAborts === 1,
	);
	await recovery(first).waitFor();
	const unpublished = await durable(first, projectId);
	const republished = selectionTraces[2];
	assert.deepEqual(
		republished.trace.find(({ tool }) => tool === "checkpoint_resume")
			?.targetIds,
		[],
	);
	assert.deepEqual(
		frameReads.map(({ segmentId, publishedRunId }) => [
			segmentId,
			publishedRunId,
		]),
		[
			["s1", "fixture-index-1"],
			["s1", "fixture-index-2"],
			["s2", "fixture-index-1"],
		],
	);
	assert.equal(unpublished.versions.length, 0);
	assert.equal(unpublished.publications.length, 0);
	assert.equal(
		unpublished.scenes.filter((scene) => scene.id === sceneId).length,
		1,
	);
	newTasksEnabled = false;
	const savedSceneCallCount = selectionCalls.length;
	second = await context.newPage();
	await second.goto(editorUrl, { waitUntil: "domcontentloaded" });
	await recovery(second).waitFor();
	await first.evaluate(() => {
		window.__opencutConcurrencyFixture.holdRecovery = true;
	});
	await recovery(first).click();
	await first.waitForFunction(
		() =>
			typeof window.__opencutConcurrencyFixture.releaseRecovery === "function",
	);
	await recovery(second).click();
	await second.waitForFunction(
		() => window.__opencutConcurrencyFixture.recoveryLocks.length === 1,
	);
	await recovery(second).waitFor();
	const [ownedLock, refusedLock] = await Promise.all(
		[first, second].map((page) =>
			page.evaluate(() =>
				window.__opencutConcurrencyFixture.recoveryLocks.at(-1),
			),
		),
	);
	assert.equal(ownedLock.acquired, true);
	assert.deepEqual(refusedLock, { name: ownedLock.name, acquired: false });
	assert.equal((await durable(second, projectId)).versions.length, 0);
	await first.evaluate(() =>
		window.__opencutConcurrencyFixture.releaseRecovery(),
	);
	await waitForReply(first, "done", "已保存视频 V1");
	await enableCodex(second);
	await second.getByRole("button", { name: "查看视频 V1" }).waitFor();
	const replayed = await durable(second, projectId);
	assert.equal(replayed.versions.length, 1);
	assert.equal(replayed.publications.length, 1);
	assert.equal(replayed.versions[0].operationId, operationId);
	assert.equal(replayed.versions[0].sceneId, sceneId);
	assert.equal(
		replayed.scenes.filter((scene) => scene.id === sceneId).length,
		1,
	);
	assert.equal(
		prepared.length,
		1,
		"recovery must reuse the adopted copy and segment plan",
	);
	assert.equal(countCards(replayed, 1), 1);
	assert.equal(selectionCalls.length, savedSceneCallCount);
	newTasksEnabled = true;

	// Both turns capture V1, request different candidates and reach the write lock together.
	competing = {
		waiting: [],
		entered: Promise.withResolvers(),
		release: Promise.withResolvers(),
	};
	await Promise.all([
		send(first, "把推荐画面换掉"),
		send(second, "把弹簧画面换掉"),
	]);
	await reached(
		competing.entered,
		"both edits did not reach candidate selection",
	);
	assert.deepEqual([...competing.waiting].sort(), ["s1", "s2"]);
	competing.release.resolve();
	competing = undefined;
	await first.getByRole("button", { name: "查看视频 V2" }).waitFor();
	await Promise.all([
		first
			.getByText(/已保存视频 V2/)
			.first()
			.waitFor(),
		second
			.getByText(/已保存视频 V2/)
			.first()
			.waitFor(),
	]);
	await first
		.getByText(/此任务已保存更新的视频版本/)
		.first()
		.waitFor();
	const raced = await durable(first, projectId);
	assert.equal(raced.versions.length, 2);
	assert.equal(raced.publications.length, 2);
	assert.equal(raced.scenes.length, replayed.scenes.length + 1);
	assert.equal(countCards(raced, 2), 1);
	assert.deepEqual(
		raced.versions.find((item) => item.number === 1),
		replayed.versions[0],
	);
	assert.deepEqual(
		raced.scenes.find((scene) => scene.id === sceneId),
		replayed.scenes.find((scene) => scene.id === sceneId),
	);
	const winner = raced.versions.find((item) => item.number === 2);
	const edits = raced.runs.filter((run) => run.edit?.baselineVersion === 1);
	assert.equal(new Set(edits.map(({ operationId }) => operationId)).size, 2);
	assert.deepEqual(edits.map((run) => run.edit.target.segmentId).sort(), [
		"s1",
		"s2",
	]);
	assert.equal(winner.edit.baselineVersion, 1);
	assert.equal(
		winner.segmentElements
			.flatMap((row) => row.pictures)
			.filter((picture) => picture.source.assetId.startsWith("alternate-"))
			.length,
		1,
	);

	// Drop only the next chat card transaction after publication. Recovery must redeliver, not regenerate.
	await first.reload({ waitUntil: "domcontentloaded" });
	await enableCodex(first);
	await first.getByRole("button", { name: "查看视频 V2" }).waitFor();
	await first.evaluate(() => {
		window.__opencutConcurrencyFixture.dropNextCard = 3;
	});
	await send(first, "回到 V1");
	await waitForReply(first, "error", "对话保存失败");
	const lost = await durable(first, projectId);
	assert.equal(lost.versions.length, 3);
	assert.equal(lost.publications.length, 3);
	assert.equal(countCards(lost, 3), 0);
	await second.reload({ waitUntil: "domcontentloaded" });
	await recovery(second).click();
	await second.getByRole("button", { name: "查看视频 V3" }).waitFor();
	const recovered = await durable(second, projectId);
	assert.equal(countCards(recovered, 3), 1);
	assert.deepEqual(recovered.scenes, lost.scenes);
	assert.deepEqual(recovered.versions, lost.versions);

	foodPage = await context.newPage();
	await foodPage.goto(editorUrl, { waitUntil: "domcontentloaded" });
	await foodPage.getByRole("button", { name: "查看视频 V3" }).waitFor();
	await foodPage.getByRole("button", { name: "新建项目", exact: true }).click();
	await foodPage.waitForURL(
		(url) => url.pathname.startsWith("/editor/") && url.href !== editorUrl,
	);
	const foodProjectId = new URL(foodPage.url()).pathname.split("/").at(-1);
	await enableCodex(foodPage);
	await send(foodPage, "文案：\n" + foodCopy);
	await waitForReply(foodPage, "done", "采用稿已保存");
	await send(foodPage, productionQuery);
	await waitForReply(foodPage, "done", "剪鱼候选取帧失败");
	const interrupted = await durable(foodPage, foodProjectId);
	const [foodRun] = interrupted.runs;
	assert.ok(foodRun);
	const [checked] = foodRun.selections;
	assert.deepEqual(
		checked.coverage.map(({ status }) => status),
		["covered", "blocked", "covered"],
	);
	assert.deepEqual(
		checked.pictures.map(({ source }) => source.assetId),
		["chicken", "crab"],
	);
	function assertNoFoodVersion(state) {
		assert.equal(state.versions.length, 0);
		assert.equal(state.publications.length, 0);
		assert.equal(countCards(state, 1), 0);
		assert.ok(!state.scenes.some(({ id }) => id === foodRun.sceneId));
		assert.ok(!captioned.includes(foodProjectId));
	}
	assertNoFoodVersion(interrupted);

	foodSearch = "index-error";
	await foodPage.reload({ waitUntil: "domcontentloaded" });
	await foodPage.getByRole("button", { name: "继续制作" }).last().click();
	await waitForReply(foodPage, "done", "素材查询未返回可用发布索引");
	const staleIndex = await durable(foodPage, foodProjectId);
	assertNoFoodVersion(staleIndex);
	assert.deepEqual(staleIndex.runs[0].selections, [checked]);
	assert.equal(staleIndex.runs[0].operationId, foodRun.operationId);
	assert.ok(
		staleIndex.runs[0].selectionTraces.food.trace.some(
			({ code }) => code === "INDEX_UNAVAILABLE",
		),
	);

	foodSearch = "confirmed-missing";
	await foodPage.getByRole("button", { name: "继续制作" }).last().click();
	await waitForReply(foodPage, "done", "初剪待补，已保存视频 V1");
	await foodPage
		.getByText(/未找到剪鱼实拍/)
		.first()
		.waitFor();
	const completed = await durable(foodPage, foodProjectId);
	assert.equal(completed.versions.length, 1);
	assert.equal(completed.publications.length, 1);
	assert.equal(countCards(completed, 1), 1);
	const [foodVersion] = completed.versions;
	assert.equal(foodVersion.operationId, foodRun.operationId);
	assert.equal(foodVersion.sceneId, foodRun.sceneId);
	const [{ selection: foodSelection }] = foodVersion.arrangement.segments;
	assert.deepEqual(foodSelection.pictures, checked.pictures);
	assert.deepEqual(
		foodSelection.coverage.map(({ status }) => status),
		["covered", "missing", "covered"],
	);
	assert.equal(
		completed.scenes.filter(({ id }) => id === foodRun.sceneId).length,
		1,
	);
	assert.equal(captioned.filter((id) => id === foodProjectId).length, 1);

	console.log(
		JSON.stringify({
			projectId,
			operationId,
			sceneId,
			stoppedSegments: stopped.runs[0].selections.map(
				({ segmentId }) => segmentId,
			),
			recovery: {
				versions: replayed.versions.length,
				cards: countCards(replayed, 1),
				matchingScenes: 1,
				lockOwner: ownedLock.acquired,
				lockContender: refusedLock.acquired,
				creationStop: { heldUnwrittenRun: true, reconciledSavedScene: true },
			},
			competing: edits.map((run) => ({
				operationId: run.operationId,
				target: run.edit.target.segmentId,
				published: winner.operationId === run.operationId,
			})),
			lostDelivery: {
				version: 3,
				cardsBefore: countCards(lost, 3),
				cardsAfter: countCards(recovered, 3),
			},
			technicalRecovery: {
				projectId: foodProjectId,
				operationId: foodRun.operationId,
				afterFrameError: {
					versions: interrupted.versions.length,
					coverage: checked.coverage,
				},
				afterIndexError: {
					versions: staleIndex.versions.length,
					evidenceRetained: true,
				},
				afterRecovery: {
					versions: completed.versions.length,
					coverage: foodSelection.coverage,
				},
			},
			selectionCalls,
			frameReads,
		}),
	);
} catch (error) {
	for (const page of [first, second, foodPage].filter(Boolean))
		console.error(
			(
				await replies(page)
					.allTextContents()
					.catch(() => [])
			)
				.join("\n")
				.slice(-5000),
		);
	throw error;
} finally {
	blockInitialSecondSegment?.release.resolve();
	competing?.release.resolve();
	await context.close();
	await browser.close();
}
