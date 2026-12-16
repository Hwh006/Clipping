// Exercise the real stdio client and the local workbench in a throwaway Chrome profile.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const profile = await mkdtemp(join(tmpdir(), "opencut-mcp-test-"));
const origin = process.argv[2] || "http://127.0.0.1:3101";
const client = new Client({ name: "opencut-smoke", version: "1" });
const launch = () => new StdioClientTransport({
	command: process.execPath,
	args: [fileURLToPath(new URL("server.mjs", import.meta.url)), "--mode", "headless", "--profile", profile, "--origin", origin],
});
async function call(name, args = {}) {
	const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
	assert.ok(!reply.isError, name + ": " + reply.content[0].text);
	return reply.structuredContent;
}
try {
	await client.connect(launch());
	const { tools } = await client.listTools();
	assert.ok(tools.some(tool => tool.name === "project_open"));
	assert.ok(!tools.some(tool => ["project_edit", "submit_proposal", "reflect_current", "task_handoff"].includes(tool.name)));
	assert.equal((await client.callTool({ name: "agent_request", arguments: {
		projectId: "p", chatId: "c", request: "改字幕", actor: "editor",
	} })).isError, true);
	assert.equal((await call("connection_info")).connected, true);
	assert.equal((await call("project_list")).projects.length, 0);
	const { projectId } = await call("project_create", { name: "MCP 验收" });
	assert.equal((await call("project_list")).projects[0].projectId, projectId);
	const opened = await call("project_open", { projectId });
	assert.equal(opened.projectId, projectId);
	assert.ok(opened.chatId);
	const context = await call("project_get_context", { projectId });
	assert.equal(context.name, "MCP 验收");
	assert.ok(context.revision);
	await assert.rejects(call("project_get_context", { projectId: "wrong" }), /当前打开的工程/);
	console.log("OpenCut MCP: projects OK");
	const scope = { projectId, chatId: opened.chatId };
	const track = await call("timeline_get", { projectId, selector: "live" });
	assert.equal(track.revision, context.revision);
	assert.deepEqual(track.audioTracks, []);
	assert.deepEqual((await call("timeline_get", { projectId, selector: "available" })).tasks, []);
	assert.equal((await call("project_locate", { projectId, kind: "working_track" })).status, "completed");
	assert.deepEqual((await call("worker_executions", scope)).executions, []);
	assert.equal((await call("asset_list", { projectId })).status, "completed");
	assert.ok(Array.isArray((await call("product_list", { projectId })).products));
	await assert.rejects(call("context_get", { ...scope, chatId: "other" }), /对话已切换/);
	console.log("OpenCut MCP: timeline, worker and media reads OK");
	const another = await call("project_create", { name: "第二个工程" });
	assert.equal((await call("project_open", { projectId: another.projectId })).projectId, another.projectId);
	assert.equal((await call("project_open", { projectId })).projectId, projectId);
	console.log("OpenCut MCP: switching between projects OK");
	await client.close();
	await client.connect(launch());
	assert.equal((await call("project_list")).projects.length, 2);
	assert.equal((await call("project_open", { projectId })).projectId, projectId);
	assert.equal((await call("project_get_context", { projectId })).revision, context.revision);
	console.log("OpenCut MCP: persistent profile after stdio restart OK");
} finally {
	await client.close();
	await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
