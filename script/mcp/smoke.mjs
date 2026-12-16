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
const transport = new StdioClientTransport({
	command: process.execPath,
	args: [fileURLToPath(new URL("server.mjs", import.meta.url)), "--mode", "headless", "--profile", profile, "--origin", origin],
});
async function call(name, args = {}) {
	const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
	assert.ok(!reply.isError, name + ": " + reply.content[0].text);
	return reply.structuredContent;
}
try {
	await client.connect(transport);
	const { tools } = await client.listTools();
	assert.ok(tools.some(tool => tool.name === "project_open"));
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
} finally {
	await client.close();
	await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
