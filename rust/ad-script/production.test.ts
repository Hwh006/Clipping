import { expect, test } from "bun:test";
import {
	bindCreatedProduction,
	chooseProduction,
	productionTarget,
	projectForProductionView,
	productionMaterialAvailability,
	resolveProductionManuscript,
	semanticTaskIdentity,
} from "./production";

test("creation binds only a matching successful receipt, and replay preserves B", () => {
	const task = { id: "run", originProjectId: "A", sourceMessageId: "message" };
	const receipt = { projectId: "A", runId: "run", status: "completed", value: { id: "B" } };
	expect(productionTarget(task)).toBeUndefined();
	expect(() => bindCreatedProduction(task, { ...receipt, status: "failed" })).toThrow();
	expect(() => bindCreatedProduction(task, { ...receipt, runId: "other" })).toThrow();
	const created = bindCreatedProduction(task, receipt);
	expect(productionTarget(created)).toBe("B");
	expect(bindCreatedProduction(created, receipt)).toEqual(created);
	expect(() => bindCreatedProduction(created, { ...receipt, value: { id: "C" } })).toThrow();
});

test("same-project task selection, pending replies, manuscripts and SKU-specific versions stay isolated", () => {
	const a = {
		id: "p1", projectId: "A", sourceMessageId: "m1",
		copy: "采用稿甲", pending: { runId: "r1" },
	};
	const b = { id: "p2", targetProjectId: "A", sourceMessageId: "m2", copy: "采用稿乙" };
	const records = [a, b];
	expect(chooseProduction({ records, projectId: "A" })).toBeUndefined();
	expect(chooseProduction({ records, projectId: "A", selected: b.id })).toEqual(b);
	expect(chooseProduction({ records, projectId: "A", selected: b.id, pendingRunId: "r1" })).toEqual(a);
	expect(chooseProduction({ records, projectId: "B", pendingRunId: "r1" })).toBeUndefined();
	expect(resolveProductionManuscript({ records, productionId: b.id, legacy: "旧稿" })).toEqual({ ambiguous: true });
	expect(resolveProductionManuscript({ records, productionId: b.id, legacy: "旧稿", saved: b.copy })).toEqual({ ambiguous: false, manuscript: b.copy });
	expect(semanticTaskIdentity(a.id, "sku")).not.toEqual(semanticTaskIdentity(b.id, "sku"));
	expect(semanticTaskIdentity(b.id, "sku")).not.toEqual(semanticTaskIdentity(b.id, "other-sku"));
});

test("N1 latest failure and searchable earlier publication are independent facts", () => {
	const previousIndex = { publishedRunId: "source-v1", outputKind: "clip_index", indexSegments: [{ usability: "usable" }] };
	expect(productionMaterialAvailability({ ...previousIndex, status: "completed" })).toBe("published");
	expect(productionMaterialAvailability({ ...previousIndex, status: "failed" })).toBe("previous_index");
	expect(productionMaterialAvailability({ publishedRunId: null, status: "failed" })).toBe("parse_failed");
	expect(productionMaterialAvailability({ publishedRunId: null, status: "queued" })).toBe("unpublished");
	expect(productionMaterialAvailability({ ...previousIndex, indexSegments: [], status: "completed" })).toBe("published_empty");
});


test("an opened child production follows its verified target and preserves an explicit project or task switch", () => {
	const source = {id:"original", taskId:"t1", sourceMessageId:"u1", originProjectId:"A", targetProjectId:"A"};
	const child = {id:"short", taskId:"t2", sourceMessageId:"u2", originProjectId:"A", targetProjectId:"B"};
	const chat = {selectedProjectId:"A", projectIds:["A", "B", "C"], currentProductionId:"short", productions:{original:source, short:child}};
	expect(projectForProductionView(chat, "B")).toBe("B");
	expect(projectForProductionView(chat, "C")).toBe("A");
	expect(projectForProductionView({...chat, selectedProjectId:"C"}, "B")).toBe("C");
	expect(projectForProductionView({...chat, currentProductionId:"original"}, "B")).toBe("A");
	expect(projectForProductionView({...chat, currentProductionId:undefined}, "B")).toBe("A");
	expect(projectForProductionView({...chat, projectIds:["A"]}, "B")).toBe("A");
});
