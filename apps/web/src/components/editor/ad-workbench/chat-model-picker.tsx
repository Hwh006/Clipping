"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import { Check, ChevronDown, LoaderCircle, Settings } from "lucide-react";
import { SiOpenai } from "react-icons/si";
import { DropdownMenu as Menu } from "radix-ui";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal,
	DropdownMenuRadioGroup, DropdownMenuSeparator, DropdownMenuSub,
	DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	openAiSettings, type AiProvider, type AiSettings, type AiSettingsChange,
} from "@/lib/ad-runtime/ai-settings-client";
import { codexModelLabel, deepseekEfforts } from "../../../../../../rust/ad-script/codex-model.mjs";

const effortNames: Record<string, string> = {
	default: "默认", off: "关闭", none: "关闭", minimal: "最低", low: "低", medium: "中",
	high: "高", xhigh: "很高", max: "最高", ultra: "超高", persistent: "持续",
};

function ServiceIcon({ provider }: { provider: AiProvider }) {
	if (provider === "codex") return <SiOpenai aria-hidden className="size-4" />;
	return (
		<Image aria-hidden alt="" unoptimized src="/logos/others/deepseek.svg"
			width={18} height={13} className="shrink-0" />
	);
}

const row = "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] outline-hidden data-[highlighted]:bg-foreground/10 data-[state=checked]:bg-foreground/[.07]";

function Option({ value, children }: { value: string; children: ReactNode }) {
	return (
		<Menu.RadioItem className={row} value={value}>
			{children}
			<Menu.ItemIndicator className="ml-auto text-teal-600 dark:text-teal-400">
				<Check aria-hidden className="size-4" />
			</Menu.ItemIndicator>
		</Menu.RadioItem>
	);
}

function Choices({ label, value, options, onChange }: {
	label: string;
	value: string;
	options: { id: string; label: string; bundled?: boolean }[];
	onChange: (value: string) => void;
}) {
	const current = options.find(item => item.id === value)?.label ?? effortNames[value] ?? value;
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger className="min-h-8 px-2 text-[13px] [&>svg]:ml-0 [&>svg]:size-3.5 [&>svg]:text-muted-foreground">
				{label}
				<span className="text-muted-foreground ml-auto truncate">{current}</span>
			</DropdownMenuSubTrigger>
			<DropdownMenuPortal>
				<DropdownMenuSubContent sideOffset={5} collisionPadding={8}
					className="ad-chat-model-options max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-40 overflow-y-auto rounded-xl p-1.5">
					<DropdownMenuRadioGroup aria-label={label} value={value} onValueChange={onChange}>
						{options.map(item => (
							<Option key={item.id} value={item.id}>
								<span title={item.id}>{item.label}</span>
								{item.bundled && <span className="text-muted-foreground text-[11px]"
									title="账号目录未列出，实际可用性取决于账号权限">CLI 内置</span>}
							</Option>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuSubContent>
			</DropdownMenuPortal>
		</DropdownMenuSub>
	);
}

export function ChatModelPicker({ settings, busy, working, onChange }: {
	settings?: AiSettings;
	busy: boolean;
	working: boolean;
	onChange: (change: AiSettingsChange) => void;
}) {
	const [open, setOpen] = useState(false);
	const provider = settings?.provider ?? "codex";
	const codex = provider === "codex";
	const models = settings?.codexModels ?? [];
	const selected = models.find(model => model.id === settings?.chatModel);
	const name = !settings ? "读取中…" : codex ? selected?.label ?? codexModelLabel(settings.chatModel) : "DeepSeek";
	const effort = settings?.reasoningEffort ?? (codex ? "default" : "off");
	const efforts = codex ? selected?.efforts ?? ["default"] : deepseekEfforts;
	const disabled = working || busy || !settings;
	function choose(change: AiSettingsChange) {
		setOpen(false);
		if (!disabled) onChange(change);
	}
	const description = (codex ? "Codex · " : "") + name + " · 思考强度 " + (effortNames[effort] ?? effort);
	return (
		<DropdownMenu open={open && !disabled} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="sm" className="ad-chat-model-trigger" aria-label="AI 服务"
					title={description} aria-description={description} disabled={disabled}>
					{busy ? <LoaderCircle aria-hidden className="animate-spin" /> : <ServiceIcon provider={provider} />}
					<span className="truncate">{name}</span>
					<ChevronDown aria-hidden className="size-3! opacity-70" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side="top" align="start" collisionPadding={8} sideOffset={7}
				className="w-56 max-w-[calc(100vw-1rem)] rounded-xl p-1.5 shadow-xl">
				<div className="text-muted-foreground flex items-center justify-between pl-2 text-xs">
					智能体
					<DropdownMenuItem aria-label="AI 服务设置" title="AI 服务设置" className="size-7 justify-center p-0"
						onSelect={() => openAiSettings()}>
						<Settings aria-hidden className="size-3.5!" />
					</DropdownMenuItem>
				</div>
				<DropdownMenuRadioGroup aria-label="智能体" value={provider} onValueChange={value => {
					if (value === provider) return;
					if (value === "deepseek" && !settings?.deepseekSource) {
						setOpen(false);
						return openAiSettings(true);
					}
					if (value === "codex" || value === "deepseek") choose({ provider: value });
				}}>
					<Option value="codex"><ServiceIcon provider="codex" />Codex</Option>
					<Option value="deepseek">
						<ServiceIcon provider="deepseek" />DeepSeek
						{!settings?.deepseekSource && <span className="text-muted-foreground ml-auto text-xs">设置</span>}
					</Option>
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				{codex && settings && <Choices label="模型" value={settings.chatModel}
					options={models.length ? models : [{ id: settings.chatModel, label: name }]}
					onChange={codexModel => { if (codexModel !== settings.chatModel) choose({ codexModel }); }} />}
				<Choices label="思考强度" value={effort} options={efforts.map(id => ({ id, label: effortNames[id] ?? id }))}
					onChange={reasoningEffort => { if (reasoningEffort !== effort) choose({ reasoningEffort }); }} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
