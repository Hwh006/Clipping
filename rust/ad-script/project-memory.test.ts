import { expect, test } from "bun:test";
import { changeProjectMemory, currentProjectMemory, type ProjectMemory, type ProjectMemoryChange } from "./project-memory";

const add = { action: "add", content: "不使用近景", scope: "后续项目视频" } as const;
function apply(change: ProjectMemoryChange, records: ProjectMemory[] = [], messageId = "first", projectId = "A") {
	return changeProjectMemory({ projectId, records, change, id: "memory-1", recordedAt: 42,
		source: { chatId: "chat-1", messageId, originalText: change.action === "add" ? "项目 A 以后都不要用近景" : "确认修改" } });
}
function saved(result: ReturnType<typeof apply>) {
	if (!("record" in result)) throw new Error(result.code);
	return result.record;
}

test("long-term requirements keep project scope, provenance and idempotent writes", () => {
	const record = saved(apply(add));
	expect(currentProjectMemory(record)).toMatchObject({ projectId: "A", status: "effective", revision: 1,
		source: { messageId: "first", originalText: "项目 A 以后都不要用近景" } });
	expect(apply(add, [record])).toEqual({ record, changed: false });
	expect(apply({ action: "deactivate", id: record.id, revision: 1 }, [record], "other", "B")).toEqual({ code: "not_found" });
});

test("changes require the current revision and preserve effective and inactive history", () => {
	const original = saved(apply(add));
	const update = { ...add, action: "update", id: original.id, revision: 1, content: "开头可用近景" } as const;
	const updated = saved(apply(update, [original], "second"));
	expect(updated.revisions.map(item => item.content)).toEqual(["不使用近景", "开头可用近景"]);
	expect(apply(update, [updated], "second")).toEqual({ record: updated, changed: false });
	expect(apply(update, [updated], "stale")).toEqual({ code: "revision_changed" });
	const inactive = saved(apply({ action: "deactivate", id: original.id, revision: 2 }, [updated], "third"));
	expect(currentProjectMemory(inactive)).toMatchObject({ revision: 3, status: "inactive", source: { messageId: "third" } });
	expect(inactive.revisions[0]).toEqual(original.revisions[0]);
	expect(apply(add, [inactive])).toEqual({ record: inactive, changed: false });
});
