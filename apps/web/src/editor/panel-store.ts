import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { PANEL_CONFIG } from "@/panels/layout";

export interface PanelSizes {
	tools: number;
	preview: number;
	properties: number;
	mainContent: number;
	timeline: number;
}

export type PanelId = keyof PanelSizes;

interface PanelState {
	panels: PanelSizes;
	setPanel: (args: { panel: PanelId; size: number }) => void;
	setPanels: (sizes: Partial<PanelSizes>) => void;
	resetPanels: () => void;
}

// Earlier layouts persisted sizes at the top level. Later versions nest them.
const storedSizes = z.record(z.string(), z.unknown());
function restorePanels(input: unknown): PanelSizes {
	const outer = storedSizes.safeParse(input);
	if (!outer.success) return { ...PANEL_CONFIG.panels };
	const nested = storedSizes.safeParse(outer.data.panels);
	const source = nested.success ? nested.data : outer.data;
	const previousKeys: Record<PanelId, string> = {
		tools: "toolsPanel",
		preview: "previewPanel",
		properties: "propertiesPanel",
		mainContent: "mainContent",
		timeline: "timeline",
	};
	function size(panel: PanelId) {
		const value =
			source[panel] ??
			(nested.success ? undefined : source[previousKeys[panel]]);
		return typeof value === "number" && Number.isFinite(value)
			? value
			: PANEL_CONFIG.panels[panel];
	}
	return {
		tools: size("tools"),
		preview: size("preview"),
		properties: size("properties"),
		mainContent: size("mainContent"),
		timeline: size("timeline"),
	};
}

export const usePanelStore = create<PanelState>()(
	persist(
		(set) => ({
			...PANEL_CONFIG,
			setPanel: ({ panel, size }) =>
				set((state) => ({
					panels: {
						...state.panels,
						[panel]: size,
					},
				})),
			setPanels: (sizes) =>
				set((state) => ({
					panels: {
						...state.panels,
						...sizes,
					},
				})),
			resetPanels: () => set({ ...PANEL_CONFIG }),
		}),
		{
			name: "panel-sizes",
			version: 2,
			migrate: (persistedState) => ({ panels: restorePanels(persistedState) }),
			partialize: (state) => ({
				panels: state.panels,
			}),
		},
	),
);
