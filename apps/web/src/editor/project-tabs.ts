import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

declare global {
	interface ClippingDesktop {
		open(path: string): Promise<void>;
		isOpen(ids: string[]): Promise<boolean>;
		status(state: { title: string; working: boolean; exporting: boolean }): void;
		onPrepareClose(save: () => Promise<void>): () => void;
		onBackground(callback: () => void): () => void;
		onTarget(callback: (search: string) => void): () => void;
	}
}

interface ProjectTabs {
	ids: string[];
	chatRunning: boolean;
	conversationId?: string;
	open: (id: string) => void;
}

export const useProjectTabs = create<ProjectTabs>()(persist(
	(set, get) => ({
		ids: [],
		chatRunning: false,
		open: (id) => {
			if (!get().ids.includes(id)) set({ ids: [...get().ids, id] });
		},
	}),
	{
		name: "opencut-editor-project-tabs",
		partialize: (state) => ({ ids: state.ids }),
		storage: createJSONStorage(() => sessionStorage),
	},
));

// A user gesture can open a second editor before asynchronous project loading
// starts. The window that owns a running chat keeps its tools and abort signal.
export async function navigateProjectView({
	preserveRunner, destination, push,
}: {
	preserveRunner: boolean;
	destination: (separateView: boolean) => Promise<string>;
	push: (url: string) => void;
}) {
	if (window.clippingDesktop) {
		await window.clippingDesktop.open(await destination(true));
		return;
	}
	const view = preserveRunner ? window.open("about:blank", "_blank") : null;
	if (preserveRunner && !view) throw new Error("请允许打开新标签页后重试，当前制作仍在继续。");
	if (view) view.opener = null;
	try {
		const url = await destination(Boolean(view));
		if (view) view.location.replace(url);
		else push(url);
	} catch (error) {
		view?.close();
		throw error;
	}
}
