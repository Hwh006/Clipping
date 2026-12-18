"use client";

import { Button } from "../ui/button";
import { useEffect, useRef, useState } from "react";
import { navigateProjectView, useProjectTabs } from "@/editor/project-tabs";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { useRouter } from "next/navigation";
import { ExportButton } from "./export-button";
import { ThemeToggle } from "../theme-toggle";
import { toast } from "sonner";
import { useEditor } from "@/editor/use-editor";
import {
	CommandIcon,
	Logout05Icon,
	MoreHorizontalIcon,
	PlusSignIcon,
	Settings01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ShortcutsDialog } from "@/actions/components/shortcuts-dialog";
import { openAiSettings } from "@/lib/ad-runtime/ai-settings-client";
import { AiSettingsDialog } from "./ai-settings";

export function EditorHeader() {
	const editor = useEditor();
	const router = useRouter();
	const project = useEditor((e) => e.project.getActive());
	const pendingRename = useRef<Promise<void>>(Promise.resolve());
	const [navigating, setNavigating] = useState(false);
	const chatRunning = useProjectTabs((s) => s.chatRunning);
	const tabIds = useProjectTabs((s) => s.ids);
	const savedProjects = useEditor((e) => e.project.getSavedProjects());
	const currentId = project.metadata.id;
	const desktop = typeof window === "undefined" ? undefined : window.clippingDesktop;
	const exporting = useEditor((e) => e.project.getExportState().isExporting);
	useEffect(() => {
		desktop?.status({ title: project.metadata.name, working: chatRunning, exporting });
	}, [desktop, project.metadata.name, chatRunning, exporting]);
	useEffect(() => {
		if (!desktop) return;
		const off = desktop.onBackground(() => {
			editor.playback.pause();
			if (editor.save.getIsDirty()) void editor.save.flush().catch(() => {});
		});
		const release = desktop.onPrepareClose(async () => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
			await pendingRename.current;
			await editor.project.prepareExit();
			if (editor.save.getIsDirty()) throw new Error("项目仍在保存，请稍后再试。");
		});
		return () => { off(); release(); };
	}, [desktop, editor]);
	useEffect(() => {
		useProjectTabs.getState().open(currentId);
		if (!editor.project.getIsInitialized()) void editor.project.loadAllProjects();
	}, [currentId, editor.project]);

	async function openProject(existingId?: string) {
		if (navigating) return;
		setNavigating(true);
		try {
			await navigateProjectView({
				preserveRunner: chatRunning,
				push: router.push,
				destination: async (separateView) => {
					await pendingRename.current;
					if (!separateView) await editor.project.prepareExit();
					const id = existingId ?? await editor.project.createNewProject({ name: "新建项目", activate: false });
					useProjectTabs.getState().open(id);
					const chatId = useProjectTabs.getState().conversationId;
					const params = separateView && !desktop && chatId ? "?" + new URLSearchParams({ conversation: chatId }) : "";
					return "/editor/" + encodeURIComponent(id) + params;
				},
			});
			if (chatRunning || desktop) setNavigating(false);
		} catch (error) {
			setNavigating(false);
			toast.error(existingId ? "打开项目失败" : "新建项目失败", {
				description: error instanceof Error ? error.message : "请重试",
			});
		}
	}

	function rename(name: string) {
		const id = project.metadata.id;
		pendingRename.current = pendingRename.current
			.then(async () => {
				if (editor.save.getIsDirty()) await editor.save.flush();
				await editor.project.renameProject({ id, name });
			})
			.catch(() => {
				toast.error("项目重命名失败");
			});
	}

	return (
		<header
			aria-label="项目栏"
			className="editor-project-bar panel bg-background flex h-[44px] shrink-0 items-center justify-between gap-2 border-b px-3"
		>
			<div className="flex min-w-0 items-center gap-1">
				<div className="flex min-w-0 items-center gap-1 overflow-x-auto">
					{(desktop ? [currentId] : tabIds.includes(currentId) ? tabIds : [...tabIds, currentId]).map((id) => {
						if (id === currentId) return (
							<EditableProjectName key={id} name={project.metadata.name} onRename={rename} />
						);
						const item = savedProjects.find((p) => p.id === id);
						return item && (
							<button
								key={id}
								type="button"
								aria-label={`打开项目，${item.name}`}
								title={item.name}
								disabled={navigating}
								className="h-8 max-w-40 shrink-0 truncate rounded-sm px-2 text-xs text-muted-foreground hover:bg-accent"
								onClick={() => void openProject(id)}
							>
								{item.name}
							</button>
						);
					})}
				</div>
				<Button
					variant="ghost"
					size="icon"
					className="size-7 shrink-0"
					aria-label="新建项目"
					title="新建项目"
					disabled={navigating}
					onMouseDown={(event) => {
						// Commit a name edit on click, after the pointer has finished hitting the plus.
						if (document.activeElement?.hasAttribute("data-project-name"))
							event.preventDefault();
					}}
					onClick={(event) => {
						event.currentTarget.focus();
						void openProject();
					}}
				>
					<HugeiconsIcon icon={PlusSignIcon} />
				</Button>
			</div>
			<nav className="flex items-center gap-2">
				<ExportButton />
				<ThemeToggle />
				<EditorMenu />
			</nav>
		</header>
	);
}

function EditorMenu() {
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [isExiting, setIsExiting] = useState(false);
	const router = useRouter();
	const editor = useEditor();

	const handleExit = async () => {
		if (isExiting) return;
		setIsExiting(true);

		try {
			await navigateProjectView({
				preserveRunner: useProjectTabs.getState().chatRunning,
				push: router.push,
				destination: async (separateView) => {
					if (!separateView) {
						await editor.project.prepareExit();
						editor.project.closeProject();
					}
					return "/projects";
				},
			});
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "打开项目列表失败。");
		} finally {
			setIsExiting(false);
		}
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						aria-label="更多操作"
						title="更多操作"
					>
						<HugeiconsIcon icon={MoreHorizontalIcon} />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="z-100 w-44">
					<DropdownMenuItem
						onClick={handleExit}
						disabled={isExiting}
						icon={<HugeiconsIcon icon={Logout05Icon} />}
					>
						退出项目
					</DropdownMenuItem>

					<DropdownMenuItem
						onClick={() => setShortcutsOpen(true)}
						icon={<HugeiconsIcon icon={CommandIcon} />}
					>
						快捷键
					</DropdownMenuItem>

					<DropdownMenuItem
						onClick={() => openAiSettings()}
						icon={<HugeiconsIcon icon={Settings01Icon} />}
					>
						设置
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<ShortcutsDialog isOpen={shortcutsOpen} onOpenChange={setShortcutsOpen} />
			<AiSettingsDialog />
		</>
	);
}

function focusProjectName(input: HTMLInputElement | null) {
	input?.focus();
}

function EditableProjectName({
	name,
	onRename,
}: {
	name: string;
	onRename: (name: string) => void;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	if (draft === null) {
		return (
			<button
				type="button"
				title="修改项目名称"
				aria-current="page"
				aria-label={`修改项目名称，当前为${name}`}
				className="h-8 max-w-48 shrink-0 truncate rounded-sm bg-accent px-2 text-xs font-medium"
				onClick={() => setDraft(name)}
			>
				{name}
			</button>
		);
	}
	return (
		<input
			ref={focusProjectName}
			data-project-name
			data-handles-escape
			aria-label="项目名称"
			value={draft}
			onFocus={(event) => event.currentTarget.select()}
			onChange={(event) => setDraft(event.currentTarget.value)}
			onBlur={(event) => {
				const next = event.currentTarget.value.trim();
				setDraft(null);
				if (next && next !== name) onRename(next);
			}}
			onKeyDown={(event) => {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Enter" || event.key === "Escape") {
					event.preventDefault();
					if (event.key === "Escape") event.currentTarget.value = name;
					event.currentTarget.blur();
				}
			}}
			style={{ fieldSizing: "content" }}
			className="h-8 min-w-12 max-w-full rounded-sm bg-transparent px-2 text-xs ring-1 ring-ring outline-none"
		/>
	);
}
