import assert from "node:assert/strict";
import { mkdtemp, rm, stat, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codexModelChoices, mediaRoute, modelPreferences, updateModelPreferences } from "../../rust/ad-script/codex-model.mjs";
import {
	aiRouteForRequest,
	beginAiOperation,
	dashscopeCredential,
	deepseekCredential,
	readAiSettings,
	resolveRunProfile,
	updateAiSettings,
} from "./ai-settings.mjs";

async function checkSettingsFile(file) {
	const info = await stat(file);
	assert.ok(info.isFile());
	// Windows reports a synthetic mode, not POSIX owner/group permissions.
	if (process.platform !== "win32") assert.equal(info.mode & 0o777, 0o600);
}

test("Codex combines public CLI alternatives with account effort limits without disclosing private entries", () => {
	const account = { slug: "gpt-active", visibility: "list", input_modalities: ["text", "image"] };
	const choices = codexModelChoices({ models: [account] }, account.slug, { models: [
		{ ...account, supported_reasoning_levels: [{ effort: "high" }] },
		{ ...account, slug: "gpt-extra" },
		{ ...account, slug: "gpt-internal", visibility: "hide" },
		{ ...account, slug: "gpt-text-only", input_modalities: ["text"] },
	] });
	assert.deepEqual(choices, [
		{ id: "gpt-active", label: "Active", efforts: ["default"] },
		{ id: "gpt-extra", label: "Extra", efforts: ["default"], bundled: true },
	]);
});

test("the first chat change preserves a pre-upgrade material model even when the CLI is offline", () => {
	const old = { codexModel: "gpt-6.2-sol", codexEffort: "high" };
	const before = modelPreferences(old, "codex");
	assert.equal(before.mediaModel, old.codexModel);
	const choices = codexModelChoices(null, old.codexModel, null, "gpt-6.3-astra");
	assert.deepEqual(choices.map(model => model.id), ["gpt-6.2-sol", "gpt-6.3-astra"]);
	const change = updateModelPreferences(old, "codex", { codexModel: "gpt-6.3-astra" }, choices);
	assert.equal(modelPreferences(change, "codex").mediaModel, old.codexModel);
	const mediaOnly = updateModelPreferences(old, "codex", { mediaModel: "gpt-6.3-astra" }, choices);
	assert.equal(mediaOnly.codexModel, old.codexModel);
	assert.equal(mediaOnly.codexEffort, old.codexEffort);
});

test("Codex validates independent chat and media choices and pins both across changes", async t => {
	const dir = await mkdtemp(join(tmpdir(), "opencut-model-picker-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	for (const [name, value] of Object.entries({
		OPENCUT_AD_HOME: join(dir, "library"), OPENCUT_AD_SCRIPT_PROVIDER: "codex", CODEX_HOME: dir,
		DEEPSEEK_API_KEY: "test-only",
	})) {
		const previous = process.env[name];
		process.env[name] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[name];
			else process.env[name] = previous;
		});
	}
	const model = (slug, efforts) => ({
		slug, visibility: "list", input_modalities: ["text", "image"], base_instructions: "private",
		supported_reasoning_levels: efforts.map(effort => ({ effort })),
	});
	await writeFile(join(dir, "models_cache.json"), JSON.stringify({ models: [
		model("gpt-6.3-astra", ["low", "high", "persistent", "bogus"]),
		model("gpt-6.2-sol", ["low", "medium"]),
		{ ...model("gpt-other", ["medium"]), visibility: "hide" },
		{ ...model("gpt-no-images", ["low"]), input_modalities: ["text"] },
		model("gpt-x --model other", []),
	] }));
	const request = token => new Request("http://localhost", { headers: token ? { "x-opencut-ai-operation": token } : {} });
	const initial = await readAiSettings();
	assert.equal(initial.reasoningEffort, "default");
	assert.deepEqual(initial.codexModels.slice(0, 2).map(m => m.label), ["6.3 Astra", "6.2 Sol"]);
	assert.ok(initial.codexModels.some(m => m.id === "gpt-5.6-sol"));
	assert.deepEqual(initial.codexModels[0].efforts, ["default", "low", "high", "persistent"]);
	assert.doesNotMatch(JSON.stringify(initial), /private|test-only/);
	const signal = new AbortController().signal;
	const save = change => updateAiSettings(change, signal);
	for (const change of [{ codexModel: "gpt-other" }, { codexModel: "gpt-6.2-sol", reasoningEffort: "max" },
		{ mediaModel: "gpt-other" }, { mediaModel: "gpt-no-images" },
		{ codexModel: "gpt-6.3-astra", mediaModel: "gpt-x --model other" },
		{ reasoningEffort: 'high" -c "x' }]) {
		await assert.rejects(save(change), { code: "INVALID_MODEL_PREFERENCE" });
	}
	const selected = await save({ revision: initial.revision, codexModel: "gpt-6.3-astra", reasoningEffort: "high" });
	assert.equal(selected.chatModel, "gpt-6.3-astra");
	assert.equal(selected.mediaModel, initial.mediaModel);
	const split = await save({ revision: selected.revision, mediaModel: "gpt-6.2-sol" });
	assert.equal(split.chatModel, selected.chatModel);
	assert.equal(split.reasoningEffort, "high");
	assert.equal(split.mediaModel, "gpt-6.2-sol");
	assert.deepEqual(await readAiSettings(), split);
	const op = await beginAiOperation(request());
	await assert.rejects(save({ revision: selected.revision, mediaModel: selected.chatModel }), { code: "AI_SETTINGS_CHANGED" });
	const same = await save({ revision: split.revision, mediaModel: selected.chatModel });
	assert.equal(mediaRoute(await aiRouteForRequest(request())).reasoningEffort, "high");
	const switched = await save({ revision: same.revision, codexModel: "gpt-6.2-sol" });
	assert.equal(switched.mediaModel, same.mediaModel);
	assert.equal(switched.reasoningEffort, "default");
	await save({ reasoningEffort: "low" });
	assert.equal(mediaRoute(await aiRouteForRequest(request())).reasoningEffort, "low");
	await save({ reasoningEffort: "medium" });
	assert.equal(mediaRoute(await aiRouteForRequest(request())).reasoningEffort, "default");
	const deepseek = await save({ provider: "deepseek" });
	assert.equal(deepseek.reasoningEffort, "off");
	assert.deepEqual(deepseek.codexModels, []);
	await assert.rejects(save({ codexModel: "gpt-6.3-astra" }), { code: "INVALID_MODEL_PREFERENCE" });
	await assert.rejects(save({ mediaModel: "gpt-6.3-astra" }), { code: "INVALID_MODEL_PREFERENCE" });
	await assert.rejects(save({ reasoningEffort: "medium" }), { code: "INVALID_MODEL_PREFERENCE" });
	await save({ reasoningEffort: "max" });
	const cold = await import("./ai-settings.mjs?model-picker");
	const active = await cold.aiRouteForRequest(request());
	assert.equal(active.chatModel, "deepseek-flash");
	assert.equal(active.reasoningEffort, "max");
	const saved = JSON.parse(await readFile(join(dir, "library.ai-settings.json"), "utf8"));
	assert.equal(saved.codexEffort, "medium");
	assert.equal(saved.codexMediaModel, "gpt-6.3-astra");
	assert.equal(saved.deepseekEffort, "max");
	assert.deepEqual(updateModelPreferences(saved, "codex", { codexModel: "gpt-6.2-sol" }, initial.codexModels),
		{ codexModel: "gpt-6.2-sol", codexEffort: "medium", codexMediaModel: "gpt-6.3-astra", codexMediaEffort: "default" });
	const resumed = await cold.beginAiOperation(request(), op.operationId);
	for (const { token } of [op, resumed]) {
		const pinned = await cold.aiRouteForRequest(request(token));
		assert.equal(pinned.chatModel, "gpt-6.3-astra");
		assert.equal(pinned.reasoningEffort, "high");
		assert.equal(pinned.mediaModel, "gpt-6.2-sol");
		assert.equal(mediaRoute(pinned).chatModel, "gpt-6.2-sol");
		assert.equal(mediaRoute(pinned).reasoningEffort, "default");
		assert.equal(pinned.revision, split.revision);
	}
});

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
	await checkSettingsFile(home + ".ai-settings.json");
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
	await checkSettingsFile(settingsHome + ".ai-settings.json");
	assert.doesNotMatch(JSON.stringify(saved), /fixture-/);
	assert.deepEqual(await dashscopeCredential(), { key: "fixture-private-key", source: "saved", region: "singapore" });
	const changed = await updateAiSettings({ defaultVoice: "Serena", revision: saved.revision }, signal);
	const cold = await import("./ai-settings.mjs?cold-audio-settings");
	assert.equal((await cold.readAiSettings()).defaultVoice, "Serena");
	const cleared = await updateAiSettings({ defaultVoice: null, revision: changed.revision }, signal);
	assert.equal(cleared.defaultVoice, null);
	assert.equal(cleared.dashscopeRegion, "singapore");
});
