"use client";

import { Button } from "../ui/button";
import { useRef, useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FaDiscord } from "react-icons/fa6";
import { ExportButton } from "./export-button";
import { ThemeToggle } from "../theme-toggle";
import { SOCIAL_LINKS } from "@/site/social";
import { toast } from "sonner";
import { useEditor } from "@/editor/use-editor";
import {
	CommandIcon,
	Logout05Icon,
	MoreHorizontalIcon,
	PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ShortcutsDialog } from "@/actions/components/shortcuts-dialog";

export function EditorHeader() {
	const editor = useEditor();
	const router = useRouter();
	const project = useEditor((e) => e.project.getActive());
	const pendingRename = useRef<Promise<void>>(Promise.resolve());
	const [creating, setCreating] = useState(false);

	async function createProject() {
		if (creating) return;
		setCreating(true);
		try {
			await pendingRename.current;
			await editor.project.prepareExit();
			const id = await editor.project.createNewProject({
				name: "新建项目",
				activate: false,
			});
			router.push(`/editor/${id}`);
		} catch (error) {
			setCreating(false);
			toast.error("新建项目失败", {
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
			className="panel bg-background flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-black px-3"
		>
			<div className="flex min-w-0 items-center gap-1">
				<EditableProjectName
					key={project.metadata.id}
					name={project.metadata.name}
					onRename={rename}
				/>
				<Button
					variant="ghost"
					size="icon"
					className="size-7 shrink-0"
					aria-label="新建项目"
					title="新建项目"
					disabled={creating}
					onMouseDown={(event) => {
						// Commit a name edit on click, after the pointer has finished hitting the plus.
						if (document.activeElement?.hasAttribute("data-project-name"))
							event.preventDefault();
					}}
					onClick={(event) => {
						event.currentTarget.focus();
						void createProject();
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
			await editor.project.prepareExit();
		} catch (error) {
			console.error("Failed to prepare project exit:", error);
		} finally {
			editor.project.closeProject();
			router.push("/projects");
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

					<DropdownMenuSeparator />

					<DropdownMenuItem asChild icon={<FaDiscord className="size-4!" />}>
						<Link
							href={SOCIAL_LINKS.discord}
							target="_blank"
							rel="noopener noreferrer"
						>
							Discord
						</Link>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<ShortcutsDialog isOpen={shortcutsOpen} onOpenChange={setShortcutsOpen} />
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
				aria-label={`修改项目名称，当前为${name}`}
				className="h-8 min-w-0 truncate rounded-sm px-2 text-sm font-medium hover:bg-accent"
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
			className="h-8 min-w-12 max-w-full rounded-sm bg-transparent px-2 text-sm ring-1 ring-ring outline-none"
		/>
	);
}
