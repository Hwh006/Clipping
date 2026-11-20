import { useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogBody,
	DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "./client";
import { ProfileForm } from "./profile-form";
import { SkuOptions } from "./Footage";
import { Search } from "./Search";
import type { useMediaLibrary } from "./use-media-library";
import "./ad-library.css";

export type Preview = {
	path: string;
	kind: "video" | "image";
	title: string;
	from?: number;
	to?: number;
};
type Tool = "settings" | "search";
export function MediaDialogs({
	library,
	projectId,
	tool,
	closeTool,
	preview,
	setPreview,
	files,
	cancelImport,
	confirmImport,
}: {
	library: ReturnType<typeof useMediaLibrary>;
	projectId: string;
	tool: Tool | null;
	closeTool: () => void;
	preview: Preview | null;
	setPreview: (p: Preview | null) => void;
	files: File[];
	cancelImport: () => void;
	confirmImport: (sku: string) => void;
}) {
	const [sku, setSku] = useState("");
	const { products, profile, setProfile, command, run, busy, error } = library;
	return (
		<>
			<Dialog
				open={files.length > 0}
				onOpenChange={(open) => {
					if (!open) cancelImport();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>导入媒体</DialogTitle>
					</DialogHeader>
					<DialogBody>
						<p className="text-sm text-muted-foreground break-all">
							{files.length === 1
								? files[0].name
								: `已选择 ${files.length} 个文件`}
						</p>
						<label className="grid gap-2 text-sm">
							商品规格
							<select
								className="rounded-md border bg-background p-2"
								value={sku}
								onChange={(e) => setSku(e.target.value)}
							>
								<option value="">稍后绑定</option>
								<SkuOptions products={products} />
							</select>
						</label>
						<p className="text-xs text-muted-foreground">
							绑定商品规格后，视频和图片会自动进入解析队列。
						</p>
					</DialogBody>
					<DialogFooter>
						<Button variant="outline" onClick={cancelImport}>
							取消
						</Button>
						<Button
							onClick={() => {
								confirmImport(sku);
								setSku("");
							}}
						>
							{sku ? "导入并解析" : "导入媒体"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog
				open={!!tool}
				onOpenChange={(open) => {
					if (!open) closeTool();
				}}
			>
				<DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)]">
					<DialogHeader>
						<DialogTitle>
							{tool === "search" ? "查找片段" : "解析设置"}
						</DialogTitle>
					</DialogHeader>
					<div className="ad-library min-h-0 overflow-auto">
						{error && (
							<p role="alert" className="ad-error">
								{error}
							</p>
						)}
						{tool === "settings" && profile && (
							<ProfileForm
								profile={profile}
								command={command}
								run={run}
								busy={busy}
								onSaved={setProfile}
							/>
						)}
						{tool === "search" && (
							<Search
								{...library}
								projectId={projectId}
								view={(path, kind, title, from, to) =>
									setPreview({ path, kind, title, from, to })
								}
							/>
						)}
					</div>
				</DialogContent>
			</Dialog>
			<Dialog
				open={!!preview}
				onOpenChange={(open) => {
					if (!open) setPreview(null);
				}}
			>
				{preview && (
					<DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-3xl">
						<DialogHeader>
							<DialogTitle className="truncate pr-8">
								{preview.title}
							</DialogTitle>
						</DialogHeader>
						<DialogBody>
							{preview.kind === "image" ? (
								<img
									className="max-h-[65dvh] object-contain"
									src={api.mediaUrl(preview.path)}
									alt={preview.title}
								/>
							) : (
								<video
									key={preview.path + ":" + preview.from}
									className="max-h-[65dvh] w-full max-w-full"
									controls
									preload="metadata"
									src={api.mediaUrl(preview.path)}
									onLoadedMetadata={(e) => {
										if (preview.from != null)
											e.currentTarget.currentTime = preview.from;
									}}
									onPlay={(e) => {
										if (
											preview.from != null &&
											preview.to != null &&
											(e.currentTarget.currentTime < preview.from ||
												e.currentTarget.currentTime >= preview.to)
										)
											e.currentTarget.currentTime = preview.from;
									}}
									onTimeUpdate={(e) => {
										if (
											preview.to != null &&
											e.currentTarget.currentTime >= preview.to
										)
											e.currentTarget.pause();
									}}
								/>
							)}
						</DialogBody>
					</DialogContent>
				)}
			</Dialog>
		</>
	);
}
