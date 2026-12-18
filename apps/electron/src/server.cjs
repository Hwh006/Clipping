const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { join, delimiter } = require("node:path");
const { homedir } = require("node:os");
const { existsSync } = require("node:fs");

function childPath(root) {
	const extra = [join(homedir(), ".local", "bin")];
	if (process.platform === "win32") {
		// Node execFile cannot launch npm's .cmd shim. Locate the native
		// binary without enabling a command shell for model arguments.
		const npm = process.env.APPDATA && join(process.env.APPDATA, "npm");
		if (npm) {
			const pkg = join(npm, "node_modules", "@openai", "codex");
			for (const base of [pkg, join(pkg, "node_modules", "@openai", "codex-win32-x64")]) {
				for (const folder of ["bin", "codex"]) {
					const dir = join(base, "vendor", "x86_64-pc-windows-msvc", folder);
					if (existsSync(join(dir, "codex.exe"))) extra.push(dir);
				}
			}
		}
	} else extra.push("/opt/homebrew/bin", "/usr/local/bin");
	return [join(root, "runtime"), process.env.PATH, ...extra].filter(Boolean).join(delimiter);
}

function binary(root, name) {
	return join(root, "runtime", name + (process.platform === "win32" ? ".exe" : ""));
}

async function startServer(root, userData, port, onExit) {
	const origin = "http://127.0.0.1:" + port;
	const env = {
		...process.env,
		HOSTNAME: "127.0.0.1",
		PORT: String(port),
		NODE_ENV: "production",
		NEXT_PUBLIC_SITE_URL: origin,
		NEXT_TELEMETRY_DISABLED: "1",
		NEXT_PUBLIC_CLIPPING_DESKTOP: "1",
		// These Web-only integrations are not configured in the local edition.
		DATABASE_URL: "postgresql://localhost/clipping",
		BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
		UPSTASH_REDIS_REST_URL: "http://127.0.0.1:8079",
		UPSTASH_REDIS_REST_TOKEN: "",
		NEXT_PUBLIC_MARBLE_API_URL: "https://api.marblecms.com",
		MARBLE_WORKSPACE_KEY: "",
		OPENCUT_AD_HOME: join(userData, "Workspace", "AdLibrary"),
		FFMPEG_PATH: binary(root, "ffmpeg"),
		FFPROBE_PATH: binary(root, "ffprobe"),
		PATH: childPath(root),
	};
	delete env.NODE_OPTIONS;
	delete env.NODE_PATH;
	const child = spawn(binary(root, "node"), [join(root, "runtime", "local-server.cjs")], {
		cwd: join(root, "server", "apps", "web"),
		env,
		windowsHide: true,
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	});
	let stopping = false;
	let lastError = "";
	child.stderr.on("data", (chunk) => {
		lastError = (lastError + chunk).slice(-1600);
	});
	function stop() {
		stopping = true;
		if (child.connected) child.send("stop", () => {});
		if (child.exitCode === null) setTimeout(() => child.kill(), 2000).unref();
	}
	try {
		const key = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("本地服务启动超时")), 30000);
			child.once("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.once("exit", () => {
				clearTimeout(timer);
				reject(new Error(lastError || "本地服务启动失败"));
			});
			child.once("message", (message) => {
				clearTimeout(timer);
				if (/^[a-f0-9]{64}$/.test(message.key)) resolve(message.key);
				else reject(new Error("无法确认本地服务身份"));
			});
		});
		const response = await fetch(origin + "/api/health", {
			headers: { "x-clipping-key": key },
			signal: AbortSignal.timeout(30000),
		});
		if (!response.ok || (await response.text()) !== "OK") throw new Error(lastError || "本地服务无法响应");
		child.once("exit", () => {
			if (!stopping) onExit();
		});
		return { origin, key, stop };
	} catch (error) {
		stop();
		throw error;
	}
}
module.exports = { startServer, binary };
