import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	aiRouteForRequest,
	beginAiOperation,
	deepseekCredential,
	readAiSettings,
	updateAiSettings,
} from "./ai-settings.mjs";

test("global settings validate a key, keep it server-side, and pin an accepted operation", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "opencut-ai-settings-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const home = join(dir, "library");
	for (const [name, value] of Object.entries({
		OPENCUT_AD_HOME: home,
		OPENCUT_AD_SCRIPT_PROVIDER: "codex",
		OPENCUT_AD_SCRIPT_BASE_URL: "https://ignored.test",
		DEEPSEEK_API_KEY: "",
	})) {
		const previous = process.env[name];
		process.env[name] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[name];
			else process.env[name] = previous;
		});
	}
	const request = (headers) =>
		new Request("http://localhost/api/ai-settings", { headers });
	const initial = await readAiSettings();
	assert.equal(initial.provider, "codex");
	const signal = new AbortController().signal;
	await assert.rejects(
		updateAiSettings(
			{ provider: "deepseek", revision: initial.revision },
			signal,
		),
		{ code: "DEEPSEEK_KEY_MISSING" },
	);
	const { token } = await beginAiOperation(
		request({ "x-opencut-ai-revision": initial.revision }),
	);
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(url, "https://api.deepseek.com/chat/completions");
		assert.equal(JSON.parse(options.body).model, "deepseek-flash");
		return options.headers.Authorization === "Bearer fixture-valid"
			? Response.json({ choices: [{ message: { content: "OK" } }] })
			: new Response("untrusted details", { status: 401 });
	});
	const current = await updateAiSettings(
		{
			provider: "deepseek",
			deepseekKey: "fixture-valid",
			revision: initial.revision,
		},
		signal,
	);
	assert.equal(current.provider, "deepseek");
	assert.equal(current.chatModel, current.mediaModel);
	assert.equal(current.deepseekSource, "saved");
	assert.doesNotMatch(JSON.stringify(current), /fixture-valid/);
	assert.equal((await stat(home + ".ai-settings.json")).mode & 0o777, 0o600);
	assert.equal(
		(await aiRouteForRequest(request({ "x-opencut-ai-operation": token })))
			.provider,
		"codex",
	);
	assert.equal((await aiRouteForRequest(request())).provider, "deepseek");
	await assert.rejects(
		beginAiOperation(request({ "x-opencut-ai-revision": initial.revision })),
		{ code: "AI_SETTINGS_CHANGED" },
	);
	await assert.rejects(
		updateAiSettings(
			{ deepseekKey: "fixture-invalid", revision: current.revision },
			signal,
		),
		{ code: "DEEPSEEK_VALIDATION_FAILED" },
	);
	assert.equal((await deepseekCredential()).key, "fixture-valid");
	assert.deepEqual(await readAiSettings(), current);
});
