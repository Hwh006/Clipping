interface SaveEditor {
	project: {
		getActiveOrNull: () => { metadata: { id: string } } | null;
		getIsLoading: () => boolean;
		getMigrationState: () => { isMigrating: boolean };
		saveCurrentProject: (options?: { throwOnError: boolean }) => Promise<void>;
	};
	scenes: { subscribe: (listener: () => void) => () => void };
	timeline: { subscribe: (listener: () => void) => () => void };
}

type SaveManagerOptions = {
	debounceMs?: number;
	requireSuccessfulSave?: boolean;
};

export class SaveManager {
	private debounceMs: number;
	private readonly requireSuccessfulSave: boolean;
	private isPaused = false;
	private inFlightSave: Promise<void> | null = null;
	private pendingProjectId: string | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private unsubscribeHandlers: Array<() => void> = [];

	constructor({
		editor,
		debounceMs = 800,
		requireSuccessfulSave = typeof window !== "undefined" && !!window.clippingDesktop?.storage,
	}: {
		editor: SaveEditor;
	} & SaveManagerOptions) {
		this.editor = editor;
		this.debounceMs = debounceMs;
		this.requireSuccessfulSave = requireSuccessfulSave;
	}

	private editor: SaveEditor;

	start(): void {
		if (this.unsubscribeHandlers.length > 0) return;

		this.unsubscribeHandlers = [
			this.editor.scenes.subscribe(() => {
				this.markDirty();
			}),
			this.editor.timeline.subscribe(() => {
				this.markDirty();
			}),
		];
	}

	stop(): void {
		for (const unsubscribe of this.unsubscribeHandlers) {
			unsubscribe();
		}
		this.unsubscribeHandlers = [];
		this.discardPending();
	}

	pause(): void {
		this.isPaused = true;
		this.clearTimer();
	}

	resume(): void {
		this.isPaused = false;
		this.queueSave();
	}

	discardPending(): void {
		this.pendingProjectId = null;
		this.clearTimer();
	}

	markDirty({ force = false }: { force?: boolean } = {}): void {
		const projectId = this.editor.project.getActiveOrNull()?.metadata.id;
		if (!projectId || (this.isPaused && !force)) return;
		this.pendingProjectId = projectId;
		this.queueSave();
	}

	async flush(): Promise<void> {
		const projectId = this.editor.project.getActiveOrNull()?.metadata.id;
		if (!projectId || !this.canSave(projectId)) return;
		this.pendingProjectId = projectId;
		this.clearTimer();

		// Wait for an in-flight snapshot and any newer edits before the caller closes the project.
		do {
			await this.saveNow();
		} while (this.pendingProjectId === projectId && this.canSave(projectId));
	}

	getIsDirty(): boolean {
		return this.pendingProjectId !== null || this.inFlightSave !== null;
	}

	private canSave(projectId: string): boolean {
		return (
			!this.isPaused &&
			this.editor.project.getActiveOrNull()?.metadata.id === projectId &&
			!this.editor.project.getIsLoading() &&
			!this.editor.project.getMigrationState().isMigrating
		);
	}

	private queueSave(): void {
		if (this.isPaused || this.inFlightSave || !this.pendingProjectId) return;
		this.clearTimer();
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			// ProjectManager reports desktop failures. The pending edit stays
			// dirty until a later edit or explicit flush retries the write.
			void this.saveNow().catch(() => {});
		}, this.debounceMs);
	}

	private async saveNow(): Promise<void> {
		if (this.inFlightSave) return this.inFlightSave;
		const projectId = this.editor.project.getActiveOrNull()?.metadata.id;
		if (!projectId || this.pendingProjectId !== projectId) {
			this.discardPending();
			return;
		}
		if (!this.canSave(projectId)) return;

		this.discardPending();
		const save = this.requireSuccessfulSave
			? this.editor.project.saveCurrentProject({ throwOnError: true })
			: this.editor.project.saveCurrentProject();
		this.inFlightSave = save;
		let failed = false;
		try {
			await save;
		} catch (error) {
			failed = true;
			if (this.requireSuccessfulSave && this.editor.project.getActiveOrNull()?.metadata.id === projectId)
				this.pendingProjectId = projectId;
			throw error;
		} finally {
			this.inFlightSave = null;
			if (!failed) this.queueSave();
		}
	}

	private clearTimer(): void {
		if (!this.saveTimer) return;
		clearTimeout(this.saveTimer);
		this.saveTimer = null;
	}
}
