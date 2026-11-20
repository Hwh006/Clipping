"use client";

import { ScrollArea } from "@/components/ui/scroll-area";
import { useEditor } from "@/editor/use-editor";
import { useElementSelection } from "@/timeline/hooks/element/use-element-selection";
import { usePropertiesStore } from "./stores/properties-store";
import { getPropertiesConfig, type PropertySection } from "./registry";
import { useEffect, useRef } from "react";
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
	const selectedSection = usePropertiesStore(
		(state) => state.activeTabPerType[elementType],
	);
	const setSelectedSection = usePropertiesStore((state) => state.setActiveTab);
	const container = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (selectedSection === "effects")
			container.current
				?.querySelector('[data-section="effects"]')
				?.scrollIntoView({ block: "nearest" });
	}, [selectedSection]);
	return (
		<div
			ref={container}
			className="panel bg-background @container flex h-full min-h-0 flex-col overflow-hidden rounded-sm border"
		>
			<ScrollArea className="min-h-0 flex-1">
				{sections.map((section) => (
					<section
						key={section.id}
						data-section={section.id}
						aria-label={section.label}
						className="border-b last:border-b-0"
						onFocusCapture={() =>
							setSelectedSection({ elementType, tabId: section.id })
						}
						onPointerDown={() =>
							setSelectedSection({ elementType, tabId: section.id })
						}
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
		</div>
	);
}
