import { Command, type CommandResult } from "@/commands/base-command";
import type { SceneTracks } from "@/timeline";
import { EditorCore } from "@/core";

export class TracksSnapshotCommand extends Command {
	constructor({
		before,
		after,
		skipRipple = false,
	}: {
		before: SceneTracks;
		after: SceneTracks;
		skipRipple?: boolean;
	}) {
		super();
		this.before = before;
		this.after = after;
		this.skipRipple = skipRipple;
	}

	private skipRipple: boolean;
	private before: SceneTracks;
	private after: SceneTracks;

	execute(): CommandResult | undefined {
		EditorCore.getInstance().timeline.updateTracks(this.after);
		return this.skipRipple ? { skipRipple: true } : undefined;
	}

	undo(): void {
		EditorCore.getInstance().timeline.updateTracks(this.before);
	}
}
