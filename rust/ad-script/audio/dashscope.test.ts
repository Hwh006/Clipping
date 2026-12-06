import { expect, test } from "bun:test";
import { createServer } from "node:http";
import WebSocket from "ws";
import { synthesizeNarration, transcribeNarration } from "./dashscope";
import { QWEN_REALTIME_VOICES } from "./voices";

test("the realtime catalog has a unique voice and official preview for all 48 entries", () => {
	expect(QWEN_REALTIME_VOICES).toHaveLength(48);
	expect(new Set(QWEN_REALTIME_VOICES.map((item) => item.id)).size).toBe(48);
	expect(QWEN_REALTIME_VOICES.every((item) => new URL(item.previewUrl).hostname === "help-static-aliyun-doc.aliyuncs.com")).toBe(true);
	expect(QWEN_REALTIME_VOICES.find((item) => item.id === "Kiki")?.language).toBe("中文（粤语）");
});

test("realtime audio fragments are assembled into one complete PCM WAV", async () => {
	const sent: Record<string, unknown>[] = [];
	const text = "剪刀测试。".repeat(110);
	class FakeWebSocket extends EventTarget {
		constructor(url: string, headers: Record<string, string>) {
			super();
			expect(url).toContain("dashscope-intl.aliyuncs.com");
			expect(headers.Authorization).toBe("Bearer test-key");
			queueMicrotask(() => this.dispatchEvent(new Event("open")));
		}
		send(message: string) {
			const data = JSON.parse(message);
			sent.push(data);
			if (data.type === "session.update") queueMicrotask(() => this.message({ type: "session.updated" }));
			if (data.type === "session.finish") queueMicrotask(() => {
				this.message({ type: "response.audio.delta", delta: "AQI=" });
				this.message({ type: "response.audio.delta", delta: "AwQ=" });
				this.message({ type: "session.finished" });
			});
		}
		message(data: unknown) {
			this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
		}
		on() {}
		close() {}
	}
	const result = await synthesizeNarration(
		{ apiKey: "test-key", region: "singapore", text, voice: "Serena" },
		(url, headers) => new FakeWebSocket(url, headers) as unknown as ReturnType<NonNullable<Parameters<typeof synthesizeNarration>[1]>>,
	);
	expect(sent[0].session).toMatchObject({ voice: "Serena", language_type: "Chinese", sample_rate: 24_000 });
	expect(sent.filter((entry) => entry.type === "input_text_buffer.append").map((entry) => entry.text).join("")).toBe(text);
	expect(new TextDecoder().decode(result.wav.slice(0, 4))).toBe("RIFF");
	expect(Array.from(result.wav.slice(44))).toEqual([1, 2, 3, 4]);
	expect(result.durationSeconds).toBe(4 / 48_000);
});

test("a rejected realtime handshake reports authentication instead of a generic connection failure", async () => {
	const server = createServer();
	server.on("upgrade", (request, socket) => {
		expect(request.headers.authorization).toBe("Bearer test-key");
		socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing mock WebSocket port.");
		await expect(synthesizeNarration(
			{ apiKey: "test-key", text: "测试", voice: "Cherry" },
			(_url, headers) => new WebSocket(`ws://127.0.0.1:${address.port}`, { headers }),
		)).rejects.toMatchObject({ code: "AUTHENTICATION", status: 401 });
	} finally {
		server.close();
	}
});

test("file recognition uses private temporary storage and reads signed word timings without forwarding credentials", async () => {
	const realFetch = globalThis.fetch;
	const routes: string[] = [];
	const origin = "https://dashscope-sample.oss-cn-beijing.aliyuncs.com";
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(input);
		routes.push(url.pathname);
		if (url.pathname === "/api/v1/uploads") {
			return Response.json({ data: {
				oss_access_key_id: "test", signature: "signature", policy: "policy", x_oss_object_acl: "private",
				x_oss_forbid_overwrite: "true", upload_dir: "temporary", upload_host: origin,
			} });
		}
		if (url.origin === origin && url.pathname === "/") {
			expect((init?.body as FormData).get("x-oss-object-acl")).toBe("private");
			expect((init?.body as FormData).get("file")).toBeInstanceOf(Blob);
			return new Response();
		}
		if (url.pathname === "/api/v1/services/audio/asr/transcription") {
			expect(new Headers(init?.headers).get("x-dashscope-ossresourceresolve")).toBe("enable");
			const submitted = JSON.parse(String(init?.body));
			expect(submitted.parameters.enable_words).toBe(true);
			expect(submitted.input.file_url).toMatch(/^oss:\/\/temporary\/.+\.wav$/);
			return Response.json({ output: { task_id: "task", task_status: "RUNNING" } });
		}
		if (url.pathname === "/api/v1/tasks/task") {
			return Response.json({ output: { task_status: "SUCCEEDED", result: { transcription_url: `${origin}/result?Signature=test` } } });
		}
		expect(url.href).toBe(`${origin}/result?Signature=test`);
		expect(init?.headers).toBeUndefined();
		return Response.json({ transcripts: [{ channel_id: 0, sentences: [{ words: [
			{ text: "剪刀", begin_time: 400, end_time: 750 },
		] }] }] });
	}) as typeof fetch;
	try {
		expect(await transcribeNarration({ apiKey: "test-key", wav: new Blob(["wav"]) })).toEqual([
			{ text: "剪刀", startSec: 0.4, endSec: 0.75 },
		]);
		expect(routes).toEqual(["/api/v1/uploads", "/", "/api/v1/services/audio/asr/transcription", "/api/v1/tasks/task", "/result"]);
	} finally {
		globalThis.fetch = realFetch;
	}
});
