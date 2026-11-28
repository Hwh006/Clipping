import { afterEach, expect, spyOn, test } from "bun:test";
import { readMediaFile } from "./read-media-file";

const chunkSize = 8 * 1024 * 1024;
const url = "/api/ad-library/media?ref=original.mp4&projectId=test-project";
const browser: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> } = globalThis;
const fetchSpy = () => spyOn(browser, "fetch");
afterEach(() => { fetchSpy().mockRestore(); });

test("timeline import discovers the full size and reads large originals in verified project-scoped ranges", async () => {
	const size = chunkSize + 1;
	const signal = new AbortController().signal;
	const calls: string[] = [];
	fetchSpy().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
		expect(input).toBe(url);
		expect(init?.signal).toBe(signal);
		if (init?.method === "HEAD") return new Response(null, { headers: { "accept-ranges": "bytes", "content-length": String(size) } });
		const range = new Headers(init?.headers).get("range")!;
		calls.push(range);
		const body = range === "bytes=0-8388607" ? new Uint8Array(chunkSize) : Uint8Array.of(247);
		return new Response(body, { status: 206, headers: { "content-range": range.replace("=", " ") + "/" + size, "content-type": "video/mp4" } });
	});
	const file = await readMediaFile({ name: "原片.mp4", url, signal });
	expect(calls).toEqual(["bytes=0-8388607", "bytes=8388608-8388608"]);
	expect(file.size).toBe(size);
	expect(file.type).toBe("video/mp4");
	expect(new Uint8Array(await file.slice(-1).arrayBuffer())[0]).toBe(247);
});

test("a different source length cannot be assembled into a file", async () => {
	fetchSpy().mockImplementation(async () => new Response(new Uint8Array(2), {
		status: 206, headers: { "content-range": "bytes 0-1/2" },
	}));
	await expect(readMediaFile({ url, name: "原片.mp4", size: chunkSize + 1 })).rejects.toThrow("范围已变化");
});
