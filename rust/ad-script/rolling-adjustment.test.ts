import { expect, test } from "bun:test";
import { requireWriteRetry } from "./rolling-adjustment";
import { startRolling, stepRolling } from "./rolling-core";

test("a missing adjustment write pauses until the main agent explicitly retries the same operation", () => {
	const initial = startRolling({
		projectId: "p", taskId: "t", runId: "run", sceneId: "s", attempt: 1, mode: "adjust", targets: ["a"],
	});
	const planned = stepRolling(initial, { type: "plan", segmentId: "a", detail: { action: "subtitle" } });
	const patch = { content: "修订字幕" };
	const baseline = "v1";
	const ready = stepRolling(planned, { type: "submit", baseline, patch, beforePictures: [], afterPictures: [] });
	expect(() => requireWriteRetry(ready)).not.toThrow();
	const fingerprint = ready.proposal!.fingerprint;
	const operationId = "op";
	const write = { type: "write" as const, actor: "main" as const, operationId, fingerprint, baseline, patch };
	const writing = stepRolling(ready, write);
	const unknown = stepRolling(writing, { type: "receipt", result: "unknown", fingerprint, operationId });
	expect(unknown.retry).toBeUndefined();
	expect(() => stepRolling(unknown, write)).toThrow();
	const absent = stepRolling(unknown, { type: "receipt", result: "absent", fingerprint, operationId });
	expect(() => requireWriteRetry(absent)).toThrow("重试写入");
	const waiting = stepRolling(absent, { type: "pause", kind: "blocked", reason: "等待主 Agent 重试决定" });
	const resumed = stepRolling(structuredClone(waiting), { type: "resume", attempt: 2 });
	expect(() => requireWriteRetry(resumed, false)).toThrow("重试写入");
	expect(() => requireWriteRetry(resumed, true)).not.toThrow();
	expect(() => stepRolling(resumed, { ...write, operationId: "different" })).toThrow();
	const retried = stepRolling(resumed, write);
	expect(retried.retry).toBeUndefined();
	expect(retried.pending?.operationId).toBe(operationId);
	const saved = stepRolling(retried, { type: "receipt", result: "success", fingerprint, operationId, revision: "v2" });
	expect(saved.receipts).toHaveLength(1);
	expect(saved.phase).toBe("completed");
});
