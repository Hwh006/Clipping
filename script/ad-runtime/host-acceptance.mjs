import assert from "node:assert/strict";
import { withRuntimeBrowser } from "./browser.mjs";

await withRuntimeBrowser(async (page) => {
	const first = await page.evaluate(async () => {
		const {
			runEditorTool,
			issueEditorConfirmation,
			appendRunEvent,
			readRunEvents,
		} = await import("/__runtime_test.mjs");
		const id = {
			projectId: "A",
			runId: "rA",
			name: "timeline_generate",
			input: { projectId: "A", storyboardId: "board-A", storyboardRevision: 2 },
		};
		const outcomes = [];
		for (const entry of ["button", "chat"]) {
			let effects = 0;
			const source =
				entry === "chat"
					? { kind: "user-message", id: "u1", text: "按当前这版生成" }
					: { kind: "button", id: "b1" };
			const execute = async () => ({
				result: "success",
				value: { revision: ++effects },
			});
			const call = {
				...id,
				entry,
				operationId: "op-" + entry,
				callId: entry,
				execute,
			};
			outcomes.push((await runEditorTool(call)).status);
			const confirmation = issueEditorConfirmation({ ...call, source });
			for (const input of [
				{ projectId: "B" },
				{ ...id.input, storyboardRevision: "2" },
				{ projectId: "A", storyboardRevision: 2 },
			])
				outcomes.push(
					(await runEditorTool({ ...call, input, confirmation })).status,
				);
			const foreign = await runEditorTool({
				...call,
				input: { ...id.input, storyboardId: "board-B" },
				confirmation,
			});
			outcomes.push(foreign.status);
			const valid = await Promise.all(
				[0, 1].map((n) =>
					runEditorTool({ ...call, confirmation, callId: entry + n }),
				),
			);
			const mismatch = await runEditorTool({
				...call,
				input: { ...id.input, storyboardRevision: 3 },
				confirmation,
			});
			outcomes.push([
				effects,
				valid.map((v) => [
					v.callId,
					v.businessResult,
					v.value,
					v.confirmationSource?.id,
				]),
				mismatch.businessResult,
			]);
		}
		for (const result of ["empty", "partial", "error", "conflict"]) {
			const receipt = await runEditorTool({
				projectId: "A",
				runId: "rA",
				name: "project_get_context",
				entry: "chat",
				input: { projectId: "A" },
				callId: result,
				execute: async () => ({ result, value: { revision: 3 } }),
			});
			outcomes.push([
				receipt.status,
				receipt.businessResult,
				receipt.callId,
				receipt.value.revision,
			]);
		}
		const request = {
			...id,
			entry: "button",
			operationId: "lost",
			callId: "first",
		};
		const confirmation = issueEditorConfirmation({
			...request,
			source: { id: "recover-button", kind: "button" },
		});
		const lost = await runEditorTool({
			...request,
			confirmation,
			execute: async () => {
				localStorage.setItem(
					"native-A",
					JSON.stringify({ sceneId: "A1", revision: 3, count: 1 }),
				);
				throw Error("reply lost");
			},
		});
		await appendRunEvent({
			projectId: "A",
			runId: "rA",
			event: { type: "model_task_started", summary: "判断请求" },
		});
		await appendRunEvent({
			projectId: "B",
			runId: "rB",
			event: { type: "wait_changed", summary: "等待候选" },
		});
		await appendRunEvent({
			projectId: "A",
			runId: "rA",
			event: { type: "tool_finished", callId: "first", summary: "等待核对" },
		});
		return {
			outcomes,
			lost: [lost.status, lost.businessResult],
			stream: await readRunEvents({ projectId: "A", runId: "rA" }),
		};
	});
	for (const [i, entry] of [
		[0, "button"],
		[6, "chat"],
	]) {
		assert.deepEqual(first.outcomes.slice(i, i + 5), [
			"waiting_confirmation",
			"failed",
			"failed",
			"failed",
			"waiting_confirmation",
		]);
		const [effects, replies, conflict] = first.outcomes[i + 5];
		assert.equal(effects, 1);
		assert.equal(conflict, "conflict");
		for (const [j, reply] of replies.entries())
			assert.deepEqual(reply, [
				entry + j,
				"success",
				{ revision: 1 },
				entry === "chat" ? "u1" : "b1",
			]);
	}
	assert.deepEqual(first.outcomes.slice(12), [
		["completed", "empty", "empty", 3],
		["completed", "partial", "partial", 3],
		["failed", "error", "error", 3],
		["failed", "conflict", "conflict", 3],
	]);
	assert.deepEqual(first.lost, ["unknown", null]);
	await page.reload();
	const second = await page.evaluate(async () => {
		const { runEditorTool, readRunEvents } =
			await import("/__runtime_test.mjs");
		const recovered = await runEditorTool({
			name: "timeline_generate",
			projectId: "A",
			runId: "rA",
			entry: "button",
			operationId: "lost",
			callId: "retry",
			input: { projectId: "A", storyboardId: "board-A", storyboardRevision: 2 },
			execute: async () => {
				throw Error("should never execute twice");
			},
			reconcile: async () => ({
				result: "success",
				value: JSON.parse(localStorage.getItem("native-A")),
			}),
		});
		return {
			recovered,
			other: localStorage.getItem("native-B"),
			events: await readRunEvents({ projectId: "A", runId: "rA", after: 1 }),
			isolated: await readRunEvents({ projectId: "B", runId: "rA" }),
		};
	});
	assert.equal(second.recovered.status, "completed");
	assert.equal(second.recovered.callId, "retry");
	assert.equal(second.recovered.value.count, 1);
	assert.equal(second.other, null);
	assert.equal(second.isolated.length, 0);
	assert.deepEqual(
		first.stream.map((e) => e.seq),
		[1, 2],
	);
	assert.deepEqual(
		second.events.map((e) => e.seq),
		[2],
	);
	console.log(
		JSON.stringify(
			{
				cases: [
					"schema and scope for both entries",
					"real source token and deduplication",
					"conflicting arguments",
					"business results",
					"unknown and reload reconciliation",
					"sequence replay",
				],
				...first,
				...second,
			},
			null,
			2,
		),
	);
});
