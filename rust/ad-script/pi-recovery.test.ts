import { expect, test } from "bun:test";
import { legacyPiStage, requireActivePiExecutionAttempt, requireCurrentPiExecutionAttempt } from "./pi-recovery";
import { eligibleProductionTools, productionActions, type ProductionStage } from "./production-track";

test("only a queued checkpoint from the current owner can finish after settlement", () => {
	const attempt = { projectId: "p", productionId: "prod", runId: "op", ownerId: "tab", sequence: 1, state: "active" as const };
	for (const state of ["paused", "finished"] as const) {
		const settled = { ...attempt, state };
		expect(() => requireCurrentPiExecutionAttempt(settled, attempt)).not.toThrow();
		expect(() => requireActivePiExecutionAttempt(settled, attempt)).toThrow();
		for (const change of [{ ownerId: "new-tab" }, { sequence: 2 }, { runId: "new-op" }, { projectId: "other" }, { productionId: "next" }])
			expect(() => requireCurrentPiExecutionAttempt({ ...settled, ...change }, attempt)).toThrow();
	}
	expect(() => requireCurrentPiExecutionAttempt(undefined, attempt)).toThrow();
});

test("legacy tooling requires the original saved Pi operation, target and checkpoint", () => {
	const context = { projectId: "A", conversationId: "chat", productionId: "prod", taskId: "task", runId: "op" };
	const saved = { projectId: "A", chatId: "chat", productionId: "prod", taskId: "task", operationId: "op" };
	expect(legacyPiStage(undefined, context)).toBeUndefined();
	expect(legacyPiStage(saved, context)).toBeUndefined();
	expect(legacyPiStage({ ...saved, executor: "pi" }, context)).toBe("manuscript");
	expect(legacyPiStage({ ...saved, executor: "pi", manuscript: {} }, context)).toBe("analysis");
	expect(legacyPiStage({ ...saved, prepared: {} }, context)).toBe("selection");
	expect(legacyPiStage({ ...saved, arrangement: {} }, context)).toBe("generate");
	expect(legacyPiStage({ ...saved, prepared: {}, executor: "semantic" }, context)).toBeUndefined();
	expect(legacyPiStage({ ...saved, track: {}, executor: "pi" }, context)).toBeUndefined();
	for (const field of Object.keys(context))
		expect(legacyPiStage({ ...saved, executor: "pi" }, { ...context, [field]: "other" })).toBeUndefined();
});

test("new tasks never offer retired context, adoption, assembly or publication aliases", () => {
	for (const stage of Object.keys(productionActions) as ProductionStage[]) {
		const allowed = eligibleProductionTools(stage);
		for (const retired of ["production_get_context", "adopt_manuscript", "assemble_timeline", "timeline_generate", "preview_show", "export_prepare"])
			expect(allowed).not.toContain(retired);
	}
});
