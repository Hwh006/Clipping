"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
	AI_SETTINGS_STORAGE,
	aiSettingsCommand,
	loadAiSettings,
	notifyAiSettingsChange,
	saveAiSettings,
	useAiSettings,
	type AiProvider,
	type DashscopeRegion,
} from "@/lib/ad-runtime/ai-settings-client";

const loginMessages = {
	ready: "本机 Codex 已登录",
	"signed-out": "请先在本机登录 Codex CLI",
	missing: "找不到本机 Codex CLI",
	unavailable: "暂时无法检查 Codex 登录状态",
};

const selectClass = "border-border bg-input h-10 w-full min-w-0 rounded-md border px-3 text-sm outline-none focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-60";

const modelFields = [
	{ id: "ai-chat-model", label: "对话模型", field: "chatModel", change: "codexModel" },
	{ id: "ai-media-model", label: "素材模型", field: "mediaModel", change: "mediaModel" },
] as const;

export function AiSettingsDialog() {
	const open = useAiSettings((state) => state.open);
	const switchToDeepSeek = useAiSettings((state) => state.switchToDeepSeek);
	const settings = useAiSettings((state) => state.settings);
	const [key, setKey] = useState("");
	const [dashscopeKey, setDashscopeKey] = useState("");
	const [selectedRegion, setSelectedRegion] = useState<DashscopeRegion>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [login, setLogin] = useState<keyof typeof loginMessages>();
	const selectedProvider = switchToDeepSeek ? "deepseek" : settings?.provider;
	const models = settings?.provider === "codex" ? (settings.codexModels ?? []) : [];
	const canSaveKey =
		selectedProvider === "deepseek" && !busy && Boolean(key.trim());
	const dashscopeRegion = selectedRegion ?? settings?.dashscopeRegion ?? "beijing";

	useEffect(() => {
		const refresh = () => void loadAiSettings().catch(() => {});
		const crossWindow = (event: StorageEvent) => {
			if (event.key !== AI_SETTINGS_STORAGE) return;
			const previous = useAiSettings.getState().settings?.provider;
			void loadAiSettings()
				.then((settings) =>
					notifyAiSettingsChange(previous !== settings.provider),
				)
				.catch(() => {});
		};
		refresh();
		window.addEventListener("focus", refresh);
		window.addEventListener("storage", crossWindow);
		return () => {
			window.removeEventListener("focus", refresh);
			window.removeEventListener("storage", crossWindow);
		};
	}, []);

	useEffect(() => {
		if (open && !settings)
			void loadAiSettings().catch((cause: Error) => setError(cause.message));
	}, [open, settings]);

	function close() {
		setKey("");
		setDashscopeKey("");
		setSelectedRegion(undefined);
		setError("");
		useAiSettings.setState({ open: false, switchToDeepSeek: false });
	}

	async function perform(task: () => Promise<void>) {
		setError("");
		setBusy(true);
		try {
			await task();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "AI 服务设置失败。");
		} finally {
			setBusy(false);
		}
	}

	function switchProvider(provider: AiProvider) {
		setKey("");
		setError("");
		const needsKey = provider === "deepseek" && !settings?.deepseekSource;
		if (provider === settings?.provider || needsKey) {
			useAiSettings.setState({ switchToDeepSeek: needsKey });
			return;
		}

		void perform(async () => {
			await saveAiSettings({ provider });
			if (provider === "codex") setLogin("ready");
			useAiSettings.setState({ switchToDeepSeek: false });
		});
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(value) => {
				if (!value && !busy) close();
			}}
		>
			<DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-[34rem]">
				<DialogHeader className="shrink-0 px-5 py-5 pr-14 sm:px-6 sm:pr-14">
					<DialogTitle>设置 · AI 服务</DialogTitle>
					<DialogDescription>
						此设置应用于本机所有项目的 AI 对话、素材解析、选段和配音。
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex min-h-0 flex-col"
					onSubmit={(event) => {
						event.preventDefault();
						if (!canSaveKey) return;
						void perform(async () => {
							await saveAiSettings({
								deepseekKey: key,
								...(switchToDeepSeek && { provider: "deepseek" }),
							});
							setKey("");
							if (switchToDeepSeek) close();
						});
					}}
				>
					<DialogBody className="min-h-0 gap-5 overflow-y-auto px-5 py-5 sm:px-6">
						<div className="grid gap-3">
							<div className="grid gap-2">
								<label className="text-sm font-medium" htmlFor="ai-service">
									当前 AI 服务
								</label>
								<select
									id="ai-service"
									className={selectClass}
									value={selectedProvider ?? ""}
									disabled={busy || !settings}
									onChange={(event) =>
										switchProvider(
											event.target.value === "deepseek" ? "deepseek" : "codex",
										)
									}
								>
									{!settings && <option value="">正在读取设置…</option>}
									<option value="codex">Codex</option>
									<option value="deepseek">DeepSeek</option>
								</select>
							</div>
							{settings && selectedProvider === settings.provider && (
								<div className="grid gap-3 min-[460px]:grid-cols-2">
									{modelFields.map(({ id, label, field, change }) => (
										<div key={id} className="grid min-w-0 gap-2">
											<label htmlFor={id} className="text-sm font-medium">{label}</label>
											<select
												id={id}
												className={selectClass}
												value={settings[field]}
												title={settings[field]}
												disabled={busy || models.length < 2}
												onChange={(event) => {
													const value = event.currentTarget.value;
													if (value === settings[field]) return;
													void perform(async () => {
														await saveAiSettings({ [change]: value });
													});
												}}
											>
												{models.length === 0 && <option value={settings[field]}>{settings[field]}</option>}
												{models.map(({ id, label, bundled }) => (
													<option key={id} value={id} title={id}>
														{label}{bundled && " · CLI 内置"}
													</option>
												))}
											</select>
										</div>
									))}
									<p className="text-muted-foreground col-span-full text-xs">
										{settings.provider === "codex"
											? "对话模型与聊天框同步，素材模型单独用于素材解析和选段。"
											: "DeepSeek 当前仅提供一个模型。"}
									</p>
								</div>
							)}
						</div>
						{selectedProvider && (
							<div className="border-t pt-4">
								{selectedProvider === "codex" ? (
									<div className="flex items-center justify-between gap-3">
										<div className="grid gap-1">
											<h3 className="text-sm font-medium">Codex 登录</h3>
											<p
												aria-live="polite"
												className="text-muted-foreground text-xs"
											>
												{login ? loginMessages[login] : "使用本机 CLI 登录"}
											</p>
										</div>
										<Button
											type="button"
											variant="outline"
											size="sm"
											className="shrink-0"
											disabled={busy}
											onClick={() =>
												void perform(async () => {
													const result = await aiSettingsCommand<{
														status: keyof typeof loginMessages;
													}>({ input: { action: "checkCodex" } });
													setLogin(result.status);
												})
											}
										>
											检查登录
										</Button>
									</div>
								) : (
									<div className="grid gap-2">
										<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
											<label
												className="text-sm font-medium"
												htmlFor="deepseek-key"
											>
												DeepSeek API 密钥
											</label>
											<p
												id="deepseek-key-status"
												className="text-muted-foreground text-xs"
											>
												{settings?.deepseekSource === "saved"
													? "已保存密钥"
													: settings?.deepseekSource === "environment"
														? "使用系统配置"
														: "尚未添加密钥"}
											</p>
										</div>
										<Input
											id="deepseek-key"
											aria-describedby="deepseek-key-status"
											className="h-10 text-sm"
											type="password"
											autoComplete="off"
											spellCheck={false}
											value={key}
											maxLength={512}
											disabled={busy}
											onChange={(event) => setKey(event.target.value)}
											placeholder={
												settings?.deepseekSource ? "••••••••" : "粘贴密钥"
											}
										/>
									</div>
								)}
							</div>
						)}
						<div className="grid gap-2 border-t pt-4">
							<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
								<label className="text-sm font-medium" htmlFor="dashscope-key">百炼配音 API Key</label>
								<p className="text-muted-foreground text-xs" id="dashscope-status">
									{settings?.dashscopeSource === "saved" ? "已保存密钥" : settings?.dashscopeSource === "environment" ? "使用系统配置" : "尚未添加密钥"}
								</p>
							</div>
							<Input
								id="dashscope-key"
								aria-describedby="dashscope-status"
								type="password"
								autoComplete="off"
								spellCheck={false}
								maxLength={512}
								value={dashscopeKey}
								disabled={busy}
								onChange={(event) => setDashscopeKey(event.target.value)}
								placeholder={settings?.dashscopeSource ? "••••••••" : "粘贴密钥"}
							/>
							<div className="flex flex-wrap items-center gap-2">
								<label className="text-sm" htmlFor="dashscope-region">地域</label>
								<select
									id="dashscope-region"
									className="border-border bg-input h-8 rounded-md border px-2 text-sm"
									value={dashscopeRegion}
									disabled={busy}
									onChange={(event) => setSelectedRegion(event.target.value === "singapore" ? "singapore" : "beijing")}
								>
									<option value="beijing">中国内地（北京）</option>
									<option value="singapore">国际（新加坡）</option>
								</select>
								<Button
									variant="outline"
									size="sm"
									disabled={busy || !settings || (!dashscopeKey.trim() && dashscopeRegion === settings.dashscopeRegion)}
									onClick={() => void perform(async () => {
										await saveAiSettings({ dashscopeRegion, ...(dashscopeKey.trim() && { dashscopeKey }) });
										setDashscopeKey("");
										setSelectedRegion(undefined);
									})}
								>保存百炼配置</Button>
							</div>
						</div>
						{error && (
							<p role="alert" className="text-destructive text-sm break-words">
								{error}
							</p>
						)}
					</DialogBody>
					<DialogFooter className="bg-muted/20 shrink-0 flex-row justify-end px-5 py-4 sm:px-6">
						<Button
							type="button"
							variant="outline"
							disabled={busy}
							onClick={close}
						>
							关闭
						</Button>
						{selectedProvider === "deepseek" && (
							<Button type="submit" disabled={!canSaveKey}>
								{busy
									? "正在处理…"
									: switchToDeepSeek
										? "保存并切换"
										: "保存并验证"}
							</Button>
						)}
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
