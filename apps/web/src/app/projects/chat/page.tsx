"use client";

import Link from "next/link";
import { useState } from "react";
import { AiSettingsDialog } from "@/components/editor/ai-settings";
import { AdWorkbench } from "@/components/editor/ad-workbench";

export default function ConversationPage() {
	const [collapsed, setCollapsed] = useState(false);
	return (
		<main className="mx-auto flex h-dvh w-full max-w-3xl flex-col gap-3 p-4">
			<AiSettingsDialog />
			<nav><Link href="/projects" className="text-sm text-muted-foreground">返回项目列表</Link></nav>
			<div className="min-h-0 flex-1">
				<AdWorkbench projectId="" collapsed={collapsed} onFold={setCollapsed} />
			</div>
		</main>
	);
}
