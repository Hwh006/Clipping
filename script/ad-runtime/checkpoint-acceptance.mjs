import assert from "node:assert/strict";
import { withRuntimeBrowser } from "./browser.mjs";

await withRuntimeBrowser(async (page) => {
	await page.evaluate(async () => {
		await new Promise((done, fail) => {
			const open = indexedDB.open("opencut-ad-runtime", 2);
			open.onupgradeneeded = () => {
				const db = open.result;
				const ops = db.createObjectStore("operations", { keyPath: ["projectId", "operationId"] });
				ops.add({ projectId: "A", operationId: "old", value: "preserved", receipt: { name: "project_create", status: "completed" } });
				const events = db.createObjectStore("events", { keyPath: ["projectId","runId","seq"] });
				events.createIndex("project","projectId");
				events.createIndex("run","runId");
			};
			open.onsuccess = () => { open.result.close(); done(); };
			open.onerror = () => fail(open.error);
		});
		const { updateDraftCheckpoint } = await import("/__runtime_test.mjs");
		for (const projectId of ["A", "B"]) {
			const id = "turn-" + projectId;
			await updateDraftCheckpoint({ messageId: id, update: () => ({
				messageId: id, conversationId: "same-chat", projectId, draftId: "draft-" + projectId,
				revision: 2, engine: "codex", brief: { query: "原稿\n" + projectId }, completed: {},
			}) });
		}
		await Promise.all(["shot1","shot2"].map((id) => updateDraftCheckpoint({ messageId: "turn-A", update: (previous) => ({ ...previous, completed: { ...previous.completed, [id]: { id } } }) })));
	});
	await page.evaluate(async () => {
		const { runEditorTool, issueEditorConfirmation, pauseTurn } = await import("/__runtime_test.mjs");
		for (const [name, id, command] of [["timeline_adjust","adj","全片速度改为2倍"], ["timeline_restore","restore1","恢复到V1"], ["timeline_adjust","hold","全片速度改为2倍"]]) {
			const call = { name, projectId: "A", entry: "chat", runId: "run-" + id, callId: "call-" + id, operationId: id,
				input: { projectId: "A", storyboardId: "draft-A", sceneId:"scene", expectedRevision:"one" } };
			const confirmation = issueEditorConfirmation({ ...call, source: { kind: "user-message", id, text: command } });
			const outcome = await runEditorTool({ ...call, confirmation, execute: async () => { throw Error("simulated interruption"); } });
			if (outcome.status !== "unknown") throw Error("missing checkpoint");
			if (id === "hold") await pauseTurn(id);
		}
	});

	await page.reload();
	const result = await page.evaluate(async () => {
		const { readDraftCheckpoint, runtimeDatabase } = await import("/__runtime_test.mjs");
		const a = await readDraftCheckpoint("turn-A");
		const b = await readDraftCheckpoint("turn-B");
		const db = await runtimeDatabase();
		const old = await new Promise((done, fail) => {
			const req = db.transaction("operations").objectStore("operations").get(["A","old"]);
			req.onsuccess = () => done(req.result);
			req.onerror = () => fail(req.error);
		});
		return { a: [a.projectId, a.brief.query, Object.keys(a.completed).sort()],
			b: [b.projectId, b.brief.query, Object.keys(b.completed)], version: db.version, legacy: old.value };
	});
	assert.deepEqual(result, { a: ["A","原稿\nA",["shot1","shot2"]], b: ["B","原稿\nB",[]], version:4, legacy:"preserved" });
	console.log("Reloaded Chrome IndexedDB", JSON.stringify(result));
	const replay = await page.evaluate(async () => {
		const { reconcileSavedTimelineOperations, projectOperations, lastPausedTimelineWrite } = await import("/__runtime_test.mjs");
		const calls = [];
		const restore = () => reconcileSavedTimelineOperations({ projectId:"A",drafts:[], resumeMissing: async ({ name,operationId,paused }) => {
			if (paused) return;
			calls.push([name,operationId]);
			return { result:"success",value:{sceneId:"scene",revision:"after-" + operationId} };
		} });
		await restore(); await restore();
		const ops = (await projectOperations("A")).filter((op) => op.operationId !== "old").map((op) => [op.operationId,op.receipt.status]);
		return { calls, ops, lastPaused:(await lastPausedTimelineWrite({projectId:"A",taskId:"draft-A"})).operationId };
	});
	assert.deepEqual(replay.calls, [["timeline_adjust","adj"],["timeline_restore","restore1"]]);
	assert.deepEqual(replay.ops, [["adj","completed"],["hold","unknown"],["restore1","completed"]]);
	assert.equal(replay.lastPaused,"hold");
	console.log("Reconciled original write identities and respected explicit stop", JSON.stringify(replay));
});
