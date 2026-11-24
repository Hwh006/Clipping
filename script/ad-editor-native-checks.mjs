import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const ffmpeg =
	process.env.FFMPEG_PATH ||
	fileURLToPath(
		new URL(
			"../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/ffmpeg",
			import.meta.url,
		),
	);

export async function sendEditorMessage(page, message, result) {
	const done = page.locator('[data-role="assistant"][data-state="done"]');
	const index = await done.count();
	const box = page.getByLabel("给剪辑 Agent 发消息");
	await box.fill(message);
	await box.press("Enter");
	try {
		await done.nth(index).getByText(result).waitFor({ timeout: 30000 });
	} catch (error) {
		throw Error(
			message +
				"，实际回复：" +
				(await page.locator('[data-role="assistant"]').allInnerTexts()).join(
					" | ",
				),
			{ cause: error },
		);
	}
}
function frameAt(path, at) {
	return execFileSync(
		ffmpeg,
		[
			"-v",
			"error",
			"-ss",
			String(at),
			"-i",
			path,
			"-frames:v",
			"1",
			"-pix_fmt",
			"rgb24",
			"-f",
			"hash",
			"-hash",
			"sha256",
			"-",
		],
		{ encoding: "utf8" },
	).trim();
}
export async function verifyNativeSubtitle({ page, projectId, draft, record }) {
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const project = () =>
		record(page, "video-editor-projects", "projects", projectId);
	const before = await read();
	const row = before.receipt.shots[1];
	assert.ok(row.subtitles[0].elementId);
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	await sendEditorMessage(
		page,
		"把第二镜字幕改成『用后冲洗』，先给我看看",
		/待应用/,
	);
	assert.deepEqual(await read(), before);
	const scene = (await project()).scenes.find(
		(scene) => scene.id === before.sceneId,
	);
	await sendEditorMessage(
		page,
		"把第二镜字幕改成『用后冲洗』",
		/字幕已改为「用后冲洗」/,
	);
	const after = await read();
	assert.equal(after.shots[1].subtitle, "用后冲洗");
	assert.equal(after.receipt.shots[1].subtitles[0].text, "用后冲洗");
	assert.equal(
		after.receipt.shots[1].subtitles[0].elementId,
		row.subtitles[0].elementId,
	);
	assert.notEqual(after.receipt.revision, before.receipt.revision);
	assert.equal(after.revision, before.revision + 1);
	assert.deepEqual(after.initial, before.initial);
	const changed = (await project()).scenes.find(
		(scene) => scene.id === after.sceneId,
	);
	assert.deepEqual(changed.tracks.main, scene.tracks.main);
	assert.equal(
		changed.tracks.overlay
			.flatMap((t) => t.elements)
			.find((el) => el.id === row.subtitles[0].elementId).params.content,
		"用后冲洗",
	);
	const ops = await record(page, "opencut-ad-runtime", "operations");
	assert.equal(
		ops.filter(
			(o) =>
				o.receipt.name === "timeline_update_subtitle" &&
				o.receipt.status === "completed",
		).length,
		1,
	);
}
export async function verifyNativeExport({
	context,
	page,
	projectId,
	draft,
	record,
	installFixtures,
}) {
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const projectUrl = page.url();
	const second = await context.newPage();
	await installFixtures(second, true);
	await second.goto(projectUrl);
	await second.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const initial = await read();
	const scene = initial.sceneId;
	async function download(button, concurrent) {
		const link = page.waitForEvent("download", { timeout: 90000 });
		await page.getByRole("button", { name: button, exact: true }).click();
		if (concurrent) await concurrent();
		return (await link).path();
	}
	async function open() {
		await page.getByRole("button", { name: "导出", exact: true }).click();
	}
	await open();
	await page.getByText(/第 1 镜待补/).waitFor();
	assert.equal(
		await record(page, "opencut-confirmed-ad-exports", "jobs", [
			projectId,
			scene,
		]),
		undefined,
	);
	const x = await download("确认版本并导出", async () => {
		await page.waitForFunction(
			async ({ p, s }) => {
				const db = await new Promise((resolve) => {
					const r = indexedDB.open("opencut-confirmed-ad-exports");
					r.onsuccess = () => resolve(r.result);
				});
				const value = await new Promise((resolve) => {
					const r = db.transaction("jobs").objectStore("jobs").get([p, s]);
					r.onsuccess = () => resolve(r.result);
				});
				db.close();
				return value?.id;
			},
			{ p: projectId, s: scene },
		);
		await sendEditorMessage(
			second,
			"把第二镜字幕改成『YYYYYYYY』",
			/字幕已改为「YYYYYYYY」/,
		);
	});
	const after = await read();
	assert.equal(after.shots[1].subtitle, "YYYYYYYY");
	const job = await record(page, "opencut-confirmed-ad-exports", "jobs", [
		projectId,
		scene,
	]);
	assert.equal(job.state, "rendered");
	assert.equal(job.revision, initial.receipt.revision);
	assert.ok(job.operationId);
	assert.notEqual(after.receipt.revision, job.revision);
	await page.reload();
	await page.getByRole("button", { name: "导出", exact: true }).waitFor();
	await open();
	const repeated = await download("按已确认版本导出");
	await open();
	await page
		.getByRole("button", { name: "重新确认当前时间线与导出设置" })
		.click();
	const y = await download("确认版本并导出");
	const at = initial.receipt.shots[1].start + 0.5;
	const fx = frameAt(x, at),
		fr = frameAt(repeated, at),
		fy = frameAt(y, at);
	assert.equal(fx, fr);
	assert.notEqual(fx, fy);
	assert.equal((await read()).shots[1].subtitle, "YYYYYYYY");
	console.log(
		JSON.stringify({
			t: at,
			revisionX: job.revision,
			revisionY: after.receipt.revision,
			x: fx,
			y: fy,
		}),
	);
	await second.close();
}

export async function verifyDraftCase({ page, projectId, record, scenario }) {
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const base = "请制作验收剪刀标准款的广告分镜，侧重使用演示，主推剪辣椒";
	const keep = "用后冲洗。";
	const original = "剪辣椒。剪辣椒。" + keep;
	const literal = "，文案：「" + original + "」，必须保留「" + keep + "」";
	const cases = {
		"draft-user": [base + literal],
		"draft-optimize": [base + literal + "，请优化文案，目标时长为6秒"],
		"draft-supplied": [base, "文案：「" + original + "」"],
		"draft-compose": [base, "没有文案"],
		"draft-script": [
			base +
				"，按已有脚本起草。\n0–1.5s 画面：剪辣椒；字幕：一剪成段；标签：动作/剪辣椒\n1.5–3s 画面：钻石打孔；字幕：待补画面；标签：动作/打孔",
		],
	};
	const messages = cases[scenario];
	for (const [i, message] of messages.entries())
		await sendEditorMessage(
			page,
			message,
			i === messages.length - 1 ? /已新建脚本/ : /现成的广告文案/,
		);
	const [draft] = await record(page, "opencut-ad-storyboards", "tasks");
	assert.equal(draft.revision, 1);
	assert.equal(draft.projectId, projectId);
	const allEvents = await record(page, "opencut-ad-runtime", "events");
	const events = allEvents.filter((event) => event.type === "tool_started");
	const copyCalls = allEvents.filter(
		(event) =>
			event.type === "model_task_started" && event.callId?.endsWith("/copy"),
	);
	assert.equal(
		copyCalls.length,
		["draft-optimize", "draft-compose"].includes(scenario) ? 1 : 0,
	);
	assert.equal(events[0].name, "clip_search");
	assert.equal(events[1].name, "storyboard_draft");
	assert.deepEqual(
		events.slice(2, -1).map((event) => event.name),
		draft.shots.map(() => "clip_search"),
	);
	assert.equal(events.at(-1).name, "storyboard_save");
	assert.ok(
		draft.shots.every(
			(s) => s.search.queryId && s.search.runId === events[0].runId,
		),
	);
	if (scenario === "draft-script") {
		assert.deepEqual(
			draft.shots.map((s) => s.subtitle),
			["一剪成段", "待补画面"],
		);
		assert.equal(draft.shots[0].candidateIds[0], "published-clip");
		assert.deepEqual(draft.shots[1].candidateIds, []);
	} else {
		const expected =
			scenario === "draft-compose"
				? "剪辣椒"
				: scenario === "draft-optimize"
					? "剪辣椒。" + keep
					: original;
		assert.equal(draft.adoptedCopy.text, expected);
		assert.equal(draft.shots.map((s) => s.voiceover).join(""), expected);
	}
	const card = page
		.getByRole("button", { name: "查看分镜脚本", exact: true })
		.last();
	await card.waitFor();
	await page.reload({ waitUntil: "domcontentloaded" }).catch(async (error) => {
		if (!String(error).includes("ERR_ABORTED")) throw error;
		await page.waitForLoadState("domcontentloaded");
	});
	await card.click();
	await page
		.getByRole("dialog", { name: "分镜脚本" })
		.getByRole("table")
		.waitFor();
	console.log(
		scenario,
		JSON.stringify({
			draft: draft.id,
			revision: draft.revision,
			queries: draft.shots.map((s) => s.search.queryId),
			source: draft.adoptedCopy?.source,
		}),
	);
}

export async function verifyExportOutcome({
	page,
	projectId,
	record,
	scenario,
	draft,
}) {
	const { sceneId } = await record(
		page,
		"opencut-ad-storyboards",
		"tasks",
		draft.id,
	);
	let downloads = 0;
	page.on("download", () => downloads++);
	if (scenario === "export-failure")
		await page.evaluate(() => {
			const original = URL.createObjectURL.bind(URL);
			URL.createObjectURL = (blob) =>
				original(
					blob instanceof Blob &&
						!(blob instanceof File) &&
						blob.type === "video/mp4"
						? new Blob(["invalid frame"], { type: "video/mp4" })
						: blob,
				);
		});
	await page.getByRole("button", { name: "导出", exact: true }).click();
	await page
		.getByRole("button", { name: "确认版本并导出", exact: true })
		.click();
	if (scenario === "export-cancel")
		await page.getByRole("button", { name: "取消", exact: true }).click();
	const state = scenario === "export-cancel" ? "cancelled" : "failed";
	const deadline = Date.now() + 60000;
	let job;
	do {
		job = await record(page, "opencut-confirmed-ad-exports", "jobs", [
			projectId,
			sceneId,
		]);
		if (job?.state === state || Date.now() >= deadline) break;
		await delay(100);
	} while (true);
	assert.equal(downloads, 0);
	assert.equal(job?.state, state);
	assert.ok(job.detail);
}

export async function verifySplitReplacement({
	page,
	projectId,
	draft,
	record,
}) {
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const readProject = () =>
		record(page, "video-editor-projects", "projects", projectId);
	const original = await read();
	const timeline = page.getByLabel("时间线", { exact: true });
	await timeline
		.getByText(/剪刀剪辣椒|剪刀.mp4/)
		.first()
		.click();
	const time = page.getByTitle("点击编辑时间").first();
	await time.click();
	const edit = page.locator("input.font-mono:visible").first();
	await edit.fill("00:00:04:00");
	await edit.press("Enter");
	await page.keyboard.press("s");
	let split;
	const deadline = Date.now() + 18000;
	do {
		split = await read();
		if (split.receipt.shots[1].segments.length === 2) break;
		await delay(100);
	} while (Date.now() < deadline);
	assert.equal(
		split.receipt.shots[1].segments.length,
		2,
		"native split must keep both real element IDs in the same shot",
	);
	const [left, right] = split.receipt.shots[1].segments;
	assert.equal(right.start, 4);
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const baseline = await readProject();
	await sendEditorMessage(
		page,
		"第二镜后半段换成剪肉，先给我看看",
		new RegExp(right.elementId),
	);
	assert.deepEqual(await read(), split);
	assert.deepEqual((await readProject()).scenes, baseline.scenes);
	await page
		.getByRole("button", { name: "查看分镜脚本", exact: true })
		.last()
		.click();
	const board = page.getByRole("dialog", { name: "分镜脚本" });
	await board.getByRole("button", { name: "确认换片方案" }).click();
	await board
		.getByRole("button", { name: "确认换片方案" })
		.waitFor({ state: "hidden" });
	const applied = await read();
	assert.notEqual(applied.receipt.revision, split.receipt.revision);
	const [newLeft, newRight] = applied.receipt.shots[1].segments;
	assert.deepEqual(left, newLeft);
	assert.equal(newRight.clipId, "meat-clip");
	assert.equal(newRight.start, right.start);
	assert.notEqual(newRight.elementId, right.elementId);
	assert.deepEqual(applied.receipt.shots[0], split.receipt.shots[0]);
	assert.deepEqual(applied.initial, original.initial);
	console.log(
		"split replacement",
		JSON.stringify({
			right: right.elementId,
			from: right.start,
			to: right.start + right.duration,
			newId: newRight.elementId,
			source: [newRight.sourceIn, newRight.sourceOut],
		}),
	);
}

export async function verifyManualEdits({ page, projectId, draft, record }) {
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	async function waitForReceipt(matches) {
		const end = Date.now() + 15000;
		let task;
		do {
			task = await read();
			if (matches(task)) return task;
			await delay(120);
		} while (Date.now() < end);
		throw Error(
			"原生保存后未得到预期的逐镜回执：" + JSON.stringify(task?.receipt?.shots),
		);
	}
	async function seek(value) {
		await page.getByTitle("点击编辑时间").first().click();
		const input = page.locator("input.font-mono:visible").first();
		await input.fill(value);
		await input.press("Enter");
	}
	const original = await read();
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	await sendEditorMessage(
		page,
		"把第二镜字幕改成『第一轮』",
		/字幕已改为「第一轮」/,
	);
	const first = await read();
	const add = page.getByRole("button", { name: /将.*添加到时间线/ }).first();
	await seek("00:00:00:01");
	await add.click({ force: true });
	const filled = await waitForReceipt((t) => !t.receipt.shots[0].gap);
	assert.equal(filled.receipt.shots[0].id, original.receipt.shots[0].id);
	assert.equal(filled.receipt.shots[0].segments.length, 1);
	const sameScene = (
		await record(page, "video-editor-projects", "projects", projectId)
	).scenes.find((s) => s.id === filled.sceneId);
	assert.equal(
		sameScene.tracks.main.elements.some(
			(el) => el.id === filled.receipt.shots[0].segments[0].elementId,
		),
		true,
	);
	await seek("00:59:59:00");
	await add.click({ force: true });
	const inserted = await waitForReceipt((t) =>
		t.receipt.shots.some((s) => s.id.startsWith("manual-")),
	);
	const shot = inserted.receipt.shots.find((s) => s.id.startsWith("manual-"));
	assert.notEqual(shot.id, original.receipt.shots[0].id);
	await sendEditorMessage(
		page,
		"把第二镜字幕改成『第二轮』",
		/字幕已改为「第二轮」/,
	);
	const after = await read();
	assert.notEqual(after.receipt.revision, first.receipt.revision);
	assert.equal(after.shots[1].subtitle, "第二轮");
	assert.deepEqual(after.initial, original.initial);
	await page.reload({ waitUntil: "commit", timeout: 90000 });
	await page.getByText("请核对分镜。", { exact: true }).waitFor();
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const reloaded = await read();
	assert.deepEqual(reloaded.receipt, after.receipt);
	const savedProject = await record(
		page,
		"video-editor-projects",
		"projects",
		projectId,
	);
	await page.evaluate(() => {
		const save = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (value, ...args) {
			if (
				this.transaction.db.name === "video-editor-projects" &&
				this.name === "projects" &&
				JSON.stringify(value.scenes).includes("保存故障字幕")
			) {
				throw new DOMException("注入工程保存失败", "QuotaExceededError");
			}
			return save.call(this, value, ...args);
		};
	});
	const replies = page.locator('[data-role="assistant"]');
	const count = await replies.count();
	const box = page.getByLabel("给剪辑 Agent 发消息");
	await box.fill("把第二镜字幕改成『保存故障字幕』");
	await box.press("Enter");
	await replies
		.nth(count)
		.getByText(/保存失败|存储|空间|故障|失败/)
		.first()
		.waitFor();
	const failed = await read();
	assert.deepEqual(failed, after);
	assert.deepEqual(
		(await record(page, "video-editor-projects", "projects", projectId)).scenes,
		savedProject.scenes,
	);
}

export async function verifyCompoundAndStaleOrder({
	page,
	context,
	projectId,
	draft,
	record,
	installFixtures,
}) {
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const first = await read();
	const message = "把第二镜字幕改成『一并修改』，再把第二镜移到第一镜";
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	await sendEditorMessage(page, message, /请核对两个变化/);
	const apply = page.getByRole("button", { name: "确认调整顺序", exact: true });
	await apply.waitFor();
	assert.deepEqual(await read(), first);
	const second = await context.newPage();
	await installFixtures(second, true);
	await second.goto(page.url(), { waitUntil: "domcontentloaded" });
	const target = second
		.getByLabel("时间线", { exact: true })
		.getByText(/剪刀剪辣椒|剪刀.mp4/)
		.last();
	await target.waitFor();
	const bounds = await target.boundingBox();
	const x = bounds.x + Math.min(10, bounds.width / 2),
		y = bounds.y + bounds.height / 2;
	await second.mouse.move(x, y);
	await second.mouse.down();
	await second.mouse.move(x + 68, y, { steps: 12 });
	await second.mouse.up();
	const deadline = Date.now() + 18000;
	let changed;
	do {
		changed = await read();
		if (changed.receipt.revision !== first.receipt.revision) break;
		await delay(120);
	} while (Date.now() < deadline);
	assert.notEqual(
		changed.receipt.revision,
		first.receipt.revision,
		"原生时间线拖动应保存新修订",
	);
	await apply.click();
	await page
		.getByText(/脚本已更新，请重新预览|时间线已被修改/)
		.first()
		.waitFor();
	assert.deepEqual(await read(), changed);
	await second.close();
	await page.reload({ waitUntil: "commit", timeout: 90000 });
	await page.getByText("请核对分镜。", { exact: true }).waitFor();
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	const currentOrder = changed.receipt.shots.map((s) => s.id);
	const sourceIndex = changed.receipt.shots.findIndex(
		(s) => s.subtitles?.length === 1,
	);
	assert.ok(sourceIndex >= 0, JSON.stringify(changed.receipt.shots));
	const targetIndex = sourceIndex === 0 ? currentOrder.length - 1 : 0;
	assert.notEqual(sourceIndex, targetIndex);
	const renewed =
		"把第" +
		(sourceIndex + 1) +
		"镜字幕改成『一并修改』，再把第" +
		(sourceIndex + 1) +
		"镜移到第" +
		(targetIndex + 1) +
		"镜";
	await sendEditorMessage(page, renewed, /请核对两个变化/);
	await apply.click();
	try {
		await apply.waitFor({ state: "hidden", timeout: 10000 });
	} catch (error) {
		throw Error(
			"确认预览后未关闭：" +
				(
					await page
						.locator('[role="status"],[data-sonner-toast],.ad-alert')
						.allInnerTexts()
				).join(" | ") +
				" " +
				JSON.stringify(changed.receipt.shots),
			{ cause: error },
		);
	}
	const after = await read();
	const expected = [...currentOrder];
	expected.splice(targetIndex, 0, ...expected.splice(sourceIndex, 1));
	assert.deepEqual(
		after.receipt.shots.map((s) => s.id),
		expected,
	);
	assert.equal(after.receipt.shots[targetIndex].subtitles[0].text, "一并修改");
	console.log(
		"C09.4/C12.2",
		JSON.stringify({
			before: first.receipt.revision,
			manual: changed.receipt.revision,
			confirmed: after.receipt.revision,
			order: expected,
		}),
	);
	assert.deepEqual(after.initial, first.initial);
}

export async function verifyGenerationRecovery({
	page,
	projectId,
	draft,
	record,
	generation,
	projectBefore,
	scenario,
}) {
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const project = () =>
		record(page, "video-editor-projects", "projects", projectId);
	const operations = () => record(page, "opencut-ad-runtime", "operations");
	async function until(label, check) {
		const deadline = Date.now() + 30000;
		do {
			const result = await check();
			if (result) return result;
			await delay(75);
		} while (Date.now() < deadline);
		throw Error(
			label + " / " + (await page.locator("body").innerText()).slice(-1500) +
				" " +
				JSON.stringify(
					(await operations()).map((o) => [
						o.receipt.status,
						o.receipt.value,
						o.receipt.message,
					]),
				),
		);
	}
	const stale = scenario === "recover-stale";
	const reserved = scenario === "recover-reserved";
	const written = stale || scenario === "recover-written";
	await page.evaluate(
		({ written, reserved }) => {
			const put = IDBObjectStore.prototype.put;
			IDBObjectStore.prototype.put = function (value, ...args) {
				const isReserved =
					this.transaction.db.name === "opencut-ad-storyboards" &&
					this.name === "tasks" &&
					value.generationOperationId;
				const isNative =
					this.transaction.db.name === "video-editor-projects" &&
					this.name === "projects" &&
					value.scenes?.some((s) => s.tracks.main.adGeneration);
				if (
					reserved
						? isNative
						: isReserved && (written ? value.receipt : !value.receipt)
				) {
					const tx = this.transaction;
					const request = put.call(this, value, ...args);
					request.addEventListener("success", () => tx.abort(), { once: true });
					return request;
				}
				return put.call(this, value, ...args);
			};
		},
		{ written, reserved },
	);
	await generation.click();
	const op = await until("未读取到中断记录", async () =>
		(await operations()).find((op) => op.receipt.status === "unknown"),
	);
	const interrupted = await read(),
		before = await project();
	const sceneId = op.input.sceneId;
	assert.ok(sceneId);
	assert.deepEqual(op.receipt.confirmationSource.kind, "button");
	assert.equal(
		before.scenes.length,
		projectBefore.scenes.length + (written ? 1 : 0),
	);
	if (written || reserved)
		assert.equal(interrupted.generationOperationId, op.operationId);
	else assert.deepEqual(interrupted, draft);
	const url = page.url();
	await page.route("**/__recovery_test", (route) =>
		route.fulfill({ contentType: "text/html", body: "<title>Offline</title>" }),
	);
	await page.goto(new URL("/__recovery_test", url).href, {
		waitUntil: "commit",
	});
	if (stale) {
		const changed = structuredClone(before);
		const scene = changed.scenes.find((s) => s.id === sceneId);
		const gap = scene.tracks.overlay
			.flatMap((t) => t.elements)
			.find((e) => e.ad?.role === "gap");
		gap.ad.reason = "另一窗口已经编辑";
		await record(page, "video-editor-projects", "projects", projectId, changed);
	}
	await page.goto(url, { waitUntil: "commit", timeout: 90000 });
	const result = await until("未读取到自动恢复记录", async () =>
		(await operations()).find(
			(o) =>
				o.operationId === op.operationId &&
				o.receipt.businessResult === (stale ? "conflict" : "success"),
		),
	);
	const after = await project(),
		updated = await read();
	assert.equal(after.scenes.length, projectBefore.scenes.length + 1);
	assert.equal(after.scenes.filter((s) => s.id === sceneId).length, 1);
	assert.equal(
		(await operations()).filter((o) => o.receipt.name === "timeline_generate")
			.length,
		1,
	);
	if (stale) {
		assert.match(result.receipt.value, /当前修订/);
		assert.deepEqual(updated, interrupted);
		assert.ok(
			JSON.stringify(after.scenes.find((s) => s.id === sceneId)).includes(
				"另一窗口已经编辑",
			),
		);
	} else {
		assert.equal(updated.receipt.sceneId, sceneId);
		assert.equal(updated.generationOperationId, op.operationId);
		assert.equal(updated.receipt.revision, result.receipt.value.revision);
		assert.equal(updated.revision, draft.revision + 2);
		assert.equal(updated.versions.length, 1);
		assert.equal(updated.versions[0].operationId, op.operationId);
		if (written) {
			await page.getByRole("button", { name:"查看分镜脚本 V1", exact:true }).waitFor();
			assert.equal(await page.getByRole("button", { name:"查看分镜脚本 V1", exact:true }).count(), 1);
		}
	}
	console.log(
		"C19.6",
		JSON.stringify({
			scenario,
			projectId,
			sceneId,
			operationId: op.operationId,
			before: before.scenes.length,
			after: after.scenes.length,
			outcome: result.receipt.businessResult,
			originalStoryboard: draft.revision,
			finalStoryboard: updated.revision,
		}),
	);
}

export async function verifyTargetedDraft({ page, projectId, draft, record }) {
	const read = () => record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const queries = [];
	page.on("request", (req) => {
		if (new URL(req.url()).pathname.endsWith("/find_clips"))
			queries.push(req.postDataJSON());
	});
	await page.keyboard.press("Escape");
	await page.getByLabel("AI 服务", { exact: true }).selectOption("local");
	await sendEditorMessage(
		page,
		"把第二镜字幕改成『干净收好』",
		/第二镜|第 2 镜|已更新|改稿已保存/,
	);
	const text = await read();
	assert.deepEqual(text.shots[0], draft.shots[0]);
	assert.equal(text.shots[1].subtitle, "干净收好");
	assert.equal(queries.length, 0);
	assert.deepEqual(text.shots[1].candidateIds, draft.shots[1].candidateIds);
	await sendEditorMessage(
		page,
		"把第二镜的画面换成剪肉",
		/第二镜|第 2 镜|已更新|改稿已保存/,
	);
	const visual = await read();
	assert.deepEqual(visual.shots[0], draft.shots[0]);
	assert.equal(visual.shots[1].visual, "剪肉");
	assert.deepEqual(visual.shots[1].candidateIds, ["meat-clip"]);
	assert.equal(queries.length, 1);
	assert.match(queries[0].criteria.description, /剪肉/);
	const variants = [
		[
			"把第二镜标签改成动作/剪肉、细节/刀刃",
			/改稿已保存/,
			(task) =>
				assert.ok(
					task.shots[1].tagRequirements?.includes("细节/刀刃") ||
						task.shots[1].tags.includes("细节/刀刃"),
				),
		],
		[
			"把第二镜时长改成2秒",
			/改稿已保存/,
			(task) => assert.equal(task.shots[1].duration, 2),
		],
		[
			"第二镜这一次临时用白柄规格",
			/其他镜头沿用原规格/,
			(task) => assert.equal(task.shots[1].skuId, "test-white"),
		],
	];
	for (const [message, reply, check] of variants) {
		const count = queries.length;
		await sendEditorMessage(page, message, reply);
		const changed = await read();
		check(changed);
		assert.deepEqual(changed.shots[0], draft.shots[0]);
		assert.equal(queries.length, count + 1, message);
		assert.equal(queries.at(-1).shotId, draft.shots[1].id);
	}
	assert.equal(queries.at(-1).targetSkuId, "test-white");
	assert.deepEqual(queries[1].criteria.tags, ["动作/剪肉", "细节/刀刃"]);
	assert.equal(
		(await record(page, "video-editor-projects", "projects", projectId)).scenes
			.length,
		1,
	);
	console.log(
		"C09.1",
		JSON.stringify({
			draft: draft.id,
			revisions: [draft.revision, text.revision, visual.revision],
			queries: queries.map((q) => [q.shotId, q.targetSkuId, q.criteria]),
		}),
	);
}

export async function verifyDeniedGeneration({
	page,
	context,
	projectId,
	draft,
	record,
	installFixtures,
}) {
	const other = await context.newPage();
	await installFixtures(other, true);
	await other.goto(page.url(), { waitUntil: "commit" });
	await other
		.getByRole("banner", { name: "项目栏" })
		.getByRole("button", { name: "新建项目", exact: true })
		.click();
	await other.waitForURL(
		(url) =>
			url.pathname.startsWith("/editor/") && !url.pathname.endsWith(projectId),
	);
	const B = new URL(other.url()).pathname.split("/").at(-1);
	await other.getByLabel("AI 服务", { exact: true }).waitFor();
	await other.close();
	const project = (id) => record(page, "video-editor-projects", "projects", id);
	const before = [await project(projectId), await project(B)];
	const saved = await record(page, "opencut-ad-storyboards", "tasks", draft.id);
	const code = execFileSync(
		"bun",
		[
			"build",
			"src/components/editor/ad-workbench/editor-acceptance.fixture.ts",
			"--target",
			"browser",
		],
		{
			cwd: fileURLToPath(new URL("../apps/web/", import.meta.url)),
			encoding: "utf8",
		},
	);
	await page.route("**/__editor_authority_test.mjs", (r) =>
		r.fulfill({ contentType: "text/javascript", body: code }),
	);
	const observed = await page.evaluate(
		async ({ A, B, draft }) => {
			const { runEditorTool, issueEditorConfirmation } =
				await import("/__editor_authority_test.mjs");
			const target = {
				name: "timeline_generate",
				entry: "chat",
				projectId: A,
				runId: crypto.randomUUID(),
				input: {
					projectId: A,
					storyboardId: draft.id,
					storyboardRevision: draft.revision,
					sceneId: crypto.randomUUID(),
					allowed: draft.shots.map((s) => ({
						shotId: s.id,
						candidateIds: s.selectedIds ?? s.candidateIds,
					})),
				},
			};
			let writes = 0;
			const execute = async () => {
				writes++;
				throw Error("被拒请求进入了时间线写入");
			};
			function invoke(spec, confirmation) {
				return runEditorTool({
					...spec,
					callId: crypto.randomUUID(),
					operationId: crypto.randomUUID(),
					confirmation,
					execute,
				});
			}
			const source = {
				kind: "user-message",
				id: crypto.randomUUID(),
				text: "按当前这版生成",
			};
			const foreign = issueEditorConfirmation({ ...target, source });
			const origin = await invoke(
				{ ...target, projectId: B, input: { ...target.input, projectId: B } },
				foreign,
			);
			const scope = await invoke(
				{ ...target, input: { ...target.input, allowed: [] } },
				foreign,
			);
			let modelRejected = false;
			try {
				issueEditorConfirmation({
					...target,
					source: { kind: "assistant", id: "fake", text: "用户同意生成" },
				});
			} catch {
				modelRejected = true;
			}
			const model = await invoke(target, "model-generated-claim");
			const bare = await invoke(target);
			return {
				writes,
				modelRejected,
				status: [origin, scope, model, bare].map((row) => row.status),
			};
		},
		{ A: projectId, B, draft: saved },
	);
	assert.deepEqual(observed, {
		writes: 0,
		modelRejected: true,
		status: Array(4).fill("waiting_confirmation"),
	});
	const after = [await project(projectId), await project(B)];
	assert.deepEqual(
		after.map((p) => [p.scenes, p.adCutRevision]),
		before.map((p) => [p.scenes, p.adCutRevision]),
	);
	assert.deepEqual(
		await record(page, "opencut-ad-storyboards", "tasks", draft.id),
		saved,
	);
	console.log(
		"C11.4/.6/.7",
		JSON.stringify({
			A: projectId,
			B,
			sceneRevision: saved.receipt.revision,
			...observed,
		}),
	);
}
