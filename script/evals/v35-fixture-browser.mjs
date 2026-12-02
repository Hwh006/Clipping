import assert from "node:assert/strict";
import http from "node:http";
import { StringDecoder } from "node:string_decoder";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { execFile as exec } from "node:child_process";
import { cp, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const execFile = promisify(exec);
// A local playwright-core installation is sufficient. OPENCUT_PLAYWRIGHT_MODULE may name another installed copy.
const require = createRequire(import.meta.url);
const toolkit = new URL(
	"../../../OpenFilm-Ads/packages/openfilm/package.json",
	import.meta.url,
);
let playwright;
if (process.env.OPENCUT_PLAYWRIGHT_MODULE)
	playwright = require(resolve(process.env.OPENCUT_PLAYWRIGHT_MODULE));
else {
	try {
		playwright = require("playwright-core");
	} catch (error) {
		if (error.code !== "MODULE_NOT_FOUND") throw error;
		playwright = createRequire(toolkit)("playwright-core");
	}
}
const { chromium } = playwright;
export async function cloneFixture(source, destination, recursive = false) {
	if (process.platform === "darwin") {
		try {
			await execFile("cp", [recursive ? "-cR" : "-c", source, destination]);
			return;
		} catch (error) {
			if (!/not supported|cross-device link/iu.test(error.stderr ?? ""))
				throw error;
		}
	}
	await cp(source, destination, { recursive });
}
export async function openFixtureWorkbench({
	server,
	original,
	sourceProfile,
	profileOut,
	existingProfile,
	onProjectTurn,
	onProjectCommand,
}) {
	server = new URL(server);
	original = new URL(original);

	assert.ok([server, original].every((url) => url.hostname === "127.0.0.1"));
	assert.ok(existingProfile || sourceProfile);
	assert.ok(
		!existingProfile || !profileOut,
		"已有隔离 profile 和新 profile 不能同时指定。",
	);
	const dir = await mkdtemp(join(tmpdir(), "opencut-project-edit-"));
	const destination = existingProfile ?? profileOut ?? join(dir, "profile");
	if (
		!existingProfile &&
		(await lstat(destination).then(
			() => true,
			(e) => {
				if (e.code === "ENOENT") return false;
				throw e;
			},
		))
	)
		throw new Error("验收 profile 输出位置必须是新的，以免覆盖已有工程。");
	if (existingProfile) assert.ok((await lstat(destination)).isDirectory());
	else await cloneFixture(sourceProfile, destination, true);
	// IndexedDB and OPFS keep their original origin, while all application requests reach the new worktree.
	const proxy = http.createServer((req, res) => {
		const url = new URL(req.url, original);
		if (url.origin !== original.origin) {
			res.writeHead(404).end();
			return;
		}
		const tracing =
			onProjectTurn &&
			req.method === "POST" &&
			url.pathname === "/api/ad-runtime/pi";
		const body = [];
		if (tracing) req.on("data", (chunk) => body.push(chunk));
		const upstream = http.request(
			new URL(url.pathname + url.search, server),
			{
				method: req.method,
				headers: { ...req.headers, host: server.host, origin: server.origin },
			},
			(reply) => {
				if (tracing) {
					const input = JSON.parse(Buffer.concat(body).toString());
					if (input.kind === "project") {
						const response = [];
						const decoder = new StringDecoder("utf8");
						let pending = "";
						reply.on("data", (chunk) => {
							response.push(chunk);
							if (!onProjectCommand) return;
							const lines = (pending + decoder.write(chunk)).split("\n");
							pending = lines.pop();
							for (const line of lines)
								if (line.trim()) {
									const event = JSON.parse(line);
									if (event.type === "tool") onProjectCommand(input, event);
								}
						});
						reply.on("end", () =>
							onProjectTurn(
								input,
								reply.statusCode,
								Buffer.concat(response).toString(),
							),
						);
					}
				}
				res.writeHead(reply.statusCode, reply.headers);
				reply.pipe(res);
			},
		);
		upstream.on("error", (err) => {
			if (!res.headersSent) res.writeHead(502);
			res.end(err.message);
		});
		req.pipe(upstream);
	});
	await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	const sockets = new Set();
	proxy.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	const context = await chromium.launchPersistentContext(destination, {
		channel: "chrome",
		headless: true,
		proxy: { server: "http://127.0.0.1:" + proxy.address().port },
		args: ["--proxy-bypass-list=<-loopback>", "--disk-cache-size=1048576"],
	});
	context.fixtureProfile = destination;
	const page = await context.newPage();
	if (existingProfile) {
		const cdp = await context.newCDPSession(page);
		await cdp.send("Browser.grantPermissions", {
			origin: original.origin,
			permissions: ["durableStorage"],
		});
		await context.addInitScript(() => {
			void navigator.storage?.persist().catch(() => undefined);
		});
	}
	return {
		page,
		context,
		close: async () => {
			const stopped = new Promise((resolve) => proxy.close(resolve));
			for (const socket of sockets) socket.destroy();
			try {
				await context.close();
			} finally {
				await stopped;
				await rm(dir, { recursive: true, force: true });
			}
		},
	};
}
