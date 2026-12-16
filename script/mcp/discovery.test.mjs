import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocket } from "ws";
import { createBridge } from "./bridge.mjs";
import { discoverEditor, registerEditor, waitForRegistration } from "./discovery.mjs";

const origin = "http://127.0.0.1:3101";
const other = "http://localhost:3101";
const previous = process.env.OPENCUT_MCP_HOME;
const home = await mkdtemp(join(tmpdir(), "opencut-discovery-"));
process.env.OPENCUT_MCP_HOME = home;
test.after(async () => {
	if (previous === undefined) delete process.env.OPENCUT_MCP_HOME;
	else process.env.OPENCUT_MCP_HOME = previous;
	await rm(home, { recursive: true, force: true });
});

async function connect(code, source = origin) {
	assert.match(code, /^[1-9]\d{0,4}\.[0-9a-f]{64}$/);
	const [port, token] = code.split(".");
	const socket = new WebSocket("ws://127.0.0.1:" + port + "/editor", "opencut." + token, { origin: source });
	await once(socket, "open");
	return socket;
}

test("an idle workbench wakes on launch, handles an existing registration and cancels on navigation", { timeout: 4_000 }, async t => {
	const cancelled = new AbortController();
	const first = waitForRegistration(origin, cancelled.signal);
	cancelled.abort();
	await first;
	const pending = waitForRegistration(origin, t.signal);
	const bridge = await createBridge(origin, null, { editor: true });
	t.after(() => bridge.close());
	await pending;
	await waitForRegistration(origin, t.signal);
	assert.ok(await discoverEditor(origin));
});

test("editor tickets are scoped to one origin and tab, expire and cannot be replayed", async (t) => {
	const bridge = await createBridge(origin, null, { editor: true });
	t.after(() => bridge.close());
	assert.equal(bridge.code, undefined);
	assert.equal(await discoverEditor(other), null);
	assert.equal(await discoverEditor(origin + "/"), null);
	assert.equal(await discoverEditor("http://127.0.0.1:3102"), null);
	const code = await discoverEditor(origin);
	assert.equal(await discoverEditor(origin), null);
	await assert.rejects(connect(code, other));
	const socket = await connect(code);
	assert.equal(await discoverEditor(origin), null);
	socket.close();
	await once(socket, "close");
	await assert.rejects(connect(code));
	const next = await discoverEditor(origin);
	assert.notEqual(next, code);
	const later = Date.now() + 10_000;
	t.mock.method(Date, "now", () => later);
	await assert.rejects(connect(next));
	assert.notEqual(await discoverEditor(origin), null);
});

test("concurrent clients have independent registrations and managed workspaces remain private", async (t) => {
	const managed = await createBridge(origin);
	t.after(() => managed.close());
	assert.equal(await discoverEditor(origin), null);
	const socket = await connect(managed.code);
	socket.close();
	await once(socket, "close");
	const clients = await Promise.all([1, 2].map(() => createBridge(origin, null, { editor: true })));
	t.after(() => clients.forEach(bridge => bridge.close()));
	const codes = await Promise.all([1, 2, 3].map(() => discoverEditor(origin)));
	assert.equal(codes.filter(Boolean).length, 2);
	assert.deepEqual(codes.filter(Boolean).map(code => code.split(".")[0]).sort(),
		clients.map(bridge => new URL(bridge.base).port).sort());
});

test("a reused port cannot impersonate an editor or learn the long-lived registration key", async (t) => {
	let received;
	const impostor = createServer((req, res) => {
		received = JSON.stringify([req.url, req.headers]);
		res.writeHead(204, { "X-OpenCut-Ticket": "f".repeat(64), "X-OpenCut-Auth": req.headers["x-opencut-auth"] }).end();
	});
	impostor.listen(0, "127.0.0.1");
	await once(impostor, "listening");
	t.after(() => impostor.close());
	const registration = registerEditor(origin, impostor.address().port);
	t.after(() => registration.close());
	const [record] = (await readdir(home, { recursive: true })).filter(name => name.endsWith(".bridge"));
	const key = (await readFile(join(home, record), "utf8")).split(".")[1];
	assert.equal(await discoverEditor(origin), null);
	assert.ok(received && !received.includes(key));
});

test("stdio gives a link offline, waits for the editor before calling a tool and unregisters on EOF", async (t) => {
	const client = new Client({ name: "workbench-test", version: "1" });
	t.after(() => client.close());
	await client.connect(new StdioClientTransport({
		command: process.execPath, args: [fileURLToPath(new URL("server.mjs", import.meta.url)), "--origin", origin],
		env: { OPENCUT_MCP_HOME: home },
	}));
	const call = async name => {
		const result = await client.callTool({ name, arguments: {} });
		assert.ok(!result.isError, result.content[0].text);
		return result.structuredContent;
	};
	const offline = await call("connection_info");
	assert.equal(offline.connected, false);
	assert.equal(offline.pairingCode, undefined);
	assert.ok(offline.hint.includes(origin + "/projects"));
	const pending = call("project_list");
	const socket = await connect(await discoverEditor(origin));
	socket.send(JSON.stringify({ type: "ready", projectId: "p", chatId: "c" }));
	const [message] = await once(socket, "message");
	const { id, name } = JSON.parse(message);
	assert.equal(name, "project_list");
	socket.send(JSON.stringify({ id, value: { projects: [] } }));
	assert.deepEqual(await pending, { projects: [] });
	const online = await call("connection_info");
	assert.equal(online.connected, true);
	assert.equal(online.chatId, "c");
	assert.equal(await discoverEditor(origin), null);
	await client.close();
	assert.equal(await discoverEditor(origin), null);
	assert.ok(!(await readdir(home, { recursive: true })).some(name => name.endsWith(".bridge")));
});
