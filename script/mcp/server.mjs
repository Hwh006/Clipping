import { parseArgs } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createBridge } from "./bridge.mjs";
import { workspace } from "./workspace.mjs";
import { registerWorkbench, id } from "./workbench.mjs";
import { transfers } from "./transfers.mjs";

const { values: options } = parseArgs({
	options: {
		mode: { type: "string", default: "editor" },
		origin: { type: "string", default: "http://127.0.0.1:3101" },
		profile: { type: "string" },
		channel: { type: "string" },
		"input-dir": { type: "string" },
		"output-dir": { type: "string" },
	},
});
const url = new URL(options.origin);
if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.protocol !== "http:" ||
	url.origin !== options.origin || !["editor", "headless", "window"].includes(options.mode))
	throw new Error("使用本地 OpenCut HTTP 源和 editor、headless 或 window 模式。");

const files = transfers(options);
const bridge = await createBridge(options.origin, files.handle);
const host = workspace(bridge, options);
const mcp = new McpServer({ name: "opencut", version: "1.0.0" }, {
	instructions: "先调用 connection_info，检查项目和会话。新建后用 project_open 打开项目。写入中断时先读回，避免重复提交。",
});

let switching = false;
function tool(name, description, properties, run, readOnlyHint = true) {
	mcp.registerTool(name, { description, inputSchema: z.strictObject(properties), annotations: { readOnlyHint } },
		async (args, { signal }) => {
			try {
				if (name !== "transfer_get" && name !== "transfer_cancel") await host.ensure();
				if (switching && !readOnlyHint) throw new Error("工程切换中，请等待 project_open 返回。");
				const result = await (run ? run(args, signal) : bridge.call(name, args, signal));
				const data = result && typeof result === "object" && !Array.isArray(result) ? result : { value: result ?? null };
				const images = name === "get_frames" ? data.images ?? [] : [];
				if (name === "get_frames") delete data.images;
				return { content: [{ type: "text", text: JSON.stringify(data) }, ...images], structuredContent: data };
			} catch (error) {
				return { isError: true, content: [{ type: "text", text: error.message || String(error) }] };
			}
		});
}

registerWorkbench(tool);
files.install(tool, bridge);
tool("connection_info", "查看连接。手动模式未连接时，将配对码交给本机用户，在剪辑 Agent 的 MCP 按钮中输入。", {},
	() => ({ mode: options.mode, origin: options.origin, connected: Boolean(bridge.target),
		canImport: Boolean(options["input-dir"]), canExport: Boolean(options["output-dir"]),
		...(bridge.target || (options.mode === "editor" ? { pairingCode: bridge.code } : {})) }));
tool("project_list", "列出已连接浏览器工作区内的工程。", {});
tool("project_create", "新建空工程，返回实际保存的项目 ID，保留当前视图。", { name: id }, undefined, false);
tool("project_open", "切换至指定工程，等到剪辑 Agent 对话就绪。", { projectId: id }, async (args, signal) => {
	if (files.busy()) throw new Error("请先等待当前文件任务结束。");
	switching = true;
	try {
		await bridge.call("project_open", args, signal);
		return await host.ready(args.projectId, signal);
	} finally {
		switching = false;
	}
}, false);
tool("project_get_context", "查看当前工程、场景、时间线修订及对话绑定。", { projectId: id });

mcp.server.onclose = () => { void host.close(); };
// The SDK transport listens for input data and errors. EOF also needs to
// release the loopback listener and the managed Chrome profile.
process.stdin.once("end", () => { void mcp.close(); });
for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => { void mcp.close(); });
await mcp.connect(new StdioServerTransport());
