import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { lstat, readdir, readFile, unlink } from "node:fs/promises";
import { get } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

export function isLocalOrigin(origin) {
	if (!URL.canParse(origin)) return false;
	const url = new URL(origin);
	return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && url.origin === origin;
}

function directory(origin) {
	const home = process.env.OPENCUT_MCP_HOME || join(homedir(), ".opencut", "mcp");
	return join(home, createHash("sha256").update(origin).digest("hex"));
}

function privateDirectory(stat) {
	return stat?.isDirectory() && (!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o077)));
}

function prepareDirectory(origin) {
	const dir = directory(origin);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (!privateDirectory(lstatSync(dir)))
		throw new Error("请为 OPENCUT_MCP_HOME 指定当前用户的私有目录。");
	return dir;
}

// Keep idle workbenches quiet. Arm the watcher before checking for an
// existing server so a client starting between the two cannot be missed.
export async function waitForRegistration(origin, signal) {
	if (signal.aborted || !isLocalOrigin(origin)) return;
	const dir = prepareDirectory(origin);
	const watcher = watch(dir, { persistent: false });
	const timeout = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
	try {
		await new Promise((resolve) => {
			const finish = () => {
				timeout.removeEventListener("abort", finish);
				resolve();
			};
			timeout.addEventListener("abort", finish, { once: true });
			watcher.once("error", finish);
			watcher.on("change", (_, file) => { if (!file || file.endsWith(".bridge")) finish(); });
			readdir(dir).then(files => { if (files.some(file => file.endsWith(".bridge"))) finish(); }, finish);
		});
	} finally {
		watcher.close();
	}
}

const random = () => randomBytes(32).toString("hex");
const sign = (key, value) => createHmac("sha256", key).update(value).digest("hex");
const valid = (actual, expected) => typeof actual === "string" && /^[a-f0-9]{64}$/.test(actual)
	&& timingSafeEqual(Buffer.from(actual), Buffer.from(expected));

// Only the two local Node processes share the registration key. A browser
// gets a single-use ticket, and only after the port owner proves its identity.
export function registerEditor(origin, port) {
	const dir = prepareDirectory(origin);
	const file = join(dir, process.pid + "-" + randomUUID() + ".bridge");
	const key = random();
	writeFileSync(file + ".tmp", port + "." + key, { flag: "wx", mode: 0o600 });
	renameSync(file + ".tmp", file);

	let ticket;
	let expires = 0;
	return {
		issue(req, res) {
			const nonce = req.headers["x-opencut-nonce"];
			if (req.method !== "GET" || req.headers.origin || Date.now() < expires ||
				!/^[a-f0-9]{64}$/.test(nonce) || !valid(req.headers["x-opencut-auth"], sign(key, "request:" + nonce))) {
				res.writeHead(403).end();
				return;
			}
			ticket = random();
			expires = Date.now() + 2_000;
			res.writeHead(204, {
				"Cache-Control": "no-store",
				"X-OpenCut-Ticket": ticket,
				"X-OpenCut-Auth": sign(key, "response:" + nonce + ":" + ticket),
			}).end();
		},
		accept(protocol) {
			if (Date.now() >= expires || protocol !== "opencut." + ticket) return false;
			expires = 0;
			ticket = undefined;
			return true;
		},
		close() {
			rmSync(file, { force: true });
		},
	};
}

function requestTicket(port, key) {
	const nonce = random();
	return new Promise((resolve) => {
		const request = get({
			host: "127.0.0.1", port, path: "/discover", agent: false, signal: AbortSignal.timeout(600),
			headers: { "X-OpenCut-Nonce": nonce, "X-OpenCut-Auth": sign(key, "request:" + nonce) },
		}, (res) => {
			res.resume();
			const ticket = res.headers["x-opencut-ticket"];
			const proof = sign(key, "response:" + nonce + ":" + ticket);
			resolve(res.statusCode === 204 && /^[a-f0-9]{64}$/.test(ticket) &&
				valid(res.headers["x-opencut-auth"], proof) ? port + "." + ticket : null);
		});
		request.on("error", () => resolve(null));
	});
}

export async function discoverEditor(origin) {
	if (!isLocalOrigin(origin)) return null;
	const dir = directory(origin);
	if (!privateDirectory(await lstat(dir).catch(() => null))) return null;
	for (const name of await readdir(dir).catch(() => [])) {
		const pid = /^(\d+)-[a-f0-9-]+\.bridge$/.exec(name)?.[1];
		if (!pid) continue;
		const file = join(dir, name);
		try { process.kill(Number(pid), 0); } catch (error) {
			if (error.code === "ESRCH") await unlink(file).catch(() => {});
			continue;
		}
		const entry = await readFile(file, "utf8").catch(() => "");
		const match = /^([1-9]\d{0,4})\.([a-f0-9]{64})$/.exec(entry);
		if (!match || Number(match[1]) > 65535) continue;
		const code = await requestTicket(Number(match[1]), match[2]);
		if (code) return code;
	}
	return null;
}
