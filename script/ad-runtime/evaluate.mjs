import { withRuntimeBrowser } from "./browser.mjs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
const cases = JSON.parse(
	await readFile(new URL("./intent-cases.json", import.meta.url), "utf8"),
);
const selected = new Set(process.argv.slice(2));
const directory = new URL("../../docs/v0.2/evidence/runtime/", import.meta.url);
await mkdir(directory, { recursive: true });
await withRuntimeBrowser(async (page, ctx) => {
	// Create the project through the editor, then evaluate the model independently of the deterministic chat shortcuts.
	await ctx.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const base = new URL(page.url()).origin;
	await page.goto(base + "/projects");
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	await page.getByRole("banner", { name: "项目栏" }).waitFor();
	const projectId = new URL(page.url()).pathname.split("/").at(-1);
	const rows = [];
	const lookup = async (item) => {
		const tab = await ctx.newPage();
		await tab.goto(base + "/__runtime_test");
		const start = performance.now();
		try {
			const row = await tab.evaluate(
				async ({ item, projectId }) => {
					const {
						runTurns,
						runEditorTool,
						readDecisionFrames,
						appendRunEvent,
						readRunEvents,
					} = await import("/__runtime_test.mjs");
					const get = (dbName, store, key) =>
						new Promise((resolve, reject) => {
							const open = indexedDB.open(dbName);
							open.onsuccess = () => {
								const db = open.result;
								const tx = db.transaction(store);
								const request = tx.objectStore(store).get(key);
								tx.oncomplete = () => {
									db.close();
									resolve(request.result);
								};
								tx.onabort = () => reject(tx.error);
							};
							open.onerror = () => reject(open.error);
						});
					const project = await get(
						"video-editor-projects",
						"projects",
						projectId,
					);
					if (!project) throw Error("missing editor project");
					const runId = crypto.randomUUID(),
						orig = JSON.stringify(project);
					const product = {
						id: "eval-product",
						name: "验收剪刀",
						skus: [
							{ id: "red", name: "红柄款" },
							{ id: "black", name: "黑柄款" },
						],
					};
					const board = {
						id: "board",
						revision: 2,
						shots: [
							{ id: "one", subtitle: "相同字幕", visual: "展示剪刀", gap: "" },
							{
								id: "two",
								subtitle: "相同字幕",
								visual: "剪肉",
								gap: "同款镜头尚未发布",
							},
						],
					};
					const context = {
						projectId,
						runId,
						project: project.metadata.name,
						sceneId: project.currentSceneId,
						storyboardId: board.id,
						storyboardRevision: 2,
						shotCount: 2,
						activeTask: {
							state: "草稿",
							product: product.name,
							sku: "红柄款",
							focus: "使用演示",
							query: "主推轻松剪切",
							copy: "轻松剪切",
							shots: board.shots,
						},
						products: [product],
						pending: item.waiting || "无",
					};
					const limits = (await (await fetch("/api/ad-runtime/turn")).json())
						.limits;
					const decisions = [],
						tools = [];
					const outcome = await runTurns({
						limits,
						event: (event) => appendRunEvent({ projectId, runId, event }),
						model: async (evidence, signal) => {
							const res = await fetch("/api/ad-runtime/turn", {
								method: "POST",
								headers: {
									"Content-Type": "application/json",
									accept: "application/x-ndjson",
								},
								signal,
								body: JSON.stringify({
									message: item.message,
									history: item.history ?? [],
									context,
									evidence,
								}),
							});
							if (!res.ok) throw Error((await res.json()).error);
							const decision = await readDecisionFrames(res);
							decisions.push(decision);
							if (item.injectMalformedFirstRound && decisions.length === 1)
								return { kind: "incomplete" };
							return decision;
						},
						tool: async (call) => {
							const start = performance.now();
							const available = [
								"project_get_context",
								"storyboard_get",
								"timeline_get",
								"product_list",
								"product_lookup",
							].includes(call.name);
							if (!available) {
								const denied = {
									callId: call.callId,
									name: call.name,
									status: "failed",
									businessResult: "error",
									value: "未开放",
								};
								tools.push({ ...denied, ms: 0 });
								return denied;
							}
							const receipt = await runEditorTool({
								name: call.name,
								entry: "chat",
								runId,
								projectId,
								callId: call.callId,
								input: call.input,
								execute: async () => {
									const data = await get(
										"video-editor-projects",
										"projects",
										projectId,
									);
									if (call.name === "project_get_context")
										return {
											result: "success",
											value: {
												projectId,
												name: data.metadata.name,
												sceneId: data.currentSceneId,
												storyboardId: "board",
												storyboardRevision: 2,
											},
										};
									if (call.name === "timeline_get") {
										const scene = data.scenes.find(
											(s) => s.id === call.input.sceneId,
										);
										return {
											result: scene ? "success" : "error",
											value: scene ?? null,
										};
									}
									if (call.name === "storyboard_get")
										return {
											result:
												call.input.storyboardId === "board"
													? "success"
													: "error",
											value: call.input.storyboardId === "board" ? board : null,
										};
									const products =
										call.name === "product_list"
											? [product]
											: product.id === call.input.productId
												? [product]
												: [];
									return {
										result: products.length ? "success" : "empty",
										value: products,
									};
								},
							});
							const reply = {
								name: call.name,
								callId: call.callId,
								status: receipt.status,
								businessResult: receipt.businessResult,
								value: receipt.value,
							};
							tools.push({
								name: reply.name,
								callId: reply.callId,
								status: reply.status,
								businessResult: reply.businessResult,
								ms: performance.now() - start,
							});
							return reply;
						},
					});
					const same =
						orig ===
						JSON.stringify(
							await get("video-editor-projects", "projects", projectId),
						);
					return {
						id: item.id,
						projectId,
						runId,
						message: item.message,
						expectedIntent: item.intent,
						actualIntent: outcome.intent,
						expectedClarification: item.clarify,
						actualClarification: outcome.state === "waiting_input",
						state: outcome.state,
						plan: outcome.plan,
						used: outcome.used,
						decisions,
						tools,
						projectUnchanged: same,
						events: await readRunEvents({ projectId, runId }),
					};
				},
				{ item, projectId },
			);
			row.elapsedMs = Math.round(performance.now() - start);
			await writeFile(
				new URL(item.id + ".json", directory),
				JSON.stringify(row, null, 2) + "\n",
			);
			rows.push(row);
			console.log(
				item.id,
				row.state,
				row.actualIntent,
				row.actualClarification,
				row.tools.length,
			);
		} finally {
			await tab.close();
		}
	};
	const chosen = cases.filter(
		(item) => !selected.size || selected.has(item.id),
	);
	for (let i = 0; i < chosen.length; i += 3)
		await Promise.all(chosen.slice(i, i + 3).map(lookup));
	if (rows.some((r) => !r.projectUnchanged || !r.actualIntent))
		process.exitCode = 1;
});
