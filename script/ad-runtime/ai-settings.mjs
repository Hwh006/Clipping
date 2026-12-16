import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import {
	codexModel, codexModelChoices, isCodexModelId, modelPreferences, updateModelPreferences,
} from "../../rust/ad-script/codex-model.mjs";

export const deepseekBase = "https://api.deepseek.com";
export const deepseekModel = "deepseek-flash";
const settingPath = () =>
	(process.env.OPENCUT_AD_HOME ||
		join(homedir(), "Library/Application Support/OpenCut/AdLibrary")) +
	".ai-settings.json";
const exec = promisify(execFile);
const snapshots = new Map();
const ticketLifetimeMs = 2 * 60 * 60 * 1000;
let writes = Promise.resolve();

function failure(code, message, status = 422) {
	return Object.assign(new Error(message), { code, status });
}

async function savedSettings() {
	try {
		const saved = JSON.parse(await readFile(settingPath(), "utf8"));
		if (
			!saved ||
			typeof saved !== "object" ||
			Array.isArray(saved) ||
			(saved.provider !== undefined &&
				saved.provider !== "codex" &&
				saved.provider !== "deepseek")
		)
			throw new Error("Invalid AI settings");
		return saved;
	} catch (error) {
		if (error.code === "ENOENT") return {};
		throw failure("SETTINGS_UNAVAILABLE", "读取本机 AI 服务设置失败。", 500);
	}
}

function legacyDeepSeekKey() {
	try {
		const url = new URL(process.env.OPENCUT_AD_SCRIPT_BASE_URL || "");
		if (
			url.origin === deepseekBase &&
			!url.username &&
			!url.password &&
			/^\/(?:v1\/?)?$/.test(url.pathname)
		)
			return process.env.OPENCUT_AD_SCRIPT_API_KEY?.trim() || "";
	} catch {}
	return "";
}

async function currentCredential(saved) {
	const value = saved ?? (await savedSettings());
	const configured =
		process.env.DEEPSEEK_API_KEY?.trim() || legacyDeepSeekKey();
	if (value.deepseekKey) return { key: value.deepseekKey, source: "saved" };
	return { key: configured, source: configured ? "environment" : null };
}

export async function dashscopeCredential(saved) {
	const value = saved ?? (await savedSettings());
	const region = (value.dashscopeRegion ?? process.env.DASHSCOPE_REGION) === "singapore"
		? "singapore" : "beijing";
	if (typeof value.dashscopeKey === "string" && value.dashscopeKey)
		return { key: value.dashscopeKey, source: "saved", region };
	const key = process.env.DASHSCOPE_API_KEY?.trim() || "";
	return { key, source: key ? "environment" : null, region };
}

export function resolveRunProfile(profile) {
	const transport = profile.transport ?? process.env.OPENFILM_AD_LUNA_TRANSPORT;
	if (profile.providerRef !== "openai" || transport !== "codex" || profile.modelId === codexModel ||
		(profile.reasoningEffort !== undefined && isCodexModelId(profile.modelId)))
		return profile;
	return { ...profile, modelId: codexModel, transport: "codex" };
}

// Share the local CLI lookup across concurrent requests and refresh after updates.
let bundledModels;
function readBundledModels() {
	if (!bundledModels || Date.now() >= bundledModels.expires) {
		const catalog = exec("codex", ["debug", "models", "--bundled"], {
			windowsHide: true, timeout: 3000, maxBuffer: 8 * 1024 * 1024,
		}).then(({ stdout }) => JSON.parse(stdout)).catch(() => null);
		bundledModels = { catalog, expires: Date.now() + 300_000 };
	}
	return bundledModels.catalog;
}

async function localCodexModels(saved) {
	const home = process.env.CODEX_HOME || join(homedir(), ".codex");
	const { codexModel: current, mediaModel } = modelPreferences(saved, "codex");
	const [catalog, bundled] = await Promise.all([
		readFile(join(home, "models_cache.json"), "utf8").then(JSON.parse).catch(() => null),
		readBundledModels(),
	]);
	return codexModelChoices(catalog, current, bundled, mediaModel);
}

function routeFor(saved) {
	const usingChat = /^(?:chat|openai)$/i.test(
		process.env.OPENCUT_AD_SCRIPT_PROVIDER?.trim() || "",
	);
	const migrated = usingChat && Boolean(legacyDeepSeekKey());
	const provider = saved.provider ?? (migrated ? "deepseek" : "codex");
	const preferences = modelPreferences(saved, provider);
	const model = provider === "deepseek" ? deepseekModel : preferences.codexModel;
	return {
		provider,
		revision: saved.revision ?? "initial",
		chatModel: model,
		mediaModel: preferences.mediaModel ?? model,
		reasoningEffort: preferences.reasoningEffort,
		...(preferences.mediaReasoningEffort !== undefined && { mediaReasoningEffort: preferences.mediaReasoningEffort }),
		// Existing isolated media fixtures use a loopback Responses API instead of a logged-in CLI.
		legacyMedia:
			!saved.provider &&
			Boolean(process.env.OPENCUT_AD_FIXTURE) &&
			process.env.OPENFILM_AD_LUNA_TRANSPORT === "api" &&
			/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.OPENFILM_OPENAI_URL || ""),
	};
}

async function status(saved) {
	const { provider, revision, chatModel, mediaModel, reasoningEffort } = routeFor(saved);
	const { source } = await currentCredential(saved);
	const dashscope = await dashscopeCredential(saved);
	return {
		provider,
		revision,
		chatModel,
		mediaModel,
		reasoningEffort,
		codexModels: provider === "codex" ? await localCodexModels(saved) : [],
		deepseekSource: source,
		dashscopeSource: dashscope.source,
		dashscopeRegion: dashscope.region,
		defaultVoice: typeof saved.defaultVoice === "string" ? saved.defaultVoice : null,
	};
}

function checkRevision(revision, route) {
	if (revision && revision !== route.revision)
		throw failure(
			"AI_SETTINGS_CHANGED",
			"AI 服务已在另一窗口切换，请核对当前服务后重试。",
			409,
		);
}

export async function readAiSettings() {
	return status(await savedSettings());
}

// Write once and publish atomically. Concurrent tabs and Next workers all see the
// same accepted route, even after the browser or server process restarts.
function recordPath(kind, id) {
	return join(settingPath() + ".records", kind, id + ".json");
}

async function readRecord(kind, id) {
	try {
		return JSON.parse(await readFile(recordPath(kind, id), "utf8"));
	} catch (error) {
		if (error.code === "ENOENT") return;
		throw failure("AI_RECORD_UNAVAILABLE", "无法读取本次操作的配置记录。", 503);
	}
}

async function putRecord(kind, id, value) {
	const file = recordPath(kind, id);
	await mkdir(dirname(file), { recursive: true, mode: 0o700 });
	const temporary = file + "." + randomUUID();
	try {
		await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
		try {
			await link(temporary, file);
			return value;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
			return await readRecord(kind, id);
		}
	} finally {
		await rm(temporary, { force: true });
	}
}

export async function deepseekCredential(credentialRef) {
	if (!credentialRef) return currentCredential();
	if (!/^[a-f0-9]{64}$/.test(credentialRef))
		throw failure("AI_CREDENTIAL_UNAVAILABLE", "原操作的服务凭据不可用。", 409);
	const stored = await readRecord("credentials", credentialRef);
	if (!stored?.key)
		throw failure("AI_CREDENTIAL_UNAVAILABLE", "原操作的服务凭据不可用。", 409);
	return stored;
}

async function acceptedRoute(request) {
	const saved = await savedSettings();
	const route = routeFor(saved);
	checkRevision(request.headers.get("x-opencut-ai-revision"), route);
	if (route.provider === "deepseek") {
		const credential = await currentCredential(saved);
		if (!credential.key)
			throw failure("DEEPSEEK_KEY_MISSING", "请在全局设置中添加 DeepSeek 密钥。");
		const ref = createHash("sha256").update(credential.key).digest("hex");
		await putRecord("credentials", ref, credential);
		route.credentialRef = ref;
	}
	return route;
}

function executionRoute(route) {
	// Older operations had no user-selected model and were migrated to Sol.
	// A split route includes the material model's compatible effort. Earlier
	// user-selected tickets only carried a shared model and effort.
	if (route.provider !== "codex" || (route.reasoningEffort !== undefined &&
		isCodexModelId(route.chatModel) && isCodexModelId(route.mediaModel) &&
		(route.chatModel === route.mediaModel || route.mediaReasoningEffort !== undefined))) return route;
	return { ...route, chatModel: codexModel, mediaModel: codexModel };
}

export async function aiRouteForRequest(request) {
	const token = request.headers.get("x-opencut-ai-operation");
	if (!token) return acceptedRoute(request);
	if (!/^[a-f0-9-]{36}$/.test(token))
		throw failure("AI_OPERATION_EXPIRED", "本次 AI 操作已过期，请恢复原操作。", 409);
	const existing = snapshots.get(token) ?? await readRecord("tickets", token);
	if (!existing || existing.expires <= Date.now())
		throw failure("AI_OPERATION_EXPIRED", "本次 AI 操作已过期，请恢复原操作。", 409);
	return executionRoute(existing.route);
}

export async function beginAiOperation(request, operationId = randomUUID()) {
	if (!/^[a-f0-9-]{36}$/.test(operationId))
		throw failure("INVALID_OPERATION_ID", "无法识别本次 AI 操作。");
	const previous = await readRecord("operations", operationId);
	const route = executionRoute(previous ?? await putRecord("operations", operationId, await acceptedRoute(request)));
	const now = Date.now();
	for (const [key, entry] of snapshots)
		if (entry.expires <= now) snapshots.delete(key);
	const token = randomUUID();
	const entry = { route, expires: now + ticketLifetimeMs };
	snapshots.set(token, entry);
	await putRecord("tickets", token, entry);
	return { token, operationId, provider: route.provider, revision: route.revision };
}

export async function codexLoginStatus() {
	try {
		await exec("codex", ["login", "status"], { timeout: 5000, windowsHide: true });
		return "ready";
	} catch (error) {
		if (error.code === "ENOENT") return "missing";
		return error.killed ? "unavailable" : "signed-out";
	}
}

export function deepseekError(status) {
	if (status === 401) return "DeepSeek 密钥无效，请在设置中更新。";
	if (status === 402) return "DeepSeek 账户额度不足。";
	if (status === 403 || status === 404)
		return "当前凭据无法使用 DeepSeek 模型，请检查模型权限。";
	if (status === 429) return "DeepSeek 请求频率受限，请稍后重试。";
	return `DeepSeek 服务请求失败（HTTP ${status}）。`;
}

async function validateDeepSeek(key, signal) {
	if (key.length < 8 || key.length > 512 || /[\s\x00-\x1f\x7f]/.test(key))
		throw failure("INVALID_KEY", "请粘贴完整的单行 DeepSeek 密钥。");
	let response;
	try {
		response = await fetch(deepseekBase + "/chat/completions", {
			method: "POST",
			redirect: "error",
			headers: {
				"Content-Type": "application/json",
				Authorization: "Bearer " + key,
			},
			body: JSON.stringify({
				model: deepseekModel,
				messages: [{ role: "user", content: "Reply OK." }],
				thinking: { type: "disabled" },
				max_tokens: 16,
			}),
			signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
		});
	} catch {
		throw failure(
			"DEEPSEEK_UNREACHABLE",
			"无法连接 DeepSeek，请检查网络后重试。",
			502,
		);
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw failure("DEEPSEEK_VALIDATION_FAILED", deepseekError(response.status));
	}
	const result = await response.json().catch(() => null);
	if (!result?.choices?.[0]?.message)
		throw failure(
			"DEEPSEEK_VALIDATION_FAILED",
			"DeepSeek 没有返回有效的模型验证结果。",
			502,
		);
}

export async function updateAiSettings(
	{ provider, codexModel: selectedModel, mediaModel, reasoningEffort, deepseekKey, dashscopeKey, dashscopeRegion, defaultVoice, revision },
	signal,
) {
	if (provider !== undefined && provider !== "codex" && provider !== "deepseek")
		throw failure("INVALID_PROVIDER", "请选择 Codex 或 DeepSeek。");
	if ([provider, selectedModel, mediaModel, reasoningEffort, deepseekKey, dashscopeKey, dashscopeRegion, defaultVoice].every((value) => value === undefined))
		throw failure("EMPTY_UPDATE", "请选择服务或填写密钥。");
	if (deepseekKey !== undefined && typeof deepseekKey !== "string")
		throw failure("INVALID_KEY", "请粘贴 DeepSeek 密钥。");
	const key = deepseekKey?.trim();
	const speechKey = typeof dashscopeKey === "string" ? dashscopeKey.trim() : undefined;
	if (dashscopeKey !== undefined && (!speechKey || speechKey.length < 8 || speechKey.length > 512 || /[\s\x00-\x1f\x7f]/.test(speechKey)))
		throw failure("INVALID_DASHSCOPE_KEY", "请粘贴完整的单行百炼 API Key。");
	if (dashscopeRegion !== undefined && !["beijing", "singapore"].includes(dashscopeRegion))
		throw failure("INVALID_DASHSCOPE_REGION", "请选择有效的百炼地域。");
	if (defaultVoice != null && (typeof defaultVoice !== "string" || !/^[a-z0-9._-]{1,100}$/i.test(defaultVoice)))
		throw failure("INVALID_DEFAULT_VOICE", "请选择有效的默认音色。");
	if (key !== undefined) await validateDeepSeek(key, signal);
	if (provider === "codex") {
		const login = await codexLoginStatus();
		if (login !== "ready")
			throw failure(
				"CODEX_NOT_READY",
				"Codex 尚未就绪，请检查本机 CLI 安装与登录后重试。",
			);
	}
	const change = writes.then(async () => {
		signal.throwIfAborted();
		const saved = await savedSettings();
		const route = routeFor(saved);
		checkRevision(revision, route);
		const next = {
			...saved,
			provider: provider ?? saved.provider,
			revision: randomUUID(),
		};
		if (selectedModel !== undefined || mediaModel !== undefined || reasoningEffort !== undefined) {
			const active = provider ?? route.provider;
			const choices = active === "codex" ? await localCodexModels(saved) : [];
			signal.throwIfAborted();
			try {
				Object.assign(next, updateModelPreferences(saved, active, {
					codexModel: selectedModel, mediaModel, reasoningEffort,
				}, choices));
			} catch (error) {
				throw failure("INVALID_MODEL_PREFERENCE", error.message);
			}
		}
		if (key !== undefined) next.deepseekKey = key;
		if (speechKey !== undefined) next.dashscopeKey = speechKey;
		if (dashscopeRegion !== undefined) next.dashscopeRegion = dashscopeRegion;
		if (defaultVoice !== undefined) next.defaultVoice = defaultVoice;
		if (provider === "deepseek" && !(await currentCredential(next)).key)
			throw failure(
				"DEEPSEEK_KEY_MISSING",
				"请在全局设置中添加 DeepSeek 密钥。",
			);
		const file = settingPath();
		const temporary = file + "." + randomUUID();
		await mkdir(dirname(file), { recursive: true, mode: 0o700 });
		try {
			await writeFile(temporary, JSON.stringify(next) + "\n", {
				mode: 0o600,
				flag: "wx",
			});
			await rename(temporary, file);
		} finally {
			await rm(temporary, { force: true });
		}
		return status(next);
	});
	writes = change.then(
		() => {},
		() => {},
	);
	return change;
}
