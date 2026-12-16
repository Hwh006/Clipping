"use client";

import { ProductManagementPanel } from "@/components/editor/ad-library/Products";
import { useEditor } from "@/editor/use-editor";
import { Separator } from "@/components/ui/separator";
import { type Tab, useAssetsPanelStore } from "@/components/editor/panels/assets/assets-panel-store";
import { TabBar } from "./tabbar";
import { Captions } from "@/subtitles/components/assets-view";
import { MediaView } from "./views/assets";
import { NarrationView } from "./views/narration";
import { SettingsView } from "./views/settings";
import { SoundsView } from "@/sounds/components/assets-view";
import { StickersView } from "@/stickers/components/assets-view";
import { TextView } from "@/text/components/assets-view";
import { EffectsView } from "@/effects/components/assets-view";

export function AssetsPanel() {
	const { activeTab } = useAssetsPanelStore();
	const projectId = useEditor(e => e.project.getActiveOrNull()?.metadata.id);

	const viewMap: Record<Tab, React.ReactNode> = {
		media: <MediaView />,
		"ad-library": projectId ? <ProductManagementPanel key={projectId} projectId={projectId} /> : null,
		sounds: <SoundsView />,
		narration: projectId ? <NarrationView key={projectId} projectId={projectId} /> : null,
		text: <TextView />,
		stickers: <StickersView />,
		effects: <EffectsView />,
		transitions: (
			<div className="text-muted-foreground p-4">
				转场面板即将上线
			</div>
		),
		captions: <Captions />,
		adjustment: (
			<div className="text-muted-foreground p-4">
				调节面板即将上线
			</div>
		),
		settings: <SettingsView />,
	};

	return (
		<div className="panel bg-background flex h-full rounded-sm border overflow-hidden">
			<TabBar />
			<Separator orientation="vertical" className="editor-assets-divider" />
			<div className="min-w-0 flex-1 overflow-hidden">{viewMap[activeTab]}</div>
		</div>
	);
}
