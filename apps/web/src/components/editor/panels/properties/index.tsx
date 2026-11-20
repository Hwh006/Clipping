"use client";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useEditor } from "@/editor/use-editor";
import { useElementSelection } from "@/timeline/hooks/element/use-element-selection";
import { usePropertiesStore } from "./stores/properties-store";
import { getPropertiesConfig, type PropertySection } from "./registry";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { TimelineElement } from "@/timeline";
import { EmptyView } from "./empty-view";

export function PropertiesPanel() {
	const editor = useEditor();
	useEditor((e) => e.scenes.getActiveSceneOrNull());
	useEditor((e) => e.media.getAssets());
	const { selectedElements } = useElementSelection();

	if (selectedElements.length === 0) {
		return (
			<div className="panel bg-background flex h-full flex-col items-center justify-center overflow-hidden rounded-sm border">
				<EmptyView />
			</div>
		);
	}

	if (selectedElements.length > 1) {
		return (
			<div className="panel bg-background flex h-full flex-col items-center justify-center overflow-hidden rounded-sm border">
				<p className="text-muted-foreground text-sm">
					{selectedElements.length} 个元素已选中
				</p>
			</div>
		);
	}

	const mediaAssets = editor.media.getAssets();

	const elementsWithTracks = editor.timeline.getElementsWithTracks({
		elements: selectedElements,
	});
	const elementWithTrack = elementsWithTracks[0];

	if (!elementWithTrack) return null;

	const { element, track } = elementWithTrack;
	const config = getPropertiesConfig({ element, mediaAssets });
	return (
		<PropertySections
			key={element.id}
			sections={config.sections}
			trackId={track.id}
			elementType={element.type}
		/>
	);
}

function PropertySections({
	sections,
	trackId,
	elementType,
}: {
	sections: PropertySection[];
	trackId: string;
	elementType: TimelineElement["type"];
}) {
	const selected = usePropertiesStore(
		(state) => state.activeTabPerType[elementType],
	);
	const setSelected = usePropertiesStore((state) => state.setActiveTab);
	const tabs = [
		{
			id: "properties",
			label: "视频属性",
			sections: sections.filter((s) => s.id !== "effects" && s.id !== "masks"),
		},
		{
			id: "effects",
			label: "特效",
			sections: sections.filter((s) => s.id === "effects"),
		},
		{
			id: "masks",
			label: "蒙版",
			sections: sections.filter((s) => s.id === "masks"),
		},
	];
	const active =
		tabs.find((tab) => tab.id === selected && tab.sections.length) ??
		tabs.find((tab) => tab.sections.length);

	return (
		<Tabs
			variant="underline"
			value={active?.id ?? "properties"}
			onValueChange={(tabId) => setSelected({ elementType, tabId })}
			className="panel bg-background @container flex h-full min-h-0 flex-col overflow-hidden"
		>
			<TabsList aria-label="属性分类" className="shrink-0 px-1">
				{tabs.map((tab) => (
					<TabsTrigger
						key={tab.id}
						value={tab.id}
						disabled={!tab.sections.length}
						className="min-w-0 flex-1 px-1 text-xs"
					>
						{tab.label}
					</TabsTrigger>
				))}
			</TabsList>
			{tabs.map((tab) => (
				<TabsContent
					key={tab.id}
					value={tab.id}
					className="min-h-0 flex-1 px-0"
				>
					<ScrollArea className="h-full">
						{tab.sections.map((section) => (
							<section
								key={section.id}
								data-section={section.id}
								aria-label={section.label}
								className="border-b last:border-b-0"
							>
								{["transform", "audio", "blending", "text"].includes(
									section.id,
								) && (
									<h3 className="px-3 pt-3 text-xs font-medium">
										{section.id === "transform"
											? "位置与大小"
											: section.id === "blending"
												? "外观"
												: section.label}
									</h3>
								)}
								{section.content({ trackId })}
							</section>
						))}
					</ScrollArea>
				</TabsContent>
			))}
		</Tabs>
	);
}
