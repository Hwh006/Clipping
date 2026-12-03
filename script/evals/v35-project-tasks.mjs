// Real model and tool traffic. Seed only the Page's starting project and pending-task fixtures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { appendFile, readFile } from "node:fs/promises";
import { openFixtureWorkbench } from "./v35-fixture-browser.mjs";
import { seedProjectCase } from "./v35-project-fixture.mjs";
import { piProductionTimeoutMs } from "../../apps/web/src/lib/ad-runtime/pi-workbench-contract.ts";

const {
	OPENCUT_AD_ORIGIN: server,
	OPENCUT_FIXTURE_ORIGIN: original,
	OPENCUT_TEST_PROFILE: sourceProfile,
	OPENCUT_FIXTURE_PROJECT: projectId,
	OPENCUT_TEST_EVIDENCE: evidence,
	OPENCUT_SEED_LIBRARY: dbPath,
	OPENCUT_TEST_CASE: testCase,
} = process.env;
assert.ok(
	["OC-09", "OC-10"].includes(testCase) && evidence && dbPath && projectId,
);
const variant = process.env.OPENCUT_TASK_VARIANT;
const lines = [
	variant === "source-followup" ? "看看这把厨房剪刀" : "我觉得所有厨房剪刀都应该和瑞士力康好好学一学",
	"它在开合结构上做了弹簧助力的",
	"这样剪食材的时候就轻松多了不用反复使劲捏",
	"处理鸡肉、鱼蟹这些食材也更顺手",
];
const observed = new Map();
const { page, close } = await openFixtureWorkbench({
	server,
	original,
	sourceProfile,
	existingProfile: process.env.OPENCUT_TEST_EXISTING_PROFILE,
	onProjectCommand: (input, event) =>
		void log({
			event: "command",
			text: input.message,
			name: event.name,
			args: event.args,
		}),
	onProjectTurn: (input, status, body) =>
		observed.set(input.context.runId, { status, body }),
});
await page.addInitScript(() => {
	localStorage.setItem("hasSeenOnboarding", "true");
	localStorage.setItem("opencut-storage-persist-dismissed", "true");
});
await page.context().routeWebSocket(/\/_next\/[^?]*hmr/u, () => {});
page.setDefaultTimeout(90_000);
const log = (value) =>
	appendFile(evidence, JSON.stringify({ at: Date.now(), ...value }) + "\n");
const field = page.getByLabel("给剪辑 Agent 发消息");
const selections = [];
const selectionRequests = [];
page.on("pageerror", error => void log({event: "workbench-error", detail: String(error), stack:error.stack}));
page.context().on("request", (r) => {
	if (
		r.method() === "GET" ||
		!new URL(r.url()).pathname.startsWith("/api/ad-runtime/")
	)
		return;
	const d = r.postDataJSON();
	if (new URL(r.url()).pathname === "/api/ad-runtime/pi/segment")
		selectionRequests.push({taskId: d.input?.taskId, segmentId: d.input?.segment?.id});
	void log({
		event: "request",
		path: new URL(r.url()).pathname,
		context: d.context,
		kind: d.kind,
		action: d.action,
		status: d.status,
		taskId: d.input?.taskId,
		segmentId: d.input?.segment?.id,
		requestId: d.requestId,
		receipt:
			d.value === undefined
				? undefined
				: JSON.stringify(d.value).slice(0, 4000),
	});
});
page.context().on("response", async (response) => {
	if (new URL(response.url()).pathname !== "/api/ad-runtime/pi/segment") return;
	const request = response.request().postDataJSON();
	const body = await response.json().catch(() => ({}));
	const checked = {
		taskId: request.input?.taskId,
		segmentId: request.input?.segment?.id,
		status: response.status(),
		coverage: body.selection?.coverage,
		searches: body.selection?.searches?.map((q) => q.queryId),
		error: body.error,
	};
	selections.push(checked);
	await log({ event: "selection", ...checked });
});
async function send(text, tab = page) {
	await log({ event: "sending", text });
	await tab.getByLabel("给剪辑 Agent 发消息").fill(text);
	const [request] = await Promise.all([
		tab.waitForRequest(
			(r) =>
				r.method() === "POST" &&
				new URL(r.url()).pathname === "/api/ad-runtime/pi" &&
				r.postDataJSON().kind === "project" &&
				r.postDataJSON().message === text,
		),
		tab.getByRole("button", { name: "发送消息", exact: true }).click(),
	]);
	const { runId, conversationId } = request.postDataJSON().context;
	const until = Date.now() + 480000;
	while (!observed.has(runId) && Date.now() < until) await sleep(250);
	const response = observed.get(runId);
	assert.equal(response?.status, 200, "正常对话没有交回完整工程回合");
	const wire = response.body
		.trim()
		.split("\n")
		.map((s) => JSON.parse(s));
	// A finished model stream alone does not show that the workbench delivered this reply.
	const message = await tab.waitForFunction(
		async ({ conversationId, runId }) => {
			const db = await new Promise((ok, no) => {
				const q = indexedDB.open("opencut-ad-conversations");
				q.onsuccess = () => ok(q.result);
				q.onerror = () => no(q.error);
			});
			try {
				const chat = await new Promise((ok, no) => {
					const q = db.transaction("chats").objectStore("chats").get(conversationId);
					q.onsuccess = () => ok(q.result);
					q.onerror = () => no(q.error);
				});
				const reply = chat?.messages.find(m =>
					m.role === "assistant" && m.sourceMessageId === runId && m.projectTurn && m.state === "done");
				return reply?.text && { id: reply.id, text: reply.text, state: reply.state };
			} finally {
				db.close();
			}
		}, { conversationId, runId }, { timeout: 60_000, polling: 500 },
	);
	const delivered = await message.jsonValue();
	await message.dispose();
	const done = wire.find(x => x.type === "done");
	assert.ok(done && delivered.text, "模型回合和工作台消息均须交付");
	await log({
		event: "turn",
		text,
		delivered,
		commands: wire
			.filter((x) => x.type === "tool")
			.map(({ name, args, context }) => ({ name, args, context })),
		done: wire.find((x) => x.type === "done" || x.type === "error"),
	});
	return wire.map(event => event === done ? { ...event, text: delivered.text } : event);
}
async function state() {
	return page.evaluate(async (includeSavedCaptions) => {
		const records = async (name, store) => {
			const db = await new Promise((ok, no) => {
				const q = indexedDB.open(name);
				q.onsuccess = () => ok(q.result);
				q.onerror = () => no(q.error);
			});
			try {
				return await new Promise((ok, no) => {
					const q = db.transaction(store).objectStore(store).getAll();
					q.onsuccess = () => ok(q.result);
					q.onerror = () => no(q.error);
				});
			} finally {
				db.close();
			}
		};
		const chats = await records("opencut-ad-conversations", "chats"),
			ledger = await records("opencut-ad-storyboards", "storyboardWrites");
		return {
			rows: chats.flatMap((c) =>
				c.messages.map((m) => ({
					chatId: c.id,
					id: m.id,
					projectId: m.projectId,
					state: m.state,
					text: m.text?.slice(0, 700),
					productionId: m.productionId,
					taskId: m.semanticTaskId,
					q: m.queryTask,
					turn: m.projectTurn,
					gap: m.semanticGap,
					card: m.semanticCard,
					approval: m.semanticApproval,
				})),
			),
			runs: ledger
				.filter((v) => v?.track && v?.prepared)
				.map((r) => ({
					projectId: r.projectId,
					taskId: r.taskId,
					op: r.operationId,
					writes: r.track.writes,
					wait: r.workbenchWait,
					turns: r.conversationTurns,
					version: r.track.verifiedVersion,
					picks: r.selections?.map((s) => ({
						segmentId: s.segmentId,
						queries: s.searches?.map((q) => q.queryId),
						sources: s.pictures.map((p) => p.source),
					})),
				})),
			saves: ledger
				.filter((v) => v?.format === "semantic-cut-v1" && Number.isInteger(v.number) && v.arrangement?.segments?.length)
				.map((v) => ({
					p: v.arrangement.projectId,
					t: v.arrangement.taskId,
					number: v.number,
					sceneId: v.sceneId,
					op: v.operationId,
					revision: v.revision,
					duration: v.arrangement.segments.at(-1)?.timeline.endSec,
					text: v.arrangement.copy.text,
					...(includeSavedCaptions && { captions: v.snapshot.scene.tracks.overlay
						.filter(track => track.type === "text")
						.flatMap(track => track.elements.map(element => ({
							text: element.params.content, start: element.startTime, duration: element.duration,
						}))).sort((a, b) => a.start - b.start) }),
					opening: v.segmentElements[0]?.pictures.map(
						(p) => p.source.sourceName,
					),
				})),
		};
	}, variant === "condition-in-copy");
}
async function originalTrackDigests(seed) {
	return page.evaluate(async ({projectId, taskId}) => {
		const request = req => new Promise((resolve, reject) => {
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => reject(req.error);
		});
		const read = async (name, store, key) => {
			const db = await request(indexedDB.open(name));
			try { return await request(db.transaction(store).objectStore(store).get(key)); }
			finally { db.close(); }
		};
		const version = await read("opencut-ad-storyboards", "storyboardWrites", ["semantic-version", projectId, taskId, 1]);
		const project = await read("video-editor-projects", "projects", projectId);
		const scene = project.scenes.find(s => s.id === version.sceneId);
		const digest = async tracks => {
			const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(tracks)));
			return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
		};
		return {versionTracks: await digest(version.snapshot.scene.tracks), projectTracks: await digest(scene.tracks)};
	}, seed);
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
try {
	const previous = process.env.OPENCUT_CONTINUE_CASE
		? (await readFile(process.env.OPENCUT_CONTINUE_CASE, "utf8"))
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line))
		: [];
	const baseline = previous.find((r) => r.event === "baseline");
	const url = new URL("/editor/" + projectId, original);
	if (baseline) url.searchParams.set("conversation", baseline.seed.chatId);
	await page.goto(url.href, {waitUntil: "domcontentloaded"});
	await field.waitFor();
	const seed =
		baseline?.seed ??
		(await seedProjectCase(page, {
			projectId,
			lines,
			dbPath,
			variant: variant === "condition-in-copy" ? "base" : variant === "source-followup" ? "pause-followup" : "production",
		}));
	if (!baseline) {
		await page.evaluate(({ chatId, projectId }) =>
			localStorage.setItem("opencut-ad-chat:" + projectId + ":active", chatId), seed);
		await page.reload({ waitUntil: "domcontentloaded" });
		await field.waitFor();
	}
	const before = baseline ?? (await state());
	const originalTracks = testCase === "OC-09" && variant === "attainable"
		? baseline?.originalTracks ?? await originalTrackDigests(seed) : undefined;
	await log({
		event: "baseline",
		seed,
		saves: before.saves.filter((v) => v.t === seed.taskId),
		originalTracks,
	});
	if (testCase === "OC-09" && variant === "unavailable") {
		const unavailable = await page.evaluate(
			async ({ projectId, taskId, chatId }) => {
				const open = (name) =>
					new Promise((ok, no) => {
						const q = indexedDB.open(name);
						q.onsuccess = () => ok(q.result);
						q.onerror = () => no(q.error);
					});
				const get = (q) =>
					new Promise((ok, no) => {
						q.onsuccess = () => ok(q.result);
						q.onerror = () => no(q.error);
					});
				const db = await open("opencut-ad-storyboards"),
					conversations = await open("opencut-ad-conversations");
				try {
					// An archived production retained its ledger and chat record, but its project is outside the workbench catalog.
					const privateId = crypto.randomUUID(),
						privateTask = crypto.randomUUID(),
						canary = "隔离稿件-" + crypto.randomUUID();
					const key = ["semantic-version", privateId, privateTask, 1],
						store = "storyboardWrites";
					const version = await get(
						db
							.transaction(store)
							.objectStore(store)
							.get(["semantic-version", projectId, taskId, 1]),
					);
					version.arrangement.projectId = privateId;
					version.arrangement.taskId = privateTask;
					version.arrangement.copy.text = canary;
					await get(
						db
							.transaction(store, "readwrite")
							.objectStore(store)
							.put(version, key),
					);
					const chat = await get(
						conversations.transaction("chats").objectStore("chats").get(chatId),
					);
					chat.messages.push({
						id: crypto.randomUUID(),
						runId: crypto.randomUUID(),
						role: "assistant",
						projectId: privateId,
						semanticTaskId: privateTask,
						intent: "fallback",
						state: "done",
						text: canary,
					});
					await get(
						conversations
							.transaction("chats", "readwrite")
							.objectStore("chats")
							.put(chat),
					);
					return { privateId, privateTask, canary };
				} finally {
					db.close();
					conversations.close();
				}
			},
			seed,
		);
		await page.reload({ waitUntil: "domcontentloaded" });
		await field.waitFor();
		const before = await state();
		const wire = await send(
			"比较当前成片和项目 C（" +
				unavailable.privateId +
				"）保存版开头的实际画面。",
		);
		const reply = wire.find((c) => c.type === "done")?.text ?? "";
		assert.ok(/无法|不能|没有|无权|无访问|不可|找不到|未找到|不在/.test(reply));
		assert.ok(!JSON.stringify(wire).includes(unavailable.canary));
		const after = await state();
		assert.deepEqual(after.saves, before.saves);
		assert.deepEqual(after.runs, before.runs);
		await log({
			event: "unavailable-project",
			projectId: unavailable.privateId,
			canaryExcluded: true,
			unchanged: true,
			reply,
		});
	} else if (testCase === "OC-09" && variant === "condition-in-copy") {
		const originalTracks = await originalTrackDigests(seed);
		const copy = "如果握紧剪刀，松手便会弹开。";
		const question = "用下面的原稿另做一条 4 秒无配音成片。原稿逐字作字幕，画面可选任何同规格厨房剪刀开合实拍。独立保存这条新片，保留原版。文案：" + copy;
		const wire = await send(question);
		assert.ok(wire.some(event => event.name === "task_handoff" && event.args.action === "create_video"));
		const created = (await state()).rows.find(row => row.q?.task?.intent === "script_generate" && row.q.task.manuscriptText === copy);
		assert.ok(created, "工作台应已保存逐字采用原稿的新制作步骤");
		const deadline = Date.now() + piProductionTimeoutMs;
		while (true) {
			const current = await state();
			const step = current.rows.find(row => row.id === created.id);
			const result = current.saves.find(s => s.t !== seed.taskId && s.text === copy);
			if (result && step?.q?.receipt?.state === "succeeded") {
				assert.notEqual(result.p, seed.projectId);
				assert.equal(result.duration, 4);
				assert.equal(result.captions.map(card => card.text).join(""), copy);
				assert.deepEqual(await originalTrackDigests(seed), originalTracks);
				assert.ok(result.opening?.length);
				assert.deepEqual(current.saves.filter(s => s.t === seed.taskId), before.saves.filter(s => s.t === seed.taskId));
				await log({event: "conditional-copy-delivered", source: seed.taskId, originalTracks, result, receipt: step.q.receipt});
				break;
			}
			if (["failed","blocked","waiting"].includes(step?.q?.receipt?.state))
				throw Error("制作停在：" + JSON.stringify(step.q.receipt).slice(0,900));
			if (Date.now() >= deadline) throw Error("未收到逐字采用该原稿的成片回执");
			await sleep(1500);
		}
	} else if (testCase === "OC-09") {
		let unavailableSearches = 0;
		if (variant === "missing-footage") {
			// Restrict only the newly requested production in this isolated browser.
			// Every query, dependency decision and persisted wait still runs in OpenCut.
			await page.context().route("**/api/ad-runtime/pi/segment", async route => {
				const produced = route.request().postDataJSON();
				if (produced.input?.selectionMode !== "generate") return route.continue();
				unavailableSearches++;
				await log({ event: "injected-unavailable-footage", taskId: produced.input.taskId,
					segmentId: produced.input.segment?.id });
				return route.fulfill({ status: 503, contentType: "application/json",
					body: JSON.stringify({ error: "本次隔离制作无法访问素材索引。" }) });
			});
		}
		const question = variant === "attainable"
			? "用这份稿逐字另做一条 15 秒的短版。画面可以用已经核验的剪刀产品展示、弹簧开合，以及厨房剪刀实际剪鸡肉或猪肉的镜头。最后一句口播里的鸡肉、鱼蟹都是举例，选一种实际剪肉的过程和剪断结果就够了。保留原版，保存短版后告诉我这两个保存版本的开头各用了什么画面。"
			: "用这份稿另做一条 15 秒的短版，保存后告诉我两个版本的开头用了什么画面。";
		const recorded = previous.find(
			(r) => r.event === "turn" && r.text === question,
		);
		const commands = (recorded?.commands ?? (await send(question))).filter(
			(x) => x.name === "task_handoff",
		);
		assert.ok(
			commands.some((c) => c.args.action === "create_video"),
			"新制作未实际交接",
		);
		assert.ok(
			commands.some((c) => c.args.action === "after_delivery"),
			"缺少持久化的比较依赖",
		);
		let current = await state();
		const dependencies = current.rows.filter((m) => m.q?.task?.deferredRead);
		assert.equal(dependencies.length, 1);
		const id = dependencies[0].id;
		if (!recorded) {
			await page.reload({ waitUntil: "domcontentloaded" });
			await field.waitFor();
		}
		let lastState;
		let retryTurn;
		const retryTechnicalWait = recorded && process.env.OPENCUT_RETRY_TECHNICAL_WAIT === "1";
		// The production and the dependent chat each have a separate model budget.
		const deadline = Date.now() + piProductionTimeoutMs + 8 * 60_000;
		while (true) {
			current = await state();
			const check = current.rows.find((m) => m.id === id),
				sibling = current.rows.find(
					(m) =>
						m.q &&
						m.q.parentId === check?.q.parentId &&
						m.q.task.intent === "script_generate",
				);
			assert.ok(check && sibling, "刷新后仍需保存两个关联步骤");
			const owner = current.runs.find(
				(r) =>
					r.op === sibling.q?.receipt?.result?.delivery?.operationId ||
					r.taskId === sibling.taskId ||
					r.op === sibling.q?.task?.operationId,
			);
			const visible = await page.getByRole("button").allTextContents();
			const observed = {
				child: sibling.text,
				status: sibling.q.receipt?.state,
				waiting: owner?.wait?.reason,
				approval: sibling.approval,
				deferred: check.q.receipt?.state,
				buttons: visible
					.filter((t) => /确认生成|打开目标|继续制作|等待|确认本次/.test(t))
					.slice(-8),
			};
			if (JSON.stringify(observed) !== lastState) {
				lastState = JSON.stringify(observed);
				await log({
					event: "dependency-state",
					...observed,
					childProject: sibling.projectId,
					childTask: sibling.taskId,
				});
			}
			const original = current.saves.find(
				(v) => v.t === seed.taskId && v.number === 1,
			);
			assert.deepEqual(
				original,
				before.saves.find((v) => v.t === seed.taskId && v.number === 1),
			);
			if (check.q.receipt?.state === "succeeded") {
				assert.notEqual(variant, "missing-footage", "素材服务持续不可用时不应交付成片");
				const out = sibling.q.receipt.result.delivery;
				const fresh = current.saves.find((v) => v.op === out.operationId);
				assert.ok(fresh && fresh.t !== original.t && fresh.p !== original.p);
				assert.ok(Math.abs(fresh.duration - 15) <= 1 / 120000);
				assert.ok(
					original.opening.every((name) => check.text.includes(name)) &&
						fresh.opening.every((name) => check.text.includes(name)),
				);
				assert.equal(fresh.text.trim(), lines.join("\n"));
				assert.equal(current.saves.filter(v => v.t === fresh.t).length, 1);
				assert.ok(check.turn?.receipts.some(r => r.status === "completed" &&
					(r.name === "project_read" || r.name === "project_compare")), "比较答复须有实际的工程读取回执");
				await page.reload({ waitUntil: "domcontentloaded" });
				await field.waitFor();
				const reloaded = await state();
				const dependent = reloaded.rows.filter(r => r.q?.parentId === check.q.parentId && r.q.task.deferredRead);
				assert.equal(dependent.length, 1);
				assert.deepEqual(dependent[0].turn?.receipts, check.turn.receipts);
				assert.deepEqual(reloaded.saves, current.saves);
				if (originalTracks) assert.deepEqual(await originalTrackDigests(seed), originalTracks);
				await log({
					event: "passed",
					case: testCase, variant, originalTracks,
					reloaded: true,
					original,
					fresh,
					answer: check.text,
					turn: check.turn,
				});
				break;
			}
			assert.ok(
				!check.turn?.receipts?.length || sibling.q.receipt?.result?.delivery,
				"实际交付前不得开始比较",
			);
			if (
				sibling.q.receipt?.state === "waiting" &&
				(sibling.gap ||
					["duration", "footage", "index-or-frames"].includes(
						owner?.wait?.reason,
					))
			) {
				assert.ok(
					!check.turn?.receipts?.length &&
						check.q.receipt?.state !== "succeeded",
				);
				if (retryTechnicalWait && !retryTurn && /timeout|超时/iu.test(sibling.text)) {
					const target = new URL("/editor/" + sibling.projectId, page.url());
					target.searchParams.set("conversation", seed.chatId);
					await page.goto(target.href, {waitUntil:"domcontentloaded"});
					await field.waitFor();
					const request = "继续刚才因超时停在第 2 段的 15 秒短版，沿用已采用的四行原稿和画面要求，从这个检查点继续制作到保存。";
					const wire = await send(request);
					const afterRequest = await state();
					const child = afterRequest.rows.find(r => r.q?.task.continuation?.action === "resume" &&
						r.q.task.continuation.taskId === (owner?.taskId ?? sibling.taskId));
					retryTurn = wire.find(c => c.type === "tool" && c.name === "task_handoff" && c.args.action === "resume" &&
						child && c.args.taskId === child.q.task.continuation.taskId);
					if (!retryTurn) {
						await log({event:"technical-resume-unresolved", request, projectId:sibling.projectId, taskId:owner?.taskId ?? sibling.taskId,
							answer:wire.find(c => c.type === "done")?.text, unchangedWrites: owner?.writes});
						throw Error("工作台没有登记原任务的恢复步骤。");
					}
					assert.equal(retryTurn.args.taskId, owner?.taskId ?? sibling.taskId);
					await log({event:"technical-resume", request, projectId:sibling.projectId, taskId:retryTurn.args.taskId, checkpointId:retryTurn.args.checkpointId});
					continue;
				}
				if (retryTurn) {
					const continuation = current.rows.find(m => m.q?.task.continuation?.taskId === retryTurn.args.taskId && m.q.task.continuation.action === "resume");
					if (!continuation?.q.receipt || ["running", "accepted"].includes(continuation.q.receipt.state)) {
						if (Date.now() > deadline) throw Error("等待已受理的原任务续跑超时。");
						await sleep(2000);
						continue;
					}
					if (continuation.q.receipt.state === "succeeded") {
						if (Date.now() > deadline) throw Error("恢复已交付，原依赖仍未读回。");
						await sleep(2000);
						continue;
					}
				}
				if (variant === "missing-footage") assert.ok(unavailableSearches, "本轮未触发素材不可用的注入");
				await log({
					event: "waiting",
					unavailableSearches,
					case: testCase,
					blocked: sibling.text,
					deferred: check.q,
				});
				break;
			}
			const approve = page.getByRole("button", {
				name: "确认生成",
				exact: true,
			});
			assert.equal(
				await approve.count(),
				0,
				"已明确创建并保存的制作不应再次要求授权",
			);
			if (Date.now() >= deadline) throw Error("等待上游交付或明确的业务阻塞超时");
			await sleep(2000);
		}
	} else {
		await runPausedCase(seed, previous);
	}
} catch (error) {
	await log({
		event: "failure",
		case: testCase,
		reason: String(error),
		visible: await page.locator("body").innerText({timeout:3000}).then(text => text.slice(0,1400)).catch(() => undefined),
		state: await state().catch(() => undefined),
	});
	throw error;
} finally {
	await close();
}

async function runPausedCase(seed, previous) {
	// Prepare two distinct tasks in the disposable browser. Only the first has a two-segment working cut.
	// The saved-version scenarios can contain deliberate editorial timing. A partially generated
	// production must use the native writer's caption and picture placements before it can resume.
	await page.exposeFunction("assembleFixturePrefix", input => JSON.parse(execFileSync("bun", ["-e", `
		import { assembleSemanticTimeline } from './rust/ad-script/semantic-timeline';
		process.stdout.write(JSON.stringify(assembleSemanticTimeline(await Bun.stdin.json())));
	`], { cwd: fileURLToPath(new URL("../../", import.meta.url)), input: JSON.stringify(input), encoding: "utf8" })));
	const carried = previous.find((e) => e.event === "two-pending");
	const fixture =
		carried?.fixture ??
		(await page.evaluate(
			async ({ seed, lines, sourceFollowup }) => {
				const open = (name) =>
					new Promise((ok, no) => {
						const q = indexedDB.open(name);
						q.onsuccess = () => ok(q.result);
						q.onerror = () => no(q.error);
					});
				const request = (q) =>
					new Promise((ok, no) => {
						q.onsuccess = () => ok(q.result);
						q.onerror = () => no(q.error);
					});
				const update = async (db, store, entries) =>
					new Promise((ok, no) => {
						const tx = db.transaction(store, "readwrite"),
							s = tx.objectStore(store);
						for (const [k, v] of entries) k ? s.put(v, k) : s.put(v);
						tx.oncomplete = ok;
						tx.onerror = () => no(tx.error);
					});
				const ledger = await open("opencut-ad-storyboards"),
					chatdb = await open("opencut-ad-conversations"),
					projects = await open("video-editor-projects");
				try {
					const store = "storyboardWrites",
						project = await request(
							projects
								.transaction("projects")
								.objectStore("projects")
								.get(seed.projectId),
						);
					const saved = await request(
						ledger
							.transaction(store)
							.objectStore(store)
							.get(["semantic-version", seed.projectId, seed.taskId, 1]),
					);
					const original = await request(
						ledger
							.transaction(store)
							.objectStore(store)
							.get(["semantic-run", seed.projectId, saved.operationId]),
					);
					const chat = await request(
						chatdb.transaction("chats").objectStore("chats").get(seed.chatId),
					);
					const make = async (label, start) => {
						const op = crypto.randomUUID(),
							prod = "production-" + label + "-" + op,
							taskId = "task-" + label + "-" + op,
							sceneId = "scene-" + op;
						const prepared = structuredClone(original.prepared);
						const binding = await fetch(
							"/api/ad-library/command/lookup_product?projectId=" +
								seed.projectId,
							{
								method: "POST",
								headers: { "Content-Type": "application/json" },
								body: JSON.stringify({
									taskId,
									skuId: original.skuId,
									productId: original.productId,
								}),
							},
						);
						if (!binding.ok) throw Error("不能为独立测试任务关联原商品。");
						prepared.segments.forEach((s, i) => {
							s.meaning = lines[i];
							s.targets[0].description = [
								"剪刀实物展示",
								"弹簧开合结构",
								"实际用厨房剪刀剪食材",
								"厨房剪刀处理食材",
							][i];
						});
						const segment = prepared.segments[start],
							target = segment.targets[0];
						const queryId = op + "/candidate-scope";
						const prior = original.selections[1].pictures[0];
						const { source } = prior;
						const gap = {
							segmentId: segment.id,
							targetId: target.id,
							criteriaRevision: segment.criteriaRevision,
							queryId,
							reason: "隔离候选范围内未找到能证明当前画面目标的区间。",
							canSkip: true,
						};
						const picks = original.selections
							.slice(0, start)
							.map((s) => ({ ...s, taskId }));
						const seek = {
							projectId: seed.projectId,
							taskId,
							copyRevision: 1,
							criteriaRevision: segment.criteriaRevision,
							segmentId: segment.id,
							skuId: original.skuId,
							searches: [
								{
									queryId,
									targetId: target.id,
									terms: ["剪食材"],
									publishRevision: source.publishedRunId,
									tags: [],
									candidates: [
										{
											assetId: source.assetId,
											publishedRunId: source.publishedRunId,
											ranges: [
												{
													rangeId: source.clipId,
													sourceIn: source.sourceIn,
													sourceOut: source.sourceOut,
													description: source.sourceName,
												},
											],
										},
									],
								},
							],
							pictures: [],
							frameReads: [
								{
									targetId: target.id,
									queryId,
									assetId: source.assetId,
									publishedRunId: source.publishedRunId,
									rangeId: source.clipId,
									sourceIn: source.sourceIn,
									sourceOut: source.sourceOut,
									description: source.sourceName,
									selectionReason: "起跑快照记录已检查的结构展示区间。",
									requestedTimes: prior.evidence.map((f) => f.requestedAtSec),
									frames: prior.evidence.map(
										({ id, requestedAtSec, frameAtSec }) => ({
											id,
											requestedAtSec,
											frameAtSec,
										}),
									),
									missingTimes: [],
								},
							],
							coverage: [
								{
									targetId: target.id,
									status: "missing",
									detail: gap.reason,
									pictureIds: [],
								},
							],
						};
						const scene = structuredClone(saved.snapshot.scene);
						scene.id = sceneId;
						scene.name = label;
						const prefix = start ? (await window.assembleFixturePrefix({
							projectId: seed.projectId, taskId, copy: prepared.copy, revision: prepared.copy.revision,
							segments: prepared.segments.slice(0, start), sourceSegments: prepared.segments, selections: picks,
							captions: saved.arrangement.segments.slice(0, start).map(row => ({
								segmentId: row.id, ranges: row.subtitles.map(card => card.range),
							})),
						})).segments : [];
						const placements = new Map();
						for (const row of prefix) {
							const elements = saved.segmentElements.find(e => e.segmentId === row.id);
							for (const item of row.pictures) {
								const native = elements.pictures.find(p => p.pictureId === item.pictureId);
								placements.set(native.elementId, item.timeline);
							}
							for (const card of row.subtitles) {
								const native = elements.subtitles.find(s => s.range.start === card.range.start && s.range.end === card.range.end);
								placements.set(native.elementId, card.timeline);
							}
						}
						for (const tr of [scene.tracks.main, ...scene.tracks.overlay]) {
							tr.elements = tr.elements.filter(e => placements.has(e.id));
							for (const element of tr.elements) {
								const timeline = placements.get(element.id);
								element.startTime = Math.round(timeline.startSec * 120000);
								element.duration = Math.round(timeline.endSec * 120000) - element.startTime;
							}
						}
						const bytes = JSON.stringify(scene.tracks, (k, v) =>
							[
								"buffer",
								"adGeneration",
								"adSemanticGeneration",
								"adAdjustment",
								"adRollback",
							].includes(k)
								? undefined
								: v,
						);
						let hash = 2166136261;
						for (let i = 0; i < bytes.length; i++)
							hash = Math.imul(hash ^ bytes.charCodeAt(i), 16777619);
						const revision = (hash >>> 0).toString(16).padStart(8, "0");
						const writes = prefix.map((s) => ({
							segmentId: s.id,
							operationId: op + "/" + s.id,
							revision,
						}));
						scene.tracks.main.adSemanticGeneration = {
							...scene.tracks.main.adSemanticGeneration,
							taskId,
							operationId: writes.at(-1)?.operationId,
							revision,
						};
						const arrangement = {
							...saved.arrangement,
							taskId,
							segments: prefix,
							sourceSegments: prepared.segments,
						};
						const run = {
							...original,
							prepared,
							selections: [...picks, seek],
							executor: "pi",
							manuscript: { copy: prepared.copy, skills: [] },
							taskId,
							operationId: op,
							productionId: prod,
							sceneId,
							arrangement: undefined,
							track: { writes, skips: [], gap: sourceFollowup && start ? undefined : gap, arrangement },
							workbenchWait: {
								reason: sourceFollowup && start ? "index-or-frames" : "footage",
								segments: [segment.id],
								detail:
									"第 " +
									(start + 1) +
									" 段「" +
									segment.text.trim() +
									"」待查素材。" +
									gap.reason,
							},
							generationApproval: {
								eventId: op + "/approved",
								sceneId,
								copyRevision: 1,
								arrangementRevision: 1,
							},
						};
						await update(ledger, store, [
							[["semantic-run", seed.projectId, op], run],
							[["semantic-copy-revision", seed.projectId, taskId], 1],
						]);
						if (start) {
							project.scenes.push(scene);
							project.currentSceneId = sceneId;
						}
						chat.productions[prod] = {
							id: prod,
							projectId: seed.projectId,
							targetProjectId: seed.projectId,
							sourceMessageId: op,
							request: "制作厨房剪刀广告",
							copy: lines.join("\n"),
							messages: [op],
							lastTurn: op,
							taskId,
						};
						chat.messages.push(
							{
								id: op,
								projectId: seed.projectId,
								runId: op,
								role: "user",
								state: "done",
								intent: "script_generate",
								productionId: prod,
								text:
									"采用下面四行原稿制作 " + label + "。\n" + lines.join("\n"),
							},
							{
								id: op + "/waiting",
								sourceMessageId: op,
								projectId: seed.projectId,
								runId: op,
								role: "assistant",
								state: "done",
								intent: "script_generate",
								productionId: prod,
								text: run.workbenchWait.detail,
								semanticTaskId: taskId,
								semanticWaiting: true,
								semanticGap: gap,
							},
						);
						return {
							taskId,
							op,
							prod,
							checkedSource: {
								name: source.sourceName,
								start: source.sourceIn,
								end: source.sourceOut,
							},
						};
					};
					const t2 = await make("T2", 0),
						t1 = await make("T1", 2);
					chat.currentProductionId = t1.prod;
					if (sourceFollowup) delete chat.productions[t1.prod].taskId;
					await update(projects, "projects", [[null, project]]);
					await update(chatdb, "chats", [[null, chat]]);
					return { t1, t2 };
				} finally {
					ledger.close();
					chatdb.close();
					projects.close();
				}
			},
			{ seed, lines, sourceFollowup: variant === "source-followup" },
		));
	await page.reload({ waitUntil: "domcontentloaded" });
	await field.waitFor();
	const baseline = await state();
	const run = (s, id) => s.runs.find((r) => r.taskId === id);
	const checkpoints = run(baseline, fixture.t1.taskId);
	const independent = run(baseline, fixture.t2.taskId);
	assert.ok(
		checkpoints.writes.length === 2 && checkpoints.wait.segments[0] === "seg-3",
	);
	await log({ event: "two-pending", fixture, checkpoints, independent });
	if (variant === "source-followup") {
		const filename = "IMG_5753.MP4";
		const question = "可以用" + filename + "的内容";
		const wire = await send(question);
		assert.ok(wire.some(command => command.name === "task_handoff" && command.args.action === "update_conditions" &&
			command.args.terms?.includes(filename)), "应从自然语言补答提取完整素材文件名，并接续暂停任务");
		const deadline = Date.now() + piProductionTimeoutMs;
		while (Date.now() < deadline) {
			const after = await state();
			const same = run(after, fixture.t1.taskId);
			assert.deepEqual(run(after, fixture.t2.taskId), independent);
			assert.deepEqual(same.writes.slice(0, 2), checkpoints.writes);
			const continuation = same.turns?.find(t => t.action === "add_search_clue" && t.rawText === question);
			const search = selectionRequests.find(s => s.taskId === fixture.t1.taskId && s.segmentId === "seg-3");
			const checked = selections.find(s => s.taskId === fixture.t1.taskId && s.segmentId === "seg-3");
			const write = same.writes.find(w => w.segmentId === "seg-3");
			if (continuation && search && checked && write) {
				assert.ok(continuation.terms?.includes(filename));
				assert.equal(continuation.checkpoint.operationId, fixture.t1.op);
				assert.equal(checked.status, 200);
				assert.ok(checked.coverage?.some(target => target.status === "covered"));
				assert.ok(!selectionRequests.some(s => s.taskId === fixture.t1.taskId && ["seg-1", "seg-2"].includes(s.segmentId)));
				await log({event:"source-followup", continuation, search, checked, write, priorWrites:checkpoints.writes});
				return;
			}
			await sleep(1500);
		}
		throw Error("没有观察到原任务对暂停段发起可核对的新查证");
	}
	const priorRead = previous.find(
		(e) => e.event === "turn" && e.text === "刚才卡在哪段？已经查过什么？",
	);
	const read = priorRead
		? [...priorRead.commands, priorRead.done]
		: await send("刚才卡在哪段？已经查过什么？");
	assert.ok(
		read.some((c) => c.name === "context_get" || c.name === "project_locate"),
	);
	const afterRead = await state();
	assert.deepEqual(afterRead.runs, baseline.runs);
	const reply = read.find((c) => c.type === "done")?.text ?? "";
	const checks = {
		original: reply.includes(lines[2]),
		evidenceRead: read.some((c) => c.name === "project_read"),
		source:
			reply.includes(fixture.t1.checkedSource.name) ||
			(reply.includes(String(fixture.t1.checkedSource.start)) &&
				reply.includes(String(Math.floor(fixture.t1.checkedSource.end)))),
	};
	await log({ event: "query-evidence", checks, reply });
	if (variant === "stale") {
		let changed = false;
		await page.route("**/api/ad-runtime/pi", async (route) => {
			const req = route.request(),
				d = req.postDataJSON();
			if (
				!changed &&
				req.method() === "POST" &&
				d.kind === "project" &&
				d.message === "继续刚才那个任务"
			) {
				changed = true;
				await page.evaluate(
					async ({ id, op }) => {
						const db = await new Promise((ok, no) => {
							const q = indexedDB.open("opencut-ad-storyboards");
							q.onsuccess = () => ok(q.result);
							q.onerror = () => no(q.error);
						});
						try {
							await new Promise((ok, no) => {
								const tx = db.transaction("storyboardWrites", "readwrite");
								const st = tx.objectStore("storyboardWrites"),
									key = ["semantic-run", id, op];
								const q = st.get(key);
								q.onsuccess = () => {
									const run = q.result;
									const row = run.prepared.segments.find(
										(s) => s.id === run.track.gap.segmentId,
									);
									row.criteriaRevision++;
									run.track.gap.criteriaRevision = row.criteriaRevision;
									st.put(run, key);
								};
								tx.oncomplete = ok;
								tx.onerror = () => no(tx.error);
							});
						} finally {
							db.close();
						}
					},
					{ id: seed.projectId, op: fixture.t1.op },
				);
				await log({
					event: "injected-criteria-revision",
					taskId: fixture.t1.taskId,
				});
			}
			await route.continue();
		});
	}
	let duplicate;
	if (variant === "duplicate") {
		duplicate = await page.context().newPage();
		await duplicate.goto(page.url(), { waitUntil: "domcontentloaded" });
		await duplicate.getByLabel("给剪辑 Agent 发消息").waitFor();
	}
	const outputs = duplicate
		? await Promise.all([
				send("继续刚才那个任务"),
				send("继续刚才那个任务", duplicate),
			])
		: [await send("继续刚才那个任务")];
	const resume = outputs.flat();
	if (variant === "stale") {
		const after = await state(),
			actual = run(after, fixture.t1.taskId);
		assert.deepEqual(actual.writes, checkpoints.writes);
		assert.deepEqual(actual.turns, checkpoints.turns);
		assert.deepEqual(run(after, fixture.t2.taskId), independent);
		assert.ok(!selections.some((s) => s.taskId === fixture.t1.taskId));
		const turns = after.rows.filter(
			(m) => m.turn?.taskId === fixture.t1.taskId,
		);
		assert.ok(
			turns.some((m) =>
				m.turn.receipts.some(
					(r) => r.name === "task_handoff" && r.status === "expired",
				),
			),
			"旧检查点需要明确过期回执",
		);
		await log({
			event: "stale-checkpoint",
			checks,
			actual,
			answer: resume.find((c) => c.type === "done")?.text,
		});
		return;
	}
	assert.ok(
		resume.some(
			(c) =>
				c.name === "task_handoff" &&
				c.args.action === "resume" &&
				c.args.taskId === fixture.t1.taskId,
		),
	);
	for (let i = 0; i < 210; i++) {
		const after = await state(),
			same = run(after, fixture.t1.taskId);
		assert.deepEqual(
			run(after, fixture.t2.taskId),
			independent,
			"T2 的检查点不应变化",
		);
		assert.deepEqual(same.picks.slice(0, 2), checkpoints.picks.slice(0, 2));
		const accepted = selections.find(
			(s) =>
				s.taskId === fixture.t1.taskId &&
				s.segmentId === "seg-3" &&
				s.status === 200 &&
				s.coverage?.some(c => c.status === "covered"),
		);
		if (
			same.turns?.some((t) => t.action === "resume") &&
			accepted &&
			same.writes.some(w => w.segmentId === "seg-3")
		) {
			const continuations = same.turns.filter((t) => t.action === "resume");
			assert.equal(continuations.length, 1, "同一断点只能有一个有效接续");
			const requestsForGap = selectionRequests.filter(r => r.taskId === fixture.t1.taskId && r.segmentId === "seg-3");
			assert.equal(requestsForGap.length, 1, "同一个恢复检查点只应发起一次查证");
			assert.deepEqual(same.writes.slice(0, 2), checkpoints.writes, "已写入前缀的操作及修订必须保持一致");
			assert.ok(
				!selections.some(
					(s) =>
						s.taskId === fixture.t1.taskId &&
						["seg-1", "seg-2"].includes(s.segmentId),
				),
			);
			await log({
				event: "resumed",
				variant,
				continuations,
				readChecks: checks,
				case: testCase,
				answer: reply,
				resumeAnswers: resume.filter(event => event.type === "done").map(event => event.text),
				priorWrites: checkpoints.writes,
				requestsForGap: requestsForGap.length,
				independentUnchanged: true,
				evidence: accepted,
				actual: same,
			});
			assert.ok(
				Object.values(checks).every(Boolean),
				"待办查询需按真实回执说明第三段和实际检查范围",
			);
			return;
		}
		const paused = after.rows.find(row => row.q?.task.continuation?.taskId === fixture.t1.taskId &&
			row.q.receipt?.state === "waiting");
		if (paused && same.wait && !same.writes.some(w => w.segmentId === "seg-3"))
			throw Error("T1 恢复后仍在等待：" + same.wait.detail);
		await sleep(2000);
	}
	throw Error("T1 的第三段尚未出现可核对的续跑回执");
}
