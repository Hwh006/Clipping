import { expect, test } from "bun:test";
import { chargeRollingBudget, startRolling, stepRolling } from "./rolling-core";

test("Web binding roundtrips Unicode, opaque evidence and the original approved patch", () => {
	const manuscript = "中🚥，\n中🚥，";
	const start = startRolling({ projectId: "p", taskId: "t", sceneId: "s", runId: "r",
		attempt: 1, mode: "generate", manuscript });
	const planned = stepRolling(start, { type: "plan", segmentId: "a", range: { start: 0, end: 5 },
		text: manuscript.slice(0, 5), detail: { targets: ["展示"] } });
	const patch = { out: 1.12345678901234, start: 0, tags: ["试验"] };
	const proposed = stepRolling(planned, { type: "submit", baseline: "b", patch,
		evidence: [{ id: "v1", description: "原片".repeat(100000) }] });
	const fingerprint = proposed.proposal!.fingerprint;
	const ready = stepRolling(proposed, { type: "reflect", actor: "main", result: "passed",
		fingerprint, reason: "展示清晰" });
	const writing = stepRolling(ready, { type: "write", actor: "main", baseline: "b",
		patch: { tags: patch.tags, start: 0, out: patch.out }, operationId: "a", fingerprint });
	const recovered = stepRolling(JSON.parse(JSON.stringify(writing)), { type: "takeover", attempt: 2 });
	expect(recovered.phase).toBe("reconciling");
	const receipt = { type: "receipt", result: "success", revision: "r1", operationId: "a", fingerprint } as const;
	expect(() => stepRolling(recovered, receipt, 1)).toThrow("代次");
	const written = stepRolling(recovered, receipt);
	expect(written.cursor).toBe(5);
	expect(written.phase).toBe("planning");
	expect(writing.cursor).toBe(0);
	expect(written.receipts).toHaveLength(1);
});

test("a rejected frame dispatch does not spend a tool call", () => {
	const budget = { frames: 31, get_frames: 4, model: 7 };
	const invalid = chargeRollingBudget(budget, "get_frames", 2);
	expect(invalid.rejected).toBeTruthy();
	expect(invalid.budget).toEqual(budget);
	const valid = chargeRollingBudget(budget, "get_frames", 1);
	expect(valid.renewed).toEqual(["get_frames", "frames"]);
	expect(valid.budget).toEqual({ frames: 32, get_frames: 5, model: 7 });
});

test("a saved subtitle edit keeps its skip reason on the original proposal", () => {
	const start = startRolling({ projectId: "p", taskId: "t", sceneId: "s", runId: "r",
		attempt: 1, mode: "adjust", targets: ["card"] });
	const planned = stepRolling(start, { type: "plan", segmentId: "card", detail: "仅修改字幕" });
	const patch = { subtitle: "再看细节。" };
	const pictures = [{ assetId: "a", in: 2, out: 3 }];
	const ready = stepRolling(planned, { type: "submit", baseline: "b", patch,
		beforePictures: pictures, afterPictures: pictures });
	const fingerprint = ready.proposal!.fingerprint;
	const writing = stepRolling(ready, { type: "write", actor: "main", baseline: "b", patch, operationId: "a", fingerprint });
	const saved = stepRolling(JSON.parse(JSON.stringify(writing)), { type: "receipt", operationId: "a",
		result: "success", revision: "v2", fingerprint });
	expect(saved.phase).toBe("completed");
	expect(saved.reflect).toBeUndefined();
	expect(saved.history.some(entry => entry.event.type === "reflect")).toBe(false);
	const submission = saved.history.find(entry => entry.event.type === "submit")!;
	expect(submission.planId).toBe(planned.plan!.id);
	expect(submission.revision).toBe(planned.plan!.revision);
	expect(submission.reflect).toEqual(ready.reflect);
	expect(submission.reflect?.actor).toBe("runtime");
	expect(submission.reflect?.result).toBe("skipped");
	expect(submission.reflect?.reason).toBeTruthy();
	expect(submission.reflect?.fingerprint).toBe(saved.receipts[0].fingerprint);
});
