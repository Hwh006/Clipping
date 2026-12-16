import { expect, test } from "bun:test";
import { POST } from "./route";

test("editor discovery rejects foreign origins, mismatched ports and ordinary form submissions", async () => {
	const url = "http://127.0.0.1:3101/api/mcp/editor";
	const local = { host: "127.0.0.1:3101", origin: "http://127.0.0.1:3101", "x-opencut-mcp": "discover" };
	const requests = [
		new Request(url, { headers: local }),
		new Request("http://example.test", { method: "POST", headers: local }),
		...[
			{ ...local, origin: "" },
			{ ...local, origin: "http://localhost:3101" },
			{ ...local, host: "127.0.0.1:3102" },
			{ ...local, host: "example.test", origin: "http://example.test" },
			{ ...local, "sec-fetch-site": "cross-site", "x-opencut-mcp": "wait" },
			{ ...local, "x-opencut-mcp": "" },
		].map(headers => new Request(url, { method: "POST", headers })),
	];
	for (const request of requests) {
		const response = await POST(request);
		expect(response.status).toBe(403);
		expect(await response.text()).toBe("");
	}
});
