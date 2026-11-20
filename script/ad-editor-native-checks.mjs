import assert from "node:assert/strict";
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
	await done.nth(index).getByText(result).waitFor({ timeout: 60000 });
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
	await page.getByLabel("对话引擎").selectOption("local");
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
	await page.getByLabel("对话引擎").selectOption("local");
	const projectUrl = page.url();
	const second = await context.newPage();
	await installFixtures(second, true);
	await second.goto(projectUrl);
	await second.getByLabel("对话引擎").selectOption("local");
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
	await page.getByLabel("对话引擎").selectOption("local");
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
	const events = (await record(page, "opencut-ad-runtime", "events")).filter(
		(e) => e.type === "tool_started",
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
	await page.waitForFunction(
		async ({ projectId, sceneId, state }) => {
			const db = await new Promise((resolve) => {
				const r = indexedDB.open("opencut-confirmed-ad-exports");
				r.onsuccess = () => resolve(r.result);
			});
			const job = await new Promise((resolve) => {
				const r = db
					.transaction("jobs")
					.objectStore("jobs")
					.get([projectId, sceneId]);
				r.onsuccess = () => resolve(r.result);
			});
			db.close();
			return job?.state === state;
		},
		{ projectId, sceneId, state },
		{ timeout: 60000 },
	);
	assert.equal(downloads, 0);
	const job = await record(page, "opencut-confirmed-ad-exports", "jobs", [
		projectId,
		sceneId,
	]);
	assert.equal(job.state, state);
	assert.ok(job.detail);
}
