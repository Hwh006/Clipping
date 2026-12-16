import { expect, spyOn, test } from "bun:test";
import { newRollingSession, type ReflectInput } from "../../../../../rust/ad-script/rolling-agent";
import { executeCurrent, reflectCurrent } from "./rolling-client";

const input: ReflectInput = {
	projectId: "p", taskId: "t", runId: "r", skuId: "sku", attempt: 1, planId: "plan", revision: 1,
	segment: { id: "s", criteriaRevision: 1, meaning: "展示", text: "展示外观", range: { start: 0, end: 4 },
		targets: [{ id: "goal", level: "must", tags: [], description: "外观" }] },
	instruction: "生成", mode: "generate", copyRevision: 1, timeline: [], fingerprint: "current", proposal: {},
	selection: { projectId: "p", taskId: "t", segmentId: "s", criteriaRevision: 1, copyRevision: 1,
		publishRevision: "media", coverage: [], pictures: [] },
};

test("a streamed review must come from the main role and match this exact proposal", async () => {
	const signal = new AbortController().signal;
	const state = newRollingSession();
	const review = { status: "passed" as const, state, detail: "已核对", evidence: [], fingerprint: input.fingerprint };
	const stream = (result: object) => new Response(JSON.stringify({ checkpoint: state }) + "\n" + JSON.stringify({ result }) + "\n");
	const fetcher = spyOn(globalThis, "fetch").mockResolvedValueOnce(stream(review))
		.mockResolvedValueOnce(stream({ ...review, fingerprint: "stale" })).mockResolvedValueOnce(stream(review));
	try {
		const recorded: string[] = [];
		const checkpoint = async (session: typeof state) => { recorded.push(session.sessionId); };
		await expect(executeCurrent({ input, signal, checkpoint })).rejects.toThrow("不能返回画面质检");
		await expect(reflectCurrent({ input, signal, checkpoint })).rejects.toThrow("不属于当前提案");
		expect(await reflectCurrent({ input, signal, checkpoint })).toEqual(review);
		expect(recorded).toEqual(Array(3).fill(state.sessionId));
	} finally {
		fetcher.mockRestore();
	}
});
