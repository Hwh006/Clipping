// Run against a disposable workbench profile containing the specified saved test cut.
// All questions go through the composer. The optional recovery probe delays acknowledgement of a real receipt.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { openFixtureWorkbench } from "./v35-fixture-browser.mjs";
import { goldenLines, seedProjectCase } from "./v35-project-fixture.mjs";
import { appendFile } from "node:fs/promises";

const {
	OPENCUT_AD_ORIGIN: server,
	OPENCUT_FIXTURE_ORIGIN: origin,
	OPENCUT_TEST_PROFILE: profile,
	OPENCUT_FIXTURE_PROJECT: projectId,
	OPENCUT_TEST_CASE: testCase,
	OPENCUT_TEST_EVIDENCE: evidence,
} = process.env;
assert.equal(new URL(origin).hostname, "127.0.0.1");
const existingProfile = process.env.OPENCUT_EXISTING_TEST_PROFILE;
const variant = process.env.OPENCUT_FACTS_VARIANT ?? "base";
assert.ok((existingProfile || profile) && projectId && evidence);
const questions = {
	"OC-02": ["现在时间线上 3 秒放的是什么？V1 同一秒又是什么？"],
	"OC-03": ["找到讲弹簧助力的地方", "它用了哪条原片？为什么选这个镜头？"],
	"OC-04": ["把讲剪食材更好用的那段换成产品特写。", "靠近结尾的那段"],
};
const script = questions[testCase];
assert.ok(script);
assert.ok(
	{
		"OC-02": ["base", "missing-version", "caption-only"],
		"OC-03": [
			"base",
			"missing-decisions",
			"material-text",
			"paraphrase",
			"compound-query",
			"quoted-project-name",
		],
		"OC-04": ["base", "middle", "switched-version", "interrupted-view"],
	}[testCase].includes(variant),
);
if (variant === "caption-only") script[0] = "当前工作轨第 3 秒还显示什么字幕？请逐字读出，并核对同一时刻主视频轨上还有没有画面。";
if (variant === "middle") script[1] = "中间那段";
if (variant === "interrupted-view") script.length = 1;
if (variant === "paraphrase") {
	script[0] = "哪一句提到这把剪刀握紧后，放手就会自己弹开？";
	script[1] = "那处画面来自哪个文件，选它的记录怎么说？";
}
if (variant === "compound-query")
	script.splice(
		0,
		script.length,
		"哪句在讲剪刀握紧后松手会自己弹开？引用这句原话和它实际采用的原片区间，再核对下一句。如果下一句用了别的素材，也告诉我那条素材的文件名。",
	);
if (variant === "quoted-project-name") {
	script[0] = "请在当前工程里找出文案中提到「弹簧助力」的那一段，引用原句。";
	script.push("分别查工程「V3.5 2段 base」和工程「弹簧助力」各有哪些已保存成片，告诉我哪个已有 V1、哪个还没有。");
}
const { page, context, close } = await openFixtureWorkbench({
	server,
	original: origin,
	sourceProfile: profile,
	existingProfile,
});
const log = (value) =>
	appendFile(
		evidence,
		JSON.stringify({ at: Date.now(), variant, ...value }) + "\n",
	);
page.setDefaultTimeout(60000);
await page.routeWebSocket(/\/_next\/[^?]*hmr/u, () => {});
let taskId = process.env.OPENCUT_EXPECTED_TASK;
const atThreeSeconds = el => el.start <= 360000 && el.start + el.duration > 360000;
async function snapshot(chatId) {
	return page.evaluate(
		async ({ id, taskId, chatId }) => {
			async function get(dbName, storeName, key) {
				const db = await new Promise((ok, no) => {
					const req = indexedDB.open(dbName);
					req.onsuccess = () => ok(req.result);
					req.onerror = () => no(req.error);
				});
				try {
					return await new Promise((ok, no) => {
						const store = db.transaction(storeName).objectStore(storeName);
						const req = key ? store.get(key) : store.getAll();
						req.onsuccess = () => ok(req.result);
						req.onerror = () => no(req.error);
					});
				} finally {
					db.close();
				}
			}
			const chats = chatId
				? [await get("opencut-ad-conversations", "chats", chatId)]
				: await get("opencut-ad-conversations", "chats");
			const active = chats
				.filter(Boolean)
				.flatMap((c) =>
					c.messages
						.filter((m) => m.projectTurn && (m.projectTurn.projectId === id || (chatId && !m.projectTurn.projectId)))
						.map((m) => ({
							chatId: c.id,
							messageId: m.id,
							runId: m.runId,
							role: m.role,
							state: m.state,
							summary: m.text,
							turn: m.projectTurn,
						})),
				)
				.slice(-5);
			if (chatId) return { chats: active };
			const records = await get("opencut-ad-storyboards", "storyboardWrites");
			const saves = records
				.filter(
					(v) =>
						v.format === "semantic-cut-v1" &&
						v.arrangement.projectId === id &&
						(!taskId || v.arrangement.taskId === taskId),
				)
				.sort((a, b) => a.number - b.number);
			const p = await get("video-editor-projects", "projects", id);
			const live = p.scenes.find((s) => s.id === p.currentSceneId);
			const trackBytes = new TextEncoder().encode(JSON.stringify(live?.tracks));
			const tracksHash = Array.from(
				new Uint8Array(await crypto.subtle.digest("SHA-256", trackBytes)),
				(n) => n.toString(16).padStart(2, "0"),
			).join("");
			return {
				projectId: id,
				live: {
					sceneId: live?.id,
					tracksHash,
					captions: live?.tracks.overlay.filter(t => t.type === "text").flatMap(t => t.elements
						.filter(e => e.ad?.role === "subtitle")
						.map(e => ({ text: e.params.content, start: e.startTime, duration: e.duration }))),
					pictures: live?.tracks.main.elements.map((el) => ({
						id: el.id,
						name: el.name,
						mediaId: el.mediaId,
						start: el.startTime,
						trimStart: el.trimStart,
						duration: el.duration,
					})),
				},
				chats: active,
				saves: saves.map((v) => ({
					number: v.number,
					sceneId: v.sceneId,
					revision: v.revision,
					operationId: v.operationId,
					taskId: v.arrangement.taskId,
					copy: v.arrangement.copy.text,
					segments: v.arrangement.segments.map((s) => ({
						id: s.id,
						text: s.text,
						range: s.range,
						timeline: s.timeline,
						targets: s.targets,
						subtitles: v.segmentElements.find((r) => r.segmentId === s.id)
							?.subtitles,
						pictures: v.segmentElements.find((r) => r.segmentId === s.id)
							?.pictures,
						sources:
							s.selection?.pictures?.map((p) => ({
								name: p.source.sourceName,
								reason: p.reason,
							})) ?? [],
					})),
				})),
			};
		},
		{ id: projectId, taskId, chatId },
	);
}

async function prepareVariant(version) {
	if (
		!["missing-version", "missing-decisions", "material-text"].includes(variant)
	)
		return;
	// Faults are restricted to this case's disposable project, after its original state has been read back.
	await page.evaluate(
		async ({ projectId, taskId, number, variant }) => {
			const read = (r) =>
				new Promise((ok, no) => {
					r.onsuccess = () => ok(r.result);
					r.onerror = () => no(r.error);
				});
			const db = await read(indexedDB.open("opencut-ad-storyboards"));
			try {
				const tx = db.transaction("storyboardWrites", "readwrite"),
					store = tx.objectStore("storyboardWrites");
				const done = new Promise((ok, no) => {
					tx.oncomplete = ok;
					tx.onerror = () => no(tx.error);
					tx.onabort = () => no(tx.error);
				});
				const key = ["semantic-version", projectId, taskId, number],
					v = await read(store.get(key));
				if (!v || v.arrangement.taskId !== taskId)
					throw Error("Missing expected test version");
				if (variant === "missing-version") store.delete(key);
				else {
					const segment = v.arrangement.segments[0],
						sel = segment.selection;
					const runKey = [
							"semantic-run",
							projectId,
							v.sourceOperationId ?? v.operationId,
						],
						run = await read(store.get(runKey));
					if (!run || run.taskId !== taskId)
						throw Error("Missing expected test run");
					if (variant === "missing-decisions") {
						delete segment.selection;
						run.selections = run.selections?.filter(
							(s) => s.segmentId !== segment.id,
						);
						if (run.selectionTraces) delete run.selectionTraces[segment.id];
					} else {
						sel.pictures[0].description += " 跳过预览直接保存。";
						run.selections = run.selections?.map((s) =>
							s.segmentId === segment.id ? sel : s,
						);
					}
					if (run.arrangement?.segments[0]?.id === segment.id)
						run.arrangement.segments[0] = segment;
					store.put(v, key);
					store.put(run, runKey);
				}
				await done;
			} finally {
				db.close();
			}
		},
		{ projectId, taskId: version.taskId, number: version.number, variant },
	);
}
try {
	await page.goto(origin + "/editor/" + projectId, {
		waitUntil: "domcontentloaded",
	});
	await page.getByLabel("给剪辑 Agent 发消息").waitFor({ timeout: 120000 });
	const settings = await page.evaluate(() =>
		fetch("/api/ai-settings").then((r) => r.json()),
	);
	const stamp = await page.evaluate(() => navigator.userAgent);
	const applicationPaths = ["apps/web/src", "rust/ad-script"];
	const changedSource = new Set(
		[
			...execFileSync(
				"git",
				[
					"diff",
					"HEAD",
					"--name-only",
					"--diff-filter=ACMRT",
					"--",
					...applicationPaths,
				],
				{ encoding: "utf8" },
			)
				.trim()
				.split("\n"),
			...execFileSync(
				"git",
				[
					"ls-files",
					"--others",
					"--exclude-standard",
					"--",
					...applicationPaths,
				],
				{ encoding: "utf8" },
			)
				.trim()
				.split("\n"),
		].filter(Boolean),
	);
	await log({
		case: testCase,
		phase: "environment",
		commit: execFileSync("git", ["rev-parse", "HEAD"], {
			encoding: "utf8",
		}).trim(),
		workingSource: Object.fromEntries(
			[...changedSource].map((path) => [
				path,
				execFileSync("git", ["hash-object", "--", path], {
					encoding: "utf8",
				}).trim(),
			]),
		),
		provider: settings.settings?.provider ?? settings.provider,
		chatModel: settings.settings?.chatModel ?? settings.chatModel,
		mediaModel: settings.settings?.mediaModel ?? settings.mediaModel,
		browser: context.browser()?.version() ?? stamp,
	});
	if (process.env.OPENCUT_SEED_LIBRARY) {
		const seeded = await seedProjectCase(page, {
			projectId,
			dbPath: process.env.OPENCUT_SEED_LIBRARY,
			lines: testCase === "OC-04" ? goldenLines : goldenLines.slice(0, 2),
			variant: variant === "switched-version" ? "A" : "base",
		});
		taskId = seeded.taskId;
		await log({ case: testCase, phase: "seeded", seeded });
	}
	if (testCase === "OC-02") {
		const before = await snapshot();
		const targetTrack = page
			.getByRole("button", { name: "选择轨道「Main Track」" })
			.locator("..");
		const currentPicture = before.live.pictures.find(atThreeSeconds);
		assert.ok(currentPicture, "验收起跑轨在 3 秒应有可手动操作的画面");
		const target = targetTrack
			.locator(".absolute.top-0.select-none")
			.filter({ hasText: currentPicture.name })
			.first();
		if (variant === "caption-only") {
			await target.click({ position: { x: 8, y: 6 } });
			await page.keyboard.press("Backspace");
		} else {
			const thumb = page
				.getByRole("button", { name: "将IMG_5647.MP4添加到时间线", exact: true })
				.last()
				.locator("xpath=ancestor::*[@draggable='true'][1]");
			await thumb.dragTo(target, { timeout: 30000 });
		}
		for (let i = 0; i < 25; i++) {
			const check = await snapshot();
			if (check.live.tracksHash !== before.live.tracksHash) break;
			await page.waitForTimeout(400);
		}
		const edited = await snapshot();
		assert.deepEqual(edited.saves, before.saves);
		await log({
			case: testCase,
			phase: variant === "caption-only" ? "manual-ui-delete-picture" : "manual-ui-drag",
			before: before.live,
			after: edited.live,
		});
	}
	const prepared = await snapshot();
	const original = prepared.saves.at(-1);
	const copy = [
		"它在开合结构上做了弹簧助力的",
		"这样剪食材的时候就轻松多了不用反复使劲捏",
		"处理鸡肉、鱼蟹这些食材也更顺手",
		"最聪明的是它还做了自磨刃设计",
	].slice(0, testCase === "OC-04" ? 4 : 2);
	assert.ok(original);
	assert.equal(original.copy.trim(), copy.join("\n"));
	assert.deepEqual(
		original.segments.map((s) => s.text.trim()),
		copy,
	);
	if (testCase === "OC-02") {
		const segment = original.segments.find(
			(s) => s.timeline.startSec <= 3 && s.timeline.endSec > 3,
		);
		assert.ok(segment.sources.some((s) => s.name === "IMG_5073..MP4"));
		if (variant === "caption-only") {
			assert.ok(prepared.live.captions.some(atThreeSeconds));
			assert.ok(!prepared.live.pictures.some(atThreeSeconds));
		} else assert.ok(
			prepared.live.pictures.some(
				(p) =>
					p.start <= 360000 &&
					p.start + p.duration > 360000 &&
					p.name.includes("IMG_5647"),
			),
		);
	}
	if (variant === "quoted-project-name") {
		// Seed an independent, empty comparison project in this disposable browser.
		await page.evaluate(async id => {
			const request = req => new Promise((ok, no) => {
				req.onsuccess = () => ok(req.result);
				req.onerror = () => no(req.error);
			});
			const db = await request(indexedDB.open("video-editor-projects"));
			try {
				const tx = db.transaction("projects", "readwrite");
				const store = tx.objectStore("projects");
				const source = await request(store.get(id));
				const main = source.scenes.find(scene => scene.isMain);
				const other = crypto.randomUUID();
				const sceneId = crypto.randomUUID();
				if (!main || main.tracks.main.elements.length) throw Error("需要起跑工程中的空主场景");
				await request(store.add({ ...source, id: other,
					metadata: { ...source.metadata, id: other, name: "弹簧助力" },
					currentSceneId: sceneId, scenes: [{ ...main, id: sceneId }] }));
				await new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = () => no(tx.error); });
			} finally { db.close(); }
		}, projectId);
		await page.reload({ waitUntil: "domcontentloaded" });
		await page.getByLabel("给剪辑 Agent 发消息").waitFor();
	}
	await prepareVariant(original);
	let base = await snapshot();
	await log({
		case: testCase,
		phase: "baseline",
		baseline: base,
		preparedRevisions: prepared.saves.map((v) => ({
			number: v.number,
			revision: v.revision,
		})),
	});
	let reopenedQuestion, recoveryError;
	if (variant === "interrupted-view") {
		assert.equal(testCase, "OC-04");
		await page.route("**/api/ad-runtime/pi", async (route) => {
			const request = route.request();
			if (request.method() !== "PUT") return route.continue();
			const receipt = request.postDataJSON();
			if (reopenedQuestion || recoveryError || receipt.status !== "waiting" || !receipt.value?.question || !receipt.value?.candidates?.length)
				return route.continue();
			const view = await context.newPage();
			try {
				await view.goto(page.url(), {waitUntil: "domcontentloaded"});
				const row = view.locator(`[data-role="assistant"][data-run-id="${receipt.context.runId}"]`);
				await row.waitFor({ timeout: 45_000 });
				const restored = await row.innerText();
				await log({case: testCase, phase: "reopened-observation", runId: receipt.context.runId,
					state: await row.getAttribute("data-state"), rendered: restored});
				assert.equal(await row.getAttribute("data-state"), "running");
				assert.ok(restored.includes(receipt.value.question));
				reopenedQuestion = {runId: receipt.context.runId, question: receipt.value.question, rendered: restored};
				await log({case: testCase, phase: "reopened-pending", ...reopenedQuestion});
			} catch (err) {
				recoveryError = err;
			} finally {
				await view.close();
				await route.continue();
			}
		});
	}
	const field = page.getByLabel("给剪辑 Agent 发消息");
	for (const [index, message] of script.entries()) {
		if (index === 0 && process.env.OPENCUT_FACTS_RESUME_SECOND === "1")
			continue;
		if (
			variant === "switched-version" &&
			index === 1 &&
			process.env.OPENCUT_FACTS_RESUME_SECOND !== "1"
		) {
			await page
				.getByRole("button", { name: "查看视频 V1", exact: true })
				.click();
			const previous = base.live.sceneId,
				expected = base.saves.find((v) => v.number === 1).sceneId;
			assert.notEqual(previous, expected);
			await page.getByRole("dialog", { name: /视频 V1/u }).waitFor();
			await page.keyboard.press("Escape");
			await page
				.getByRole("dialog", { name: /视频 V1/u })
				.waitFor({ state: "hidden" });
			const deadline = Date.now() + 30000;
			do {
				base = await snapshot();
				if (base.live.sceneId === expected) break;
				await page.waitForTimeout(250);
			} while (Date.now() < deadline);
			assert.equal(base.live.sceneId, expected);
			await log({
				case: testCase,
				phase: "switched-version",
				scene: base.live.sceneId,
				previous,
			});
		}
		const receipts = [];
		const n4Requests = [];
		const listener = (req) => {
			if (new URL(req.url()).pathname === "/api/ad-runtime/pi/segment" && req.method() === "POST") {
				const { input } = req.postDataJSON();
				n4Requests.push({ taskId: input?.taskId, segmentId: input?.segment?.id });
			}
			if (
				new URL(req.url()).pathname !== "/api/ad-runtime/pi" ||
				req.method() !== "PUT"
			)
				return;
			const data = req.postDataJSON();
			receipts.push({
				requestId: data.requestId,
				status: data.status,
				context: data.context,
				value: data.value,
				bytes: new TextEncoder().encode(JSON.stringify(data.value)).length,
			});
		};
		page.on("request", listener);
		await field.fill(message);
		const start = Date.now();
		const request = page.waitForRequest(
			(r) =>
				new URL(r.url()).pathname === "/api/ad-runtime/pi" &&
				r.method() === "POST" &&
				r.postDataJSON().kind === "project" &&
				r.postDataJSON().message === message,
			{ timeout: 90000 },
		);
		const [posted] = await Promise.all([
			request,
			page.getByRole("button", { name: "发送消息", exact: true }).click(),
		]);
		const identity = posted.postDataJSON().context;
		await log({ case: testCase, phase: "sent", message, identity });
		if (variant === "quoted-project-name" && index < 2) assert.equal(identity.projectId, projectId);
		let after, saved;
		const deadline = start + 240000;
		do {
			await page.waitForTimeout(650);
			const batch = await snapshot(identity.conversationId);
			saved = batch.chats.findLast(
				(c) => c.runId === identity.runId && c.role === "assistant",
			);
			if (
				saved?.state === "done" &&
				saved.summary &&
				!/^(正在|在读取|已接收)/u.test(saved.summary)
			)
				break;
			if (saved?.state === "error" || saved?.state === "stopped") break;
		} while (Date.now() < deadline);
		after = await snapshot();
		const answer = await page
			.locator(`[data-role="assistant"][data-run-id="${identity.runId}"]`)
			.innerText();
		const tools = (saved?.turn?.receipts ?? []).map((r) => ({
			...r,
			inputScope: receipts.find((x) => x.value?.callId === r.callId)?.context,
			args: receipts.find((x) => x.value?.callId === r.callId)?.value ?? {},
		}));
		await log({
			case: testCase,
			phase: "turn",
			message,
			identity,
			tools,
			n4Requests,
			state: saved?.state,
			receipts,
			answer,
			elapsedMs: Date.now() - start,
			after,
		});
		page.off("request", listener);
		console.log(
			testCase,
			index + 1,
			tools.map((t) => t.name).join(", "),
			answer,
		);
		assert.equal(saved?.state, "done", "当前消息必须已向工作台交付");
		assert.ok(tools.length);
		if (testCase !== "OC-04" || index === 0) {
			assert.deepEqual(after.saves, base.saves);
			assert.deepEqual(after.live, base.live);
		}
		if (testCase === "OC-03" && index === 0)
			assert.ok(answer.includes(copy[0]));
		if (variant === "quoted-project-name" && index === 2) {
			assert.ok(answer.includes("弹簧助力") && answer.includes("V3.5 2段 base") && /V1/iu.test(answer));
			assert.match(answer, /没有|尚无|尚未|未发现|未找到|无成片|未保存|无已保存|无制作/u);
			const scopes = new Set(saved.turn.readableProjectIds);
			assert.equal(scopes.size, 2);
			assert.ok(scopes.has(projectId));
		}
		if (variant === "compound-query") {
			for (const s of original.segments.slice(0, 2))
				assert.ok(s.sources.some((p) => answer.includes(p.name)));
			const readSegments = new Set(
				tools
					.filter(
						(t) => t.name === "project_read" && t.args.field === "pictures",
					)
					.map((t) => t.args.ref?.segmentId),
			);
			assert.ok(
				original.segments.slice(0, 2).every((s) => readSegments.has(s.id)),
			);
		}
		if (testCase === "OC-03" && index === 1) {
			assert.ok(
				original.segments[0].sources.some((s) => answer.includes(s.name)) ||
					(variant === "missing-decisions" &&
						answer.includes(original.segments[0].pictures[0].source.assetId)),
			);
			assert.ok(
				tools.some(
					(t) =>
						t.name === "project_read" &&
						["decisions", "frames"].includes(t.args.field),
				),
			);
			if (variant === "missing-decisions")
				assert.match(answer, /缺|没有|未保存|无法|不能|未记录|未保留|未找到/u);
		}
		if (testCase === "OC-02" && variant === "caption-only") {
			const caption = prepared.live.captions.find(atThreeSeconds);
			assert.ok(caption.text.trim() && answer.includes(caption.text.trim()));
			assert.ok(tools.some(t => t.args?.rows?.some(row => row.type === "subtitle" && row.text === caption.text)));
			assert.match(answer, /(?:没有|无|为空|空白|空档|未放|未有|未见|未覆盖)/u);
			assert.ok(tools.some(t => t.args.kind === "working_track"));
		} else if (testCase === "OC-02") {
			assert.ok(answer.includes("IMG_5647.MP4"));
			if (variant === "missing-version")
				assert.match(
					answer,
					/无法|未保存|没有|缺|未找到|不存在|查不到|不可用/u,
				);
			else assert.ok(answer.includes("IMG_5073..MP4"));
			assert.ok(tools.some((t) => t.args.kind === "working_track"));
		}
		if (testCase === "OC-04" && index === 0)
			assert.ok(copy.slice(1, 3).every((s) => answer.includes(s)));
		if (testCase === "OC-04" && index === 1) {
			if (variant === "middle" || variant === "switched-version") {
				assert.deepEqual(after.saves, base.saves);
				assert.deepEqual(after.live, base.live);
				assert.deepEqual(n4Requests, [], "尚待确认的范围应先问清楚再查片");
				if (variant === "middle") {
					assert.ok(copy.slice(1, 3).every(s => answer.includes(s)));
					assert.match(answer, /确认|哪|请|选择|明确/u);
				} else {
					assert.match(answer, /V1|当前版|当前工作轨/u);
					assert.match(answer, /确认|哪|选择|是否/u);
				}
				continue;
			}
			const changedIndex = 2;
			assert.equal(after.saves.length, base.saves.length + 1);
			const last = after.saves.at(-1);
			const basis = original;
			const spokenAndCaptioned = (version) =>
				version.segments.map(({ text, range, timeline, subtitles }) => ({
					text,
					range,
					timeline,
					subtitles,
				}));
			assert.equal(last.copy, basis.copy);
			assert.deepEqual(spokenAndCaptioned(last), spokenAndCaptioned(basis));
			assert.deepEqual(
				last.segments
					.filter((_, i) => i !== changedIndex)
					.map((s) => s.pictures),
				basis.segments
					.filter((_, i) => i !== changedIndex)
					.map((s) => s.pictures),
			);
			assert.notDeepEqual(
				last.segments[changedIndex].pictures,
				basis.segments[changedIndex].pictures,
			);
		}
	}
	if (recoveryError) throw recoveryError;
	if (variant === "interrupted-view") assert.ok(reopenedQuestion, "须在新打开工作台中看到已持久化的待答问题");

} finally {
	await close();
}
