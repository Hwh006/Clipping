"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
	AI_SETTINGS_STORAGE,
	aiProviderLabel,
	aiSettingsCommand,
	loadAiSettings,
	notifyAiSettingsChange,
	saveAiSettings,
	useAiSettings,
	type AiProvider,
} from "@/lib/ad-runtime/ai-settings-client";

const loginMessages = {
	ready: "本机 Codex 已登录",
	"signed-out": "请先在本机登录 Codex CLI",
	missing: "找不到本机 Codex CLI",
	unavailable: "暂时无法检查 Codex 登录状态",
};

export function AiSettingsDialog() {
	const open = useAiSettings((state) => state.open);
	const switchToDeepSeek = useAiSettings((state) => state.switchToDeepSeek);
	const settings = useAiSettings((state) => state.settings);
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [feedback, setFeedback] = useState("");
	const [login, setLogin] = useState<keyof typeof loginMessages>();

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
		setFeedback("");
		setError("");
		useAiSettings.setState({ open: false, switchToDeepSeek: false });
	}

	async function perform(task: () => Promise<void>) {
		setError("");
		setFeedback("");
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
		void perform(async () => {
			await saveAiSettings({ provider });
			if (provider === "codex") setLogin("ready");
			setFeedback(`已切换到 ${aiProviderLabel[provider]}。`);
		});
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(value) => {
				if (!value && !busy) close();
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>设置 · AI 服务</DialogTitle>
					<DialogDescription>
						此设置应用于所有项目的 AI 对话、素材解析和选段。
					</DialogDescription>
				</DialogHeader>
				<form
					className="grid gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void perform(async () => {
							await saveAiSettings({
								deepseekKey: key,
								...(switchToDeepSeek && { provider: "deepseek" }),
							});
							setKey("");
							if (switchToDeepSeek) close();
							else setFeedback("DeepSeek 密钥已保存并验证。");
						});
					}}
				>
					<div className="grid gap-2">
						<label htmlFor="ai-service">当前 AI 服务</label>
						<select
							id="ai-service"
							className="border-input bg-background rounded-md border px-3 py-2 text-sm"
							value={settings?.provider ?? ""}
							disabled={busy || !settings}
							onChange={(event) =>
								switchProvider(
									event.target.value === "deepseek" ? "deepseek" : "codex",
								)
							}
						>
							{!settings && <option value="">正在读取设置…</option>}
							<option value="codex">Codex</option>
							<option value="deepseek" disabled={!settings?.deepseekSource}>
								DeepSeek
							</option>
						</select>
						{settings && (
							<p className="text-muted-foreground text-sm">
								对话 {settings.chatModel} · 素材 {settings.mediaModel}
							</p>
						)}
					</div>
					<div className="flex items-center justify-between gap-3 text-sm">
						<span>
							{login ? loginMessages[login] : "Codex 使用本机 CLI 登录"}
						</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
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
					<div className="grid gap-2">
						<label htmlFor="deepseek-key">DeepSeek API 密钥</label>
						<Input
							id="deepseek-key"
							type="password"
							autoComplete="off"
							spellCheck={false}
							value={key}
							maxLength={512}
							disabled={busy}
							onChange={(event) => setKey(event.target.value)}
							placeholder={settings?.deepseekSource ? "••••••••" : "粘贴密钥"}
						/>
						<p className="text-muted-foreground text-sm">
							{settings?.deepseekSource === "saved"
								? "已保存密钥"
								: settings?.deepseekSource === "environment"
									? "使用系统配置"
									: "尚未添加密钥"}
						</p>
					</div>
					{error && (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					)}
					{feedback && (
						<p role="status" className="text-sm">
							{feedback}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={busy}
							onClick={close}
						>
							关闭
						</Button>
						<Button type="submit" disabled={busy || !key.trim()}>
							{busy
								? "正在处理…"
								: switchToDeepSeek
									? "保存并切换"
									: "保存并验证"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
