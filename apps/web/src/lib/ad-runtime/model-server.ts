import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
export const maxImageBytes = 3 * 1024 * 1024;
export async function readJson(request: Request) {
	const limit = 5 * 1024 * 1024;
	const reader = request.body?.getReader();
	if (!reader) throw new Error("请发送有效的工作台请求。");
	const parts: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			length += chunk.value.length;
			if (length > limit) {
				await reader.cancel();
				throw new Error("消息和附件过大，请缩小图片。");
			}
			parts.push(chunk.value);
		}
		return JSON.parse(Buffer.concat(parts, length).toString("utf8"));
	} finally {
		reader.releaseLock();
	}
}
function decodeImages(images: { dataUrl: string }[]) {
	let size = 0;
	return images.map(({ dataUrl }) => {
		const match = dataUrl.match(
			/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/,
		);
		if (!match) throw new Error("附件请使用有效的 JPEG 或 PNG 图片。");
		const bytes = Buffer.from(match[2], "base64");
		size += bytes.length;
		if (size > maxImageBytes) throw new Error("图片合计请控制在 3 MiB 以内。");
		const header = bytes.subarray(0, 8).toString("hex");
		const jpeg =
			match[1] === "jpeg" &&
			header.startsWith("ffd8ff") &&
			bytes.subarray(-2).toString("hex") === "ffd9";
		const png =
			match[1] === "png" &&
			header === "89504e470d0a1a0a" &&
			bytes.subarray(12, 16).toString() === "IHDR" &&
			bytes.subarray(-8, -4).toString() === "IEND";
		if (!jpeg && !png) throw new Error("图片内容与 JPEG/PNG 格式不符。");
		return { bytes, ext: jpeg ? "jpg" : "png" };
	});
}
export async function runModel({
	prompt,
	signal,
	outputSchema,
	images = [],
}: {
	prompt: string;
	signal: AbortSignal;
	outputSchema: object;
	images?: { dataUrl: string }[];
}) {
	const dir = await mkdtemp(join(tmpdir(), "opencut-storyboard-"));
	try {
		const out = join(dir, "board.json");
		const schema = join(dir, "schema.json");
		await writeFile(schema, JSON.stringify(outputSchema));
		const args = [
			"exec",
			"--ignore-user-config",
			"--ignore-rules",
			"--ephemeral",
			"--skip-git-repo-check",
			"--sandbox",
			"read-only",
			"-c",
			'web_search="disabled"',
		];
		for (const feature of [
			"shell_tool",
			"unified_exec",
			"apps",
			"plugins",
			"hooks",
			"multi_agent",
			"in_app_browser",
			"memories",
		])
			args.push("--disable", feature);
		const model = process.env.OPENCUT_AD_SCRIPT_MODEL;
		if (model) args.push("--model", model);
		for (const [i, image] of decodeImages(images).entries()) {
			const path = join(dir, "frame-" + i + "." + image.ext);
			await writeFile(path, image.bytes);
			args.push("--image", path);
		}
		args.push("--output-schema", schema, "--output-last-message", out, "-");
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
		deadline.throwIfAborted();
		await new Promise<void>((resolve, reject) => {
			const proc = spawn("codex", args, {
				cwd: dir,
				stdio: ["pipe", "ignore", "ignore"],
				signal: deadline,
			});
			proc.once("error", () =>
				reject(
					new Error(
						deadline.aborted
							? "分镜 Agent 已超时或取消。"
							: "无法启动 Codex CLI，请检查安装和登录。",
					),
				),
			);
			proc.once("close", (code) =>
				code === 0
					? resolve()
					: reject(
							new Error("Codex 分镜调用失败，请检查登录状态与所选模型后重试。"),
						),
			);
			proc.stdin.on("error", () => {});
			proc.stdin.end(prompt);
		});
		return JSON.parse(await readFile(out, "utf8"));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
export function rejectsRemoteRequest(request: Request) {
	const url = new URL(request.url);
	const origin = request.headers.get("origin");
	const host = request.headers.get("host") || url.host;
	const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);
	return (
		!localHost ||
		!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
		(origin && origin !== url.protocol + "//" + host) ||
		request.headers.get("sec-fetch-site") === "cross-site"
	);
}
