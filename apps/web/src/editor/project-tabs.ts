import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface ProjectTabs {
	ids: string[];
	chatRunning: boolean;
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
