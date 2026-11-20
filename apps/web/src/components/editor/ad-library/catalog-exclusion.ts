import { toast } from "sonner";
import { Command } from "@/commands/base-command";
import { api } from "./client";

const pending = new Map<string, Promise<unknown>>();

export async function setCatalogExclusion({
	projectId,
	assetIds,
	excluded,
}: {
	projectId: string;
	assetIds: string[];
	excluded: boolean;
}) {
	const previous = pending.get(projectId);
	const write = (previous ?? Promise.resolve())
		.catch(() => {})
		.then(() =>
			api.command({
				projectId,
				name: "setProjectAssetsExcluded",
				input: {
					assetIds,
					excluded,
				},
			}),
		);
	pending.set(projectId, write);
	try {
		await write;
	} finally {
		if (pending.get(projectId) === write) pending.delete(projectId);
	}
}

/** The initial exclusion is saved before the editor commits local deletion. */
export class ExcludeCatalogAssetsCommand extends Command {
	private readonly projectId: string;
	private readonly assetIds: string[];
	constructor({
		projectId,
		assetIds,
	}: {
		projectId: string;
		assetIds: string[];
	}) {
		super();
		this.projectId = projectId;
		this.assetIds = assetIds;
	}

	execute() {
		return undefined;
	}

	undo() {
		this.update(false);
	}

	redo() {
		this.update(true);
		return undefined;
	}

	private update(excluded: boolean) {
		void setCatalogExclusion({
			projectId: this.projectId,
			assetIds: this.assetIds,
			excluded,
		})
			.then(() => window.dispatchEvent(new Event("opencut-ad-library-change")))
			.catch((error: unknown) => {
				toast.error(excluded ? "未能重新删除素材" : "未能撤销素材删除", {
					description: error instanceof Error ? error.message : String(error),
				});
			});
	}
}
