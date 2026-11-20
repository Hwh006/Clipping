import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const { chromium } = createRequire(
	resolve(root, "../OpenFilm-Ads/packages/openfilm/package.json"),
)("playwright-core");
const dir = await mkdtemp(join(tmpdir(), "opencut-editor-tests-"));
let browser;
try {
	const output = join(dir, "acceptance.js");
	execFileSync(
		"bun",
		[
			"build",
			"src/components/editor/ad-workbench/editor-acceptance.fixture.ts",
			"--target",
			"browser",
			"--outfile",
			output,
		],
		{ cwd: resolve(root, "apps/web") },
	);
	browser = await chromium.launch({ channel: "chrome", headless: true });
	const page = await browser.newPage();
	const origin = "http://localhost:32999";
	await page.route(origin + "/fixture", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: "<title>OpenCut editor acceptance</title>",
		}),
	);
	await page.route(origin + "/acceptance.js", async (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: await readFile(output),
		}),
	);
	await page.goto(origin + "/fixture");
	const result = await page.evaluate(async () => {
		const {
			saveTask,
			loadTasks,
			searchRow,
			searchRows,
			timelineRows,
			issueEditorConfirmation,
			runEditorTool,
			verifyRenderedVideo,
		} = await import("/acceptance.js");
		function check(test, message) {
			if (!test) throw Error(message);
		}
		const observations = [];
		const catalog = {
			products: [{ id: "p", name: "刀", skus: [{ id: "red", name: "红色" }] }],
			clips: ["c1", "c2"].map((id) => ({
				id,
				productId: "p",
				skuId: "red",
				sourceName: id + ".mp4",
				sourceIn: 1,
				sourceOut: 4,
				sourceUrl: "/video",
				previewUrl: "/preview",
				label: "剪辣椒",
				tags: ["动作/剪辣椒"],
			})),
		};
		const row = (id) => ({
			id,
			productId: "p",
			skuId: "red",
			visual: "剪辣椒",
			action: "剪辣椒",
			subject: "刀",
			camera: "",
			section: "",
			shotSize: "近景",
			subtitle: "",
			voiceover: "",
			duration: 2,
			transition: 0,
			keywords: [],
			tags: ["动作/剪辣椒"],
			gap: "",
			candidateIds: [],
			selectedIds: null,
		});
		const task = {
			id: "draft",
			revision: 0,
			updatedAt: 0,
			projectId: "A",
			query: "辣椒",
			productId: "p",
			skuId: "red",
			productName: "刀",
			skuName: "红色",
			focus: "使用演示",
			focusSuggested: false,
			engine: "local",
			method: "local",
			clips: {},
			failures: {},
			shots: [row("one"), row("two")],
		};
		const first = await saveTask({ task, operationId: "initial" });
		const again = await saveTask({ task, operationId: "initial" });
		check(
			first.revision === 1 &&
				first.updatedAt === again.updatedAt &&
				(await loadTasks("A")).length === 1,
			"首次写入的重放创建了多份稿件",
		);
		const attempts = await Promise.allSettled(
			["A", "B"].map((query) =>
				saveTask({ task: { ...first, query }, operationId: query }),
			),
		);
		check(
			attempts.filter((x) => x.status === "fulfilled").length === 1 &&
				attempts.some(
					(x) => x.status === "rejected" && String(x.reason).includes("修订 2"),
				),
			"同基线争抢或冲突回执错误",
		);
		const [persisted] = await loadTasks("A");
		check(
			persisted.revision === 2 &&
				persisted.query ===
					attempts.find((x) => x.status === "fulfilled").value.query,
			"落库内容和胜出写入不一致",
		);
		observations.push(
			"C07.3/C07.4 revision 0→1; replay=1; competing writes → one revision 2",
		);
		const requests = [];
		const nativeFetch = window.fetch;
		window.fetch = async (url, init) => {
			if (!String(url).includes("find_clips")) return nativeFetch(url, init);
			const body = JSON.parse(init.body);
			return new Promise((resolve) =>
				requests.push({
					body,
					reply: (matches = [], pending = [], failed = false) =>
						resolve(
							Response.json({
								queryStatus: failed ? "failed" : "succeeded",
								reason: failed ? "检索超时" : undefined,
								matches: matches.map((segmentId) => ({ segmentId })),
								coverage: { searchedAssetIds: ["raw"] },
								unprocessedAssetIds: pending,
							}),
						),
				}),
			);
		};
		const search = searchRows({
			projectId: "A",
			rows: task.shots,
			catalog,
			signal: new AbortController().signal,
		});
		requests[1].reply([], [], true);
		requests[0].reply(["c1", "c2"], ["queued"]);
		const { shots, failures } = await search;
		check(
			shots[0].search.queryId === requests[0].body.queryId &&
				shots[1].search.queryId === requests[1].body.queryId &&
				shots[0].candidateIds.length === 2 &&
				shots[0].selectedIds === null &&
				shots[0].search.pendingAssetIds[0] === "queued" &&
				shots[1].search.status === "failed" &&
				failures.two.reason === "检索超时",
			"并发结果条件或故障错配",
		);
		const retry = searchRow({ projectId: "A", shot: shots[1], catalog });
		requests[2].reply();
		const retried = await retry;
		check(
			requests.length === 3 &&
				retried.id === "two" &&
				retried.search.status === "empty" &&
				retried.search.criteriaRevision === shots[1].search.criteriaRevision &&
				requests.filter((x) => x.body.shotId === "one").length === 1,
			"重试影响了其他镜头",
		);
		const pending = searchRow({ projectId: "A", shot: retried, catalog });
		requests[3].reply([], ["queued"]);
		check(
			(await pending).search.status === "pending",
			"待解析与已查无结果混淆",
		);
		const old = searchRow({ projectId: "A", shot: shots[0], catalog }).then(
			() => null,
			(e) => e,
		);
		const newer = searchRow({
			projectId: "A",
			shot: { ...shots[0], duration: 3 },
			catalog,
		});
		requests[5].reply(["c2"]);
		const current = await newer;
		requests[4].reply(["c1"]);
		check(
			current.search.criteriaRevision === 2 &&
				current.candidateIds[0] === "c2" &&
				String(await old).includes("过期"),
			"迟到的旧结果覆盖了新条件",
		);
		const narrowed = await saveTask({
			task: {
				...persisted,
				shots: [{ ...shots[0], selectedIds: ["c2"] }, retried],
			},
			operationId: "narrow",
		});
		check(
			timelineRows({
				shots: (await loadTasks("A"))[0].shots,
				catalog,
				failures: {},
			}).every((s) => !s.clip || s.clip.id === "c2"),
			"采用了人工排除的片段",
		);
		const none = await saveTask({
			task: {
				...narrowed,
				shots: narrowed.shots.map((s) => ({ ...s, selectedIds: [] })),
			},
			operationId: "clear",
		});
		check(
			timelineRows({
				shots: (await loadTasks("A"))[0].shots,
				catalog,
				failures: {},
			}).every((s) => !s.clip),
			"全部排除后仍采用候选",
		);
		observations.push(
			"C08.1–C08.4 two reversed queries, targeted retry, stale response, ready/partial/pending/failed, persisted allowlist",
		);
		const target = {
			name: "timeline_generate",
			entry: "chat",
			projectId: "A",
			runId: "run",
			input: {
				projectId: "A",
				storyboardId: "draft",
				storyboardRevision: none.revision,
				scope: ["one"],
			},
		};
		let writes = 0;
		const invoke = (spec, token) =>
			runEditorTool({
				...spec,
				callId: crypto.randomUUID(),
				operationId: crypto.randomUUID(),
				confirmation: token,
				execute: async () => ({ result: "success", value: ++writes }),
			});
		const token = issueEditorConfirmation({
			...target,
			source: { kind: "user-message", id: "msg", text: "按当前这版生成" },
		});
		check(
			(await invoke(target)).status === "waiting_confirmation",
			"裸调用被接受",
		);
		check(
			(
				await invoke(
					{
						...target,
						projectId: "B",
						input: { ...target.input, projectId: "B" },
					},
					token,
				)
			).status === "waiting_confirmation",
			"其他项目复用确认",
		);
		check(
			(
				await invoke(
					{ ...target, input: { ...target.input, scope: ["two"] } },
					token,
				)
			).status === "waiting_confirmation",
			"不同范围复用确认",
		);
		let rejected = false;
		try {
			issueEditorConfirmation({
				...target,
				source: { kind: "assistant", id: "guess", text: "用户同意" },
			});
		} catch {
			rejected = true;
		}
		check(
			rejected &&
				writes === 0 &&
				(await loadTasks("A"))[0].revision === none.revision &&
				(await loadTasks("B")).length === 0,
			"未确认请求产生了写入",
		);
		const granted = await invoke(target, token);
		check(
			granted.status === "completed" &&
				writes === 1 &&
				granted.confirmationSource.id === "msg",
			"真实来源的确认缺失",
		);
		let unreadable = false;
		try {
			await verifyRenderedVideo({
				buffer: new Uint8Array([0, 1, 2, 3]).buffer,
				mime: "video/mp4",
			});
		} catch {
			unreadable = true;
		}
		check(unreadable, "无视频数据被标为可读");
		observations.push(
			"C11.4/C11.6/C11.7 actual host denied model, foreign project/scope and bare call with zero adapter executions; video decoder rejected corrupt bytes",
		);
		return observations;
	});
	assert.equal(result.length, 3);
	console.log(result.join("\n"));
} finally {
	await browser?.close();
	await rm(dir, { recursive: true, force: true });
}
