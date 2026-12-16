import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { id, saved } from "./workbench.mjs";

const mediaTypes = new Map(Object.entries({
	".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
	".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
	".ogg": "audio/ogg", ".flac": "audio/flac",
}));

function requireInside(root, file) {
	const part = relative(root, file);
	if (!part || part === ".." || part.startsWith(".." + sep) || isAbsolute(part))
		throw new Error("素材超出 --input-dir。");
}

async function source(root, path) {
	const candidate = resolve(root, path);
	requireInside(root, candidate);
	const file = await realpath(candidate);
	requireInside(root, file);
	const type = mediaTypes.get(extname(file).toLowerCase());
	if (!type || !(await stat(file)).isFile()) throw new Error("只支持本机媒体文件。");
	return { file, type };
}

// Large media stays out of JSON-RPC. Each URL permits exactly one transfer
// with the workbench origin, never a path supplied by the browser.
export function transfers(options) {
	const endpoints = new Map();
	const jobs = new Map();
	const busy = () => [...jobs.values()].some(job => job.state === "running");
	async function handle(req, res) {
		const endpoint = endpoints.get(req.url);
		if (!endpoint || req.method !== endpoint.method) {
			res.writeHead(404).end();
			return;
		}
		endpoints.delete(req.url);
		await endpoint.run(req, res);
	}

	function install(tool, bridge) {
		function start(name, args) {
			if (bridge.target?.projectId !== args.projectId) throw new Error("请先打开指定工程。");
			if (name === "asset_upload" && !options["input-dir"]) throw new Error("请在 MCP 启动参数中配置 --input-dir。");
			if (name === "export_start" && !options["output-dir"]) throw new Error("请在 MCP 启动参数中配置 --output-dir。");
			if (args.ref && args.ref.projectId !== args.projectId) throw new Error("导出版本必须属于指定工程。");
			if (busy()) throw new Error("请先等待当前文件任务结束。");
			if (jobs.size >= 100) jobs.delete(jobs.keys().next().value);
			const transferId = randomUUID();
			const controller = new AbortController();
			const job = { transferId, projectId: args.projectId, name, state: "running", controller };
			jobs.set(transferId, job);
			const routes = [];
			const offer = (method, run) => {
				const path = "/media/" + randomUUID();
				endpoints.set(path, { method, run });
				routes.push(path);
				return bridge.base + path;
			};
			async function run() {
				const { signal } = controller;
				const { paths, ...input } = args;
				let output;
				let partial;
				try {
					if (paths) {
						const root = await realpath(options["input-dir"]);
						const files = await Promise.all(paths.map(path => source(root, path)));
						input.files = files.map(({ file, type }) => {
							const url = offer("GET", async (_, res) => {
								requireInside(root, await realpath(file));
								res.setHeader("Content-Type", type);
								await pipeline(createReadStream(file), res, { signal });
							});
							return { name: basename(file), url };
						});
					} else {
						const dir = resolve(options["output-dir"]);
						await mkdir(dir, { recursive: true });
						output = join(dir, "opencut-" + transferId + "." + (args.format ?? "mp4"));
						partial = output + ".part";
						input.destination = offer("POST", async (req, res) => {
							await pipeline(req, createWriteStream(partial, { flags: "wx" }), { signal });
							res.writeHead(204).end();
						});
					}
					const result = await bridge.call(name, input, signal, 60 * 60 * 1000);
					job.receipt = result;
					if (result.status === "completed" && output) {
						const { size } = await stat(partial);
						if (!size || size !== result.value.bytes) throw new Error("成片大小与渲染回执不一致。");
						await rename(partial, output);
						job.output = { path: output, bytes: size };
					}
					job.state = result.status;
				} catch (error) {
					job.state = signal.aborted ? "cancel_requested" : "failed";
					job.detail = error.message;
				} finally {
					for (const path of routes) endpoints.delete(path);
					if (partial && !job.output) await rm(partial, { force: true }).catch(() => {});
				}
			}
			void run();
			return { transferId, projectId: args.projectId, state: "running" };
		}

		tool("asset_upload", "从 --input-dir 导入媒体到当前工程。返回 transferId，需查 transfer_get 获取每个文件的实际回执。", {
			projectId: id, paths: z.array(z.string().min(1).max(4096)).min(1).max(50),
			skuId: id.optional(), category: z.enum(["操作演示", "产品展示"]).optional(),
		}, args => start("asset_upload", args), false);
		tool("export_start", "按用户明确导出要求渲染广告成片。指定保存版用 ref，当前轨道使用 expectedRevision。通过 transfer_get 获取文件路径。", {
			projectId: id, request: z.string().min(1).max(22000), ref: saved.optional(),
			expectedRevision: id.optional(), format: z.enum(["mp4", "webm"]).optional(),
		}, args => {
			if (!!args.ref === !!args.expectedRevision) throw new Error("请指定保存版 ref 或当前轨道 expectedRevision 其中一种。");
			return start("export_start", args);
		}, false);
		const scope = { projectId: id, transferId: z.uuid() };
		function lookup(args) {
			const job = jobs.get(args.transferId);
			if (!job || job.projectId !== args.projectId) throw new Error("当前服务没有此工程的文件任务。");
			return job;
		}
		tool("transfer_get", "查询本次服务中的素材导入或导出结果。导出成功后返回 output.path。", scope, args => {
			const { controller, ...report } = lookup(args);
			return report;
		});
		tool("transfer_cancel", "请求停止指定导入或导出任务，已导入的素材保留。", scope, args => {
			const job = lookup(args);
			if (job.state === "running") job.controller.abort();
			return { state: job.state === "running" ? "cancel_requested" : job.state };
		}, false);
	}
	return { handle, install, busy };
}
