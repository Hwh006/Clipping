import assert from "node:assert/strict";
import { mkdtemp, rm, stat, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	aiRouteForRequest,
	beginAiOperation,
	dashscopeCredential,
	deepseekCredential,
	readAiSettings,
	resolveRunProfile,
	updateAiSettings,
} from "./ai-settings.mjs";

test("global settings validate a key, keep it server-side, and pin an accepted operation", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "opencut-ai-settings-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const home = join(dir, "library");
	for (const [name, value] of Object.entries({
		OPENCUT_AD_HOME: home,
		OPENCUT_AD_SCRIPT_PROVIDER: "codex",
		OPENCUT_AD_CODEX_MEDIA_MODEL: "gpt-5.6-luna",
		OPENCUT_AD_CODEX_MODEL: "gpt-6.2-astra",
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
	assert.equal(initial.mediaModel, "gpt-5.6-sol");
	assert.equal(initial.chatModel, initial.mediaModel);
	const signal = new AbortController().signal;
	await assert.rejects(
		updateAiSettings(
			{ provider: "deepseek", revision: initial.revision },
			signal,
		),
		{ code: "DEEPSEEK_KEY_MISSING" },
	);
	const { token, operationId } = await beginAiOperation(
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
	const accepted = await aiRouteForRequest(request({ "x-opencut-ai-operation": token }));
	assert.equal(accepted.provider, "codex");
	assert.equal(accepted.mediaModel, "gpt-5.6-sol");
	const old = { ...accepted, chatModel: "gpt-6.2-astra", mediaModel: "gpt-5.6-luna" };
	const records = home + ".ai-settings.json.records";
	await writeFile(join(records, "operations", operationId + ".json"), JSON.stringify(old));
	const fresh = await beginAiOperation(request(), operationId);
	const resume = await aiRouteForRequest(request({ "x-opencut-ai-operation": fresh.token }));
	assert.deepEqual(resume, accepted);
	const ticketPath = join(records, "tickets", token + ".json");
	const ticket = JSON.parse(await readFile(ticketPath, "utf8"));
	await writeFile(ticketPath, JSON.stringify({ ...ticket, route: old }));
	const restarted = await import("./ai-settings.mjs?cold-worker");
	assert.deepEqual(await restarted.aiRouteForRequest(request({ "x-opencut-ai-operation": token })), accepted);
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

test("a restarted worker recovers both route and managed credential after rotation", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "opencut-ai-recovery-"));
	const previous = process.env.OPENCUT_AD_HOME;
	process.env.OPENCUT_AD_HOME = join(dir, "isolated");
	t.after(async () => {
		if (previous === undefined) delete process.env.OPENCUT_AD_HOME;
		else process.env.OPENCUT_AD_HOME = previous;
		await rm(dir, { recursive: true, force: true });
	});
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ choices: [{ message: { content: "OK" } }] }));
	const signal = new AbortController().signal;
	const original = await updateAiSettings({ provider: "deepseek", deepseekKey: "fixture-original" }, signal);
	const request = (headers) => new Request("http://localhost", { headers });
	const a = await beginAiOperation(request({ "x-opencut-ai-revision": original.revision }));
	const updated = await updateAiSettings({ deepseekKey: "fixture-rotated", revision: original.revision }, signal);
	const b = await beginAiOperation(request({ "x-opencut-ai-revision": updated.revision }));
	const { execFileSync } = await import("node:child_process");
	const proof = execFileSync(process.execPath, ["--input-type=module", "-e", `
		import { aiRouteForRequest, beginAiOperation, deepseekCredential } from ${JSON.stringify(new URL("./ai-settings.mjs", import.meta.url).href)};
		const [a,b] = JSON.parse(process.env.TEST_OPERATIONS);
		const resumed = await beginAiOperation(new Request("http://localhost"), a.operationId);
		for (const accepted of [resumed, b]) {
			const route = await aiRouteForRequest(new Request("http://localhost", { headers: { "x-opencut-ai-operation": accepted.token } }));
			const key = (await deepseekCredential(route.credentialRef)).key;
			console.log(JSON.stringify([route.revision, key === "fixture-original" ? "original" : key === "fixture-rotated" ? "rotated" : "incorrect"]));
		}
	`], { env: { ...process.env, TEST_OPERATIONS: JSON.stringify([a,b]) }, encoding: "utf8" });
	assert.deepEqual(proof.trim().split("\n").map((s) => JSON.parse(s)), [[original.revision,"original"],[updated.revision,"rotated"]]);
	assert.doesNotMatch(JSON.stringify([a,b]), /fixture|credentialRef/);
});


test("old Codex footage runs use Sol and retain their frozen settings", () => {
	const old = { providerRef: "openai", transport: "codex", modelId: "gpt-5.6-luna", aiRevision: "original", acceptedMediaTypes: ["video"] };
	assert.deepEqual(resolveRunProfile(old), { ...old, modelId: "gpt-5.6-sol" });
	const explicit = { ...old, providerRef: "deepseek", transport: "api", modelId: "deepseek-flash" };
	assert.equal(resolveRunProfile(explicit), explicit);
});

test("DashScope credentials stay server-side and one default voice survives a restart", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "opencut-audio-settings-"));
	const settingsHome = join(dir, "library");
	for (const [name, value] of Object.entries({ OPENCUT_AD_HOME: settingsHome, DASHSCOPE_API_KEY: "fixture-environment", DASHSCOPE_REGION: "beijing" })) {
		const previous = process.env[name];
		process.env[name] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[name];
			else process.env[name] = previous;
		});
	}
	t.after(() => rm(dir, { recursive: true, force: true }));
	const signal = new AbortController().signal;
	const before = await readAiSettings();
	assert.equal(before.dashscopeSource, "environment");
	assert.equal(before.defaultVoice, null);
	const saved = await updateAiSettings({ dashscopeKey: "fixture-private-key", defaultVoice: "Cherry", dashscopeRegion: "singapore", revision: before.revision }, signal);
	assert.equal(saved.provider, before.provider);
	assert.equal(saved.dashscopeSource, "saved");
	assert.equal((await stat(settingsHome + ".ai-settings.json")).mode & 0o777, 0o600);
	assert.doesNotMatch(JSON.stringify(saved), /fixture-/);
	assert.deepEqual(await dashscopeCredential(), { key: "fixture-private-key", source: "saved", region: "singapore" });
	const changed = await updateAiSettings({ defaultVoice: "Serena", revision: saved.revision }, signal);
	const cold = await import("./ai-settings.mjs?cold-audio-settings");
	assert.equal((await cold.readAiSettings()).defaultVoice, "Serena");
	const cleared = await updateAiSettings({ defaultVoice: null, revision: changed.revision }, signal);
	assert.equal(cleared.defaultVoice, null);
	assert.equal(cleared.dashscopeRegion, "singapore");
});
