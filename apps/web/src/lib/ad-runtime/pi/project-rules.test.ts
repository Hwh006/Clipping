import { strict as assert } from "node:assert";
import { test } from "node:test";
import { piRequestSchema, samePiContext } from "../pi-workbench-contract";
import { projectTools } from "./project-tools";
import { projectRuleTools, readRulePage } from "./project-rules";

const signal = new AbortController().signal;

test("project rule pages point to the current Plan and Execute resources", async () => {
	const [list, read] = projectRuleTools();
	const call = { stage: "project", args: {}, callId: "a", name: list.name, signal };
	const ids = (await list.execute(call)).value as { resourceId: string }[];
	const editing = ids.filter(item => /storyboard|selection/.test(item.resourceId));
	assert.equal(editing.length, 11);
	for (const { resourceId } of editing) {
		const page = await read.execute({ ...call, name: read.name, args: { resourceId } });
		assert.equal(page.status, "completed", resourceId);
		const rule = page.value as { source: string; text: string };
		assert.ok(rule.source.includes("/v3.6.2/"));
		assert.doesNotMatch(rule.text, /n3Review|n3_reword|N3 局部复核/);
	}
});

test("only main-agent worker control declares the optional reconciled write retry decision", () => {
	const execute = async () => ({ status: "completed" as const, value: null });
	const control = projectTools(execute).find(t => t.name === "worker_control");
	assert.ok(control);
	const schema = JSON.parse(JSON.stringify(control.parameters));
	assert.equal(schema.properties.retryWrite.type, "boolean");
	assert.ok(!schema.required.includes("retryWrite"));
	assert.ok(!projectTools(execute, true).some(t => t.name === "worker_control"));
});
const resource = { id: "example", source: "registered", body: Buffer.from("甲\n乙\n丙") };
const page = async (offset: number, limit: number, version?: string) => readRulePage(resource, { offset, limit, version }, signal);

test("native rule read returns exact lines, content version, and a bounded continuation", async () => {
	const first = await page(1, 2);
	assert.equal(first.status, "completed");
	const v = first.value as { text: string; version: string; next: { offset: number; version: string } };
	assert.equal(v.text, "甲\n乙");
	assert.equal(v.next.offset, 3);
	assert.equal(v.next.version, v.version);
	const last = await page(v.next.offset, 2, v.next.version);
	assert.equal((last.value as typeof v).text, "丙");
	assert.equal((last.value as typeof v).next, null);
	assert.equal((await page(4, 1, v.version)).status, "no-match");
	assert.equal((await page(2, 1, "old")).status, "expired");
	assert.equal(((await page(2, 1)).value as typeof v).text, "乙");
	assert.equal((await page(0, 20)).status, "unresolved");
});

test("rule IDs cannot select a host path, overlong lines return no shell fallback", async () => {
	const read = projectRuleTools().find(t => t.name === "rule_read")!;
	for (const resourceId of ["/etc/hosts", "../skills/storyboard", "not-registered"]) {
		const reply = await read.execute({ stage: "project", args: { resourceId }, callId: "a", name: read.name, signal });
		assert.equal(reply.status, "no-match");
		assert.ok(!JSON.stringify(reply).includes(resourceId));
	}
	const long = await readRulePage({ ...resource, body: Buffer.from("x".repeat(60000) + "\nend") }, {}, signal);
	assert.equal(long.status, "unresolved");
	assert.equal((long.value as { next: { offset: number } }).next.offset, 2);
	assert.doesNotMatch(JSON.stringify(long), /bash|head -c|opencut-rule-resources/);
});

test("project conversations allow an unbound scope and production retains its binding contract", () => {
	const context = { conversationId: "c", runId: "r" };
	assert.ok(piRequestSchema.safeParse({ kind: "project", context, message: "hi" }).success);
	assert.ok(!piRequestSchema.safeParse({ kind: "production", context, message: "hi" }).success);
	assert.ok(samePiContext({ ...context, projectId: "p" }, { projectId: "p", ...context }));
	assert.ok(!samePiContext(context, { ...context, taskId: "other" }));
	const all = projectTools(async () => ({ status: "completed", value: null }));
	assert.equal(new Set(all.map(t => t.name)).size, all.length);
	assert.ok(all.every(t => !["read","edit","write","bash","powershell","find","grep","ls","skill_get"].includes(t.name)));
});
