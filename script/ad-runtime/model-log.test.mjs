import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appendModelLog, readModelLog } from "./model-log.mjs";

test("readback uses project and run scope, keeps sequence and does not initialize the material home", async (t) => {
	const temp = await mkdtemp(join(tmpdir(), "opencut-model-log-"));
	const previous = process.env.OPENCUT_AD_HOME;
	process.env.OPENCUT_AD_HOME = join(temp, "library");
	t.after(async () => {
		if (previous === undefined) delete process.env.OPENCUT_AD_HOME;
		else process.env.OPENCUT_AD_HOME = previous;
		await rm(temp, { recursive: true, force: true });
	});
	const scope = { projectId: "project-1", runId: "run-1", taskId: "task-1", segmentId: "segment-1", node: "N4 查片与读帧" };
	const emit = (phase, override = {}) => appendModelLog({ ...scope, ...override }, {
		callId: "call-1", model: "gpt-5.6-sol", provider: "codex", phase, text: phase,
	});
	emit("input");
	emit("output", { runId: "run-2" });
	emit("output", { projectId: "project-2" });
	emit("reasoning");
	emit("output");
	const first = readModelLog({ ...scope, after: 0 });
	assert.deepEqual(first.events.map(({ seq, phase }) => [seq, phase]), [[1, "input"], [4, "reasoning"], [5, "output"]]);
	assert.equal(first.events[0].taskId, "task-1");
	assert.equal(first.events[0].segmentId, "segment-1");
	assert.deepEqual(readModelLog({ ...scope, after: first.nextAfter }), { events: [], nextAfter: 5 });
	await assert.rejects(stat(process.env.OPENCUT_AD_HOME), { code: "ENOENT" });
	process.env.OPENCUT_AD_HOME = join(temp, "other-library");
	assert.deepEqual(readModelLog({ ...scope, after: 0 }), { events: [], nextAfter: 0 });
	process.env.OPENCUT_AD_HOME = join(temp, "library");
	assert.deepEqual(readModelLog({ ...scope, after: 0 }), first);
});
