// Create only this checkout's project connector. Never overwrite an existing
// connector file or change the user's global WorkBuddy settings or trust list.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isLocalOrigin } from "./discovery.mjs";

const origin = process.argv[2] ?? "http://127.0.0.1:3101";
if (!isLocalOrigin(origin)) throw new Error("请指定本机工作台地址，例如 http://127.0.0.1:3101");
const dir = new URL("../../.workbuddy/", import.meta.url);
const file = new URL("mcp.json", dir);
const server = fileURLToPath(new URL("server.mjs", import.meta.url));
const opencut = { command: "node", args: [server, "--mode", "editor", "--origin", origin] };
await mkdir(dir, { recursive: true });
try {
	await writeFile(file, JSON.stringify({ mcpServers: { opencut } }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
	if (error.code !== "EEXIST") throw error;
	const existing = JSON.parse(await readFile(file, "utf8")).mcpServers?.opencut;
	if (existing?.command !== opencut.command || JSON.stringify(existing?.args) !== JSON.stringify(opencut.args))
		throw new Error("已有 .workbuddy/mcp.json，已保留原配置。请在 mcpServers 中核对该条目 " + JSON.stringify({ opencut }));
}
console.log("WorkBuddy 项目连接器已就绪", fileURLToPath(file), origin);
