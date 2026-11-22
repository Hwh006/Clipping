"use client";

import Image from "next/image";
import { useMemo, useRef, useState } from "react";
import { PanelView } from "@/components/editor/panels/assets/views/base-panel";
import { MediaDragOverlay } from "@/components/editor/panels/assets/drag-overlay";
import { DraggableItem } from "@/components/editor/panels/assets/draggable-item";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { DEFAULT_NEW_ELEMENT_DURATION } from "@/timeline/creation";
import { mediaTimeFromSeconds, type MediaTime } from "@/wasm";
import { useEditor } from "@/editor/use-editor";
import { useFileUpload } from "@/media/use-file-upload";
import { BatchCommand, RemoveMediaAssetCommand } from "@/commands";
import {
	ExcludeCatalogAssetsCommand,
	setCatalogExclusion,
} from "@/components/editor/ad-library/catalog-exclusion";
import { processMediaAssets } from "@/media/processing";
import { showMediaUploadToast } from "@/media/upload-toast";
import {
	SelectableItem,
	SelectableSurface,
	useSelection,
	useSelectionScope,
} from "@/selection";
import { buildElementFromMedia } from "@/timeline/element-utils";
import {
	type MediaSortKey,
	type MediaSortOrder,
	type MediaViewMode,
	useAssetsPanelStore,
} from "@/components/editor/panels/assets/assets-panel-store";
import { MASKABLE_ELEMENT_TYPES } from "@/timeline";
import type { MediaAsset } from "@/media/types";
import { cn } from "@/utils/ui";
import {
	CloudUploadIcon,
	GridViewIcon,
	LeftToRightListDashIcon,
	SortingOneNineIcon,
	Image02Icon,
	MusicNote03Icon,
	Video01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

import { Ellipsis, Film, Plus, Search as SearchIcon } from "lucide-react";
import { api } from "@/components/editor/ad-library/client";
import type { Preview } from "@/components/editor/ad-library/types";
import { MediaDialogs } from "@/components/editor/ad-library/media-dialogs";
import { useMediaLibrary } from "@/components/editor/ad-library/use-media-library";
import { MediaDetail } from "@/components/editor/ad-library/media-detail";
import {
	segmentsForCategory,
	statusText,
	type Asset,
	type UploadCategory,
} from "@/components/editor/ad-library/types";
import {
	ResizablePanelGroup,
	ResizablePanel,
	ResizableHandle,
} from "@/components/ui/resizable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const mediaCategories = ["全部", "操作演示", "产品展示"] as const;

type MediaEntry = {
	id: string;
	local?: MediaAsset;
	catalog?: Asset;
	name: string;
	type: string;
	duration: number;
	size: number;
};

function catalogSource(asset: Asset): MediaAsset["adSource"] {
	if (!asset.boundSkuId) return;
	const sourceUrl = api.mediaUrl(asset.mediaRef);
	return {
		sourceAssetId: asset.assetId,
		skuId: asset.boundSkuId,
		sourceName: asset.filename,
		sourceUrl,
		key: sourceUrl,
		offset: 0,
		tags: asset.tags,
	};
}

export function MediaView() {
	const editor = useEditor();
	const mediaFiles = useEditor((e) => e.media.getAssets());
	const projectId = useEditor((e) => e.project.getActive().metadata.id);
	const library = useMediaLibrary(projectId);
	const [filter, setFilter] = useState("");
	const [selected, select] = useState<string | null>(null);
	const [tool, setTool] = useState<"settings" | "search" | null>(null);
	const [preview, setPreview] = useState<Preview | null>(null);
	const uploadCategory = useRef<UploadCategory | undefined>(undefined);
	const [pendingFiles, setPendingFiles] = useState<File[]>([]);
	const [retryAddition, setRetryAddition] = useState<(() => void) | null>(null);
	const checkProject = () => {
		if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
			throw new Error("项目已切换，请在原项目重试。");
	};

	async function register({
		local,
		skuId,
		category,
	}: {
		local: MediaAsset;
		skuId?: string;
		category?: UploadCategory;
	}) {
		const result = await api.upload<Asset>({
			file: local.file,
			options: {
				skuId,
				uploadCategory: category,
			},
		});
		await editor.media.linkAdLibraryAsset({
			projectId,
			mediaId: local.id,
			adLibraryAssetId: result.assetId,
			adSource: catalogSource(result),
		});
	}
	async function addToProject(asset: Asset) {
		const file = await api.downloadMedia({
			ref: asset.mediaRef,
			name: asset.filename,
			size: asset.size,
		});
		const [processed] = await processMediaAssets({ files: [file] });
		if (!processed) throw new Error("无法导入此素材");
		checkProject();
		if (asset.mediaKind === "video" && !processed.duration)
			throw new Error("无法读取原片时长，请检查视频格式。");
		const local = await editor.media.addMediaAsset({
			projectId,
			asset: {
				...processed,
				adLibraryAssetId: asset.assetId,
				adSource: catalogSource(asset),
			},
		});
		if (!local) throw new Error("素材未能保存到当前项目");
		select(local.id);
		return local;
	}

	function addToTimeline({
		entry,
		startTime,
	}: {
		entry: MediaEntry;
		startTime: MediaTime;
	}) {
		const sceneId = editor.scenes.getActiveSceneOrNull()?.id;
		library.run(async () => {
			setRetryAddition(null);
			try {
				checkProject();
				const asset =
					entry.local ??
					(entry.catalog ? await addToProject(entry.catalog) : undefined);
				if (!asset) throw new Error("素材已移除，请刷新后重试。");
				if (entry.local && entry.catalog && !asset.adSource?.clipId) {
					const adSource = catalogSource(entry.catalog);
					if (adSource) {
						await editor.media.linkAdLibraryAsset({
							projectId,
							mediaId: asset.id,
							adLibraryAssetId: entry.catalog.assetId,
							adSource,
						});
					}
				}
				checkProject();
				if (editor.scenes.getActiveSceneOrNull()?.id !== sceneId)
					throw new Error("时间线已切换，请在目标场景重新添加。");
				const element = buildElementFromMedia({
					mediaId: asset.id,
					mediaType: asset.type,
					name: asset.name,
					duration:
						asset.duration != null
							? mediaTimeFromSeconds({ seconds: asset.duration })
							: DEFAULT_NEW_ELEMENT_DURATION,
					startTime,
				});
				editor.timeline.insertElement({ element, placement: { mode: "auto" } });
			} catch (error) {
				setRetryAddition(() => () => {
					if (editor.scenes.getActiveSceneOrNull()?.id !== sceneId) return;
					const current = editor.media
						.getAssets()
						.find(
							(asset) =>
								entry.catalog &&
								asset.adLibraryAssetId === entry.catalog.assetId &&
								!asset.adSource?.clipId,
						);
					addToTimeline({
						entry: { ...entry, local: entry.local ?? current },
						startTime,
					});
				});
				throw error;
			}
		});
	}

	const {
		mediaCategory,
		setMediaCategory,
		mediaViewMode,
		setMediaViewMode,
		highlightMediaId,
		clearHighlight,
		mediaSortBy,
		mediaSortOrder,
		setMediaSort,
	} = useAssetsPanelStore();

	const [isProcessing, setIsProcessing] = useState(false);
	const [progress, setProgress] = useState(0);

	const processFiles = async ({
		files,
		skuId,
		category,
	}: {
		files: File[];
		skuId?: string;
		category?: UploadCategory;
	}) => {
		if (!files || files.length === 0) return;

		setIsProcessing(true);
		setProgress(0);
		try {
			await showMediaUploadToast({
				filesCount: files.length,
				promise: async () => {
					const processedAssets = await processMediaAssets({
						files,
						onProgress: (progress: { progress: number }) =>
							setProgress(progress.progress),
					});
					const names: string[] = [];
					for (const asset of processedAssets) {
						checkProject();
						const local = await editor.media.addMediaAsset({
							projectId,
							asset,
						});
						if (!local) continue;
						names.push(asset.name);
						if (local.type === "audio") continue;
						setFilter("");
						select(local.id);
						try {
							await register({ local, skuId, category });
						} catch (cause) {
							toast.error(`「${local.name}」已保存，登记解析失败`, {
								description:
									cause instanceof Error ? cause.message : String(cause),
							});
						}
					}
					window.dispatchEvent(new Event("opencut-ad-library-change"));
					return { uploadedCount: names.length, assetNames: names };
				},
			});
		} catch (error) {
			console.error("Error processing files:", error);
		} finally {
			setIsProcessing(false);
			setProgress(0);
		}
	};

	const { isDragOver, dragProps, openFilePicker, fileInputProps } =
		useFileUpload({
			accept: "image/*,video/*,audio/*",
			multiple: true,
			onFilesSelected: (files) => {
				if (isProcessing) return;
				const skus = library.products
					.filter((p) => p.status === "active")
					.flatMap((p) => p.skus);
				const visual = files.some((f) => !f.type.startsWith("audio/"));
				if (visual && (skus.length > 1 || uploadCategory.current))
					setPendingFiles(files);
				else
					void processFiles({
						files,
						skuId: visual ? skus[0]?.skuId : undefined,
					});
			},
		});

	const handleSort = ({ key }: { key: MediaSortKey }) => {
		if (mediaSortBy === key) {
			setMediaSort({
				key,
				order: mediaSortOrder === "asc" ? "desc" : "asc",
			});
		} else {
			setMediaSort({ key, order: "asc" });
		}
	};

	const entries = useMemo(() => {
		const byId = new Map(library.assets.map((a) => [a.assetId, a]));
		const byUrl = new Map(
			library.assets.map((a) => [api.mediaUrl(a.mediaRef), a]),
		);
		const represented = new Set<string>();
		const result: MediaEntry[] = [];
		for (const local of mediaFiles) {
			// The timeline may keep a local copy of a published clip for playback.
			if (local.ephemeral || local.adSource?.clipId) continue;
			const catalog =
				byId.get(local.adLibraryAssetId ?? "") ??
				byUrl.get(local.adSource?.sourceUrl ?? "");
			if (catalog) represented.add(catalog.assetId);
			result.push({
				id: local.id,
				local,
				catalog,
				name: local.name,
				type: local.type,
				size: local.file.size,
				duration: local.duration ?? 0,
			});
		}
		for (const catalog of library.assets) {
			if (!represented.has(catalog.assetId))
				result.push({
					id: "library:" + catalog.assetId,
					catalog,
					name: catalog.filename,
					type: catalog.mediaKind,
					size: catalog.size,
					duration: catalog.durationSec ?? 0,
				});
		}
		return result.sort((a, b) => {
			const x = a[mediaSortBy],
				y = b[mediaSortBy];
			const order =
				typeof x === "number" && typeof y === "number"
					? x - y
					: String(x).localeCompare(String(y), "zh-CN");
			return mediaSortOrder === "asc" ? order : -order;
		});
	}, [mediaFiles, library.assets, mediaSortBy, mediaSortOrder]);
	const handleRemove = ({
		event,
		ids,
	}: {
		event: React.MouseEvent;
		ids: string[];
	}) => {
		event.stopPropagation();
		const selectedEntries = entries.filter((entry) => ids.includes(entry.id));
		const localIds = selectedEntries.flatMap((entry) =>
			entry.local ? [entry.local.id] : [],
		);
		const catalogIds = [
			...new Set(
				selectedEntries.flatMap(({ local, catalog }) => {
					const id = catalog?.assetId ?? local?.adLibraryAssetId;
					return id ? [id] : [];
				}),
			),
		];
		if (!catalogIds.length) {
			editor.media.removeMediaAssets({ projectId, ids: localIds });
			return;
		}

		void library.run(async () => {
			checkProject();
			await setCatalogExclusion({
				projectId,
				assetIds: catalogIds,
				excluded: true,
			});
			if (
				editor.project.getActiveOrNull()?.metadata.id !== projectId &&
				localIds.length
			) {
				await setCatalogExclusion({
					projectId,
					assetIds: catalogIds,
					excluded: false,
				});
				throw new Error("项目已切换，请在原项目重试。");
			}
			library.forgetAssets(catalogIds);
			setPreview(null);
			select((current) => (current && ids.includes(current) ? null : current));
			if (editor.project.getActiveOrNull()?.metadata.id !== projectId) return;
			const commands = [
				new ExcludeCatalogAssetsCommand({ projectId, assetIds: catalogIds }),
				...localIds
					.filter((id) =>
						editor.media.getAssets().some((asset) => asset.id === id),
					)
					.map(
						(assetId) => new RemoveMediaAssetCommand({ projectId, assetId }),
					),
			];
			editor.command.execute({ command: new BatchCommand(commands) });
		});
	};

	const highlighted = highlightMediaId
		? mediaFiles.find((file) => file.id === highlightMediaId)?.adSource
		: undefined;
	const revealId = highlighted?.clipId
		? entries.find(
				({ catalog, local }) =>
					(catalog && catalog.assetId === highlighted.sourceAssetId) ||
					local?.adSource?.sourceUrl === highlighted.sourceUrl,
			)?.id
		: highlightMediaId;
	const category = mediaCategory === "全部" ? undefined : mediaCategory;
	const visibleEntries = useMemo(() => {
		const query = filter.trim().toLocaleLowerCase();
		const owners = new Map(
			library.products.flatMap((p) =>
				p.skus.map((s) => [s.skuId, p.name + " " + s.name] as const),
			),
		);
		return entries.filter(({ id, name, catalog }) => {
			const segments =
				catalog && category
					? segmentsForCategory({ asset: catalog, category })
					: (catalog?.segments ?? []);
			if (
				category &&
				!segments.length &&
				(catalog?.segments.length || catalog?.uploadCategory !== category)
			)
				return false;
			if (!query || id === revealId) return true;
			const tags =
				category && catalog?.segments.length
					? []
					: [...(catalog?.tags ?? []), ...(catalog?.contentTypes ?? [])];
			return [
				name,
				owners.get(catalog?.boundSkuId ?? ""),
				...tags,
				...segments.flatMap((segment) => [
					segment.description,
					...segment.tags,
				]),
			].some((value) => value?.toLocaleLowerCase().includes(query));
		});
	}, [category, filter, entries, library.products, revealId]);
	const orderedMediaIds = useMemo(
		() => visibleEntries.map((item) => item.id),
		[visibleEntries],
	);
	const current = visibleEntries.find(
		(item) => item.id === selected && item.type !== "audio",
	);

	return (
		<>
			<input {...fileInputProps} />

			<MediaDialogs
				projectId={projectId}
				library={library}
				files={pendingFiles}
				cancelImport={() => {
					setPendingFiles([]);
					uploadCategory.current = undefined;
				}}
				confirmImport={(sku) => {
					void processFiles({
						files: pendingFiles,
						skuId: sku || undefined,
						category: uploadCategory.current,
					});
					uploadCategory.current = undefined;
					setPendingFiles([]);
				}}
				tool={tool}
				setTool={setTool}
				preview={preview}
				setPreview={setPreview}
			/>
			<ResizablePanelGroup direction="vertical">
				<ResizablePanel id="media-browser" order={1} minSize={25}>
					<PanelView
						title="媒体"
						actions={
							<MediaActions
								mediaViewMode={mediaViewMode}
								setMediaViewMode={setMediaViewMode}
								isProcessing={isProcessing}
								sortBy={mediaSortBy}
								sortOrder={mediaSortOrder}
								onSort={handleSort}
								setTool={setTool}
								onImport={(category) => {
									uploadCategory.current = category;
									openFilePicker();
								}}
							/>
						}
						className={cn(isDragOver && "bg-accent/30")}
						contentClassName="h-full"
						{...dragProps}
					>
						<Tabs
							value={mediaCategory}
							onValueChange={(value) => {
								const chosen = mediaCategories.find(
									(category) => category === value,
								);
								if (chosen) setMediaCategory(chosen);
							}}
						>
							<TabsList aria-label="素材分类" className="mb-2">
								{mediaCategories.map((value) => (
									<TabsTrigger key={value} value={value} className="text-xs">
										{value}
									</TabsTrigger>
								))}
							</TabsList>
							<TabsContent key={mediaCategory} value={mediaCategory}>
								{entries.length > 0 && (
									<label className="mb-2 flex h-7 items-center gap-1.5 rounded border bg-background px-2 text-muted-foreground">
										<SearchIcon className="size-3.5 shrink-0" />
										<input
											aria-label="筛选素材"
											placeholder="搜索素材、商品或标签"
											className="min-w-0 flex-1 text-xs text-foreground outline-none"
											value={filter}
											onChange={(e) => {
												setFilter(e.target.value);
												select(null);
											}}
										/>
									</label>
								)}
								{library.error && (
									<div
										role="alert"
										className="mb-2 flex items-center gap-2 text-xs text-destructive"
									>
										<span className="min-w-0 break-all">{library.error}</span>
										<Button
											variant="ghost"
											size="sm"
											onClick={retryAddition ?? library.reload}
										>
											重试
										</Button>
									</div>
								)}
								{isDragOver || entries.length === 0 ? (
									<MediaDragOverlay
										isVisible={true}
										isProcessing={isProcessing}
										progress={progress}
										onClick={openFilePicker}
									/>
								) : !visibleEntries.length ? (
									<p className="py-3 text-center text-xs text-muted-foreground">
										没有匹配的素材
									</p>
								) : (
									<SelectableSurface
										ariaLabel="素材"
										orderedIds={orderedMediaIds}
										revealId={revealId}
										onRevealComplete={clearHighlight}
									>
										<MediaScopeRegistrar />
										<MediaItemList
											items={visibleEntries}
											onAdd={(entry) =>
												addToTimeline({
													entry,
													startTime: editor.playback.getCurrentTime(),
												})
											}
											busy={library.busy}
											onSelect={select}
											mode={mediaViewMode}
											onRemove={handleRemove}
										/>
									</SelectableSurface>
								)}
							</TabsContent>
						</Tabs>
					</PanelView>
				</ResizablePanel>
				{current && (
					<>
						<ResizableHandle
							aria-label="调整素材详情高度"
							className="z-20 h-1 border-t hover:bg-accent"
						/>
						<ResizablePanel
							order={2}
							id="media-detail"
							defaultSize={25}
							minSize={15}
							maxSize={75}
						>
							<MediaDetail
								key={current.id + ":" + (current.catalog?.bindingRevision ?? 0)}
								local={current.local}
								asset={current.catalog}
								category={category}
								library={{ ...library, busy: isProcessing || library.busy }}
								close={() => select(null)}
								view={setPreview}
								register={register}
								addToProject={async (asset) => {
									await addToProject(asset);
								}}
								onConfig={() => setTool("settings")}
							/>
						</ResizablePanel>
					</>
				)}
			</ResizablePanelGroup>
		</>
	);
}

function MediaScopeRegistrar() {
	useSelectionScope();
	return null;
}

function MediaAssetDraggable({
	item,
	preview,
	variant,
	isRounded,
	onAdd,
	busy,
}: {
	item: MediaAsset;
	preview: React.ReactNode;
	variant: "card" | "compact";
	isRounded?: boolean;
	onAdd: () => void;
	busy: boolean;
}) {
	return (
		<DraggableItem
			name={item.name}
			preview={preview}
			dragData={{
				id: item.id,
				type: "media",
				mediaType: item.type,
				name: item.name,
				...(item.type !== "audio" && {
					targetElementTypes: [...MASKABLE_ELEMENT_TYPES],
				}),
			}}
			shouldShowPlusOnDrag={false}
			onAddToTimeline={onAdd}
			addButtonPlacement="top-right"
			addButtonDisabled={busy}
			containerClassName="w-full min-w-0"
			variant={variant}
			isRounded={isRounded}
		/>
	);
}

function MediaItemWithContextMenu({
	item,
	children,
	onRemove,
}: {
	item: MediaEntry;
	children: React.ReactNode;
	onRemove: ({
		event,
		ids,
	}: {
		event: React.MouseEvent;
		ids: string[];
	}) => void;
}) {
	const { isSelected, selectedIds } = useSelection();
	const idsToDelete = isSelected(item.id) ? selectedIds : [item.id];
	const deleteLabel =
		idsToDelete.length > 1 ? `删除 ${idsToDelete.length} 个素材` : "删除";

	return (
		<ContextMenu>
			<ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
			<ContextMenuContent>
				{item.local && <ContextMenuItem>导出片段</ContextMenuItem>}
				<ContextMenuItem
					variant="destructive"
					onClick={(event: React.MouseEvent<HTMLDivElement>) =>
						onRemove({ event, ids: idsToDelete })
					}
				>
					{deleteLabel}
				</ContextMenuItem>
			</ContextMenuContent>
		</ContextMenu>
	);
}

function MediaItemList({
	items,
	mode,
	onRemove,
	onSelect,
	onAdd,
	busy,
}: {
	busy: boolean;
	onAdd: (entry: MediaEntry) => void;
	items: MediaEntry[];
	mode: MediaViewMode;
	onSelect: (id: string) => void;
	onRemove: (args: { event: React.MouseEvent; ids: string[] }) => void;
}) {
	const grid = mode === "grid";
	return (
		<div
			className={
				grid
					? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,7rem),1fr))] content-start gap-2"
					: "flex flex-col gap-1"
			}
		>
			{items.map((entry) => {
				const { local, catalog } = entry;
				const card = (
					<SelectableItem
						key={entry.id}
						id={entry.id}
						aria-label={entry.name}
						className="min-w-0 rounded-sm"
						onClick={() => onSelect(entry.id)}
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") onSelect(entry.id);
						}}
					>
						{local ? (
							<MediaAssetDraggable
								item={local}
								preview={
									local.type === "video" && !local.thumbnailUrl && catalog ? (
										<CatalogThumbnail asset={catalog} />
									) : (
										<MediaPreview
											item={local}
											variant={grid ? "grid" : "compact"}
										/>
									)
								}
								variant={grid ? "card" : "compact"}
								isRounded
								onAdd={() => onAdd(entry)}
								busy={busy}
							/>
						) : (
							catalog && (
								<div
									className={
										grid
											? "group min-w-0"
											: "group flex h-10 items-center gap-2 px-1"
									}
								>
									<div
										className={cn(
											"relative overflow-hidden rounded-sm bg-muted",
											grid ? "aspect-video w-full" : "h-8 w-12 shrink-0",
										)}
									>
										<CatalogThumbnail asset={catalog} />
										<Button
											aria-label={`将${entry.name}添加到时间线`}
											size="icon"
											variant="background"
											className="absolute top-1 right-1 size-5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100"
											disabled={busy}
											onClick={(e) => {
												e.stopPropagation();
												onAdd(entry);
											}}
										>
											<Plus className="size-3" />
										</Button>
										{grid && (
											<MediaDurationBadge
												duration={catalog.durationSec ?? undefined}
											/>
										)}
									</div>
									<div className="min-w-0">
										<div
											className="truncate text-[11px] leading-5"
											title={entry.name}
										>
											{entry.name}
										</div>
										{!grid && (
											<div className="truncate text-[10px] text-muted-foreground">
												{statusText(catalog)}
											</div>
										)}
									</div>
								</div>
							)
						)}
					</SelectableItem>
				);
				return (
					<MediaItemWithContextMenu
						key={entry.id}
						item={entry}
						onRemove={onRemove}
					>
						{card}
					</MediaItemWithContextMenu>
				);
			})}
		</div>
	);
}

function CatalogThumbnail({ asset }: { asset: Asset }) {
	const [failed, setFailed] = useState(false);
	return failed ? (
		<div className="flex size-full items-center justify-center text-muted-foreground">
			<Film size={18} />
		</div>
	) : (
		<img
			className="size-full object-cover"
			alt=""
			loading="lazy"
			src={api.thumbnailUrl(asset.assetId)}
			onError={() => setFailed(true)}
		/>
	);
}

function formatDuration({ duration }: { duration: number }) {
	const min = Math.floor(duration / 60);
	const sec = Math.floor(duration % 60);
	return `${min}:${sec.toString().padStart(2, "0")}`;
}

function MediaDurationBadge({ duration }: { duration?: number }) {
	if (!duration) return null;

	return (
		<div className="absolute right-1 bottom-1 rounded bg-black/70 px-1 text-xs text-white">
			{formatDuration({ duration })}
		</div>
	);
}

function MediaDurationLabel({ duration }: { duration?: number }) {
	if (!duration) return null;

	return (
		<span className="text-xs opacity-70">{formatDuration({ duration })}</span>
	);
}

function MediaTypePlaceholder({
	icon,
	label,
	duration,
	variant,
}: {
	icon: IconSvgElement;
	label: string;
	duration?: number;
	variant: "muted" | "bordered";
}) {
	const iconClassName = cn("size-6", variant === "bordered" && "mb-1");

	return (
		<div
			className={cn(
				"text-muted-foreground flex size-full flex-col items-center justify-center rounded",
				variant === "muted" ? "bg-muted/30" : "border",
			)}
		>
			<HugeiconsIcon icon={icon} className={iconClassName} />
			<span className="text-xs">{label}</span>
			<MediaDurationLabel duration={duration} />
		</div>
	);
}

function MediaPreview({
	item,
	variant = "grid",
}: {
	item: MediaAsset;
	variant?: "grid" | "compact";
}) {
	const shouldShowDurationBadge = variant === "grid";

	if (item.type === "image") {
		return (
			<div className="relative flex size-full items-center justify-center bg-muted">
				<Image
					src={item.url ?? ""}
					alt={item.name}
					fill
					sizes="100vw"
					className="object-cover"
					loading="lazy"
					unoptimized
				/>
			</div>
		);
	}

	if (item.type === "video") {
		if (item.thumbnailUrl) {
			return (
				<div className="relative size-full">
					<Image
						src={item.thumbnailUrl}
						alt={item.name}
						fill
						sizes="100vw"
						className="rounded object-cover"
						loading="lazy"
						unoptimized
					/>
					{shouldShowDurationBadge ? (
						<MediaDurationBadge duration={item.duration} />
					) : null}
				</div>
			);
		}

		return (
			<MediaTypePlaceholder
				icon={Video01Icon}
				label="视频"
				duration={item.duration}
				variant="muted"
			/>
		);
	}

	if (item.type === "audio") {
		return (
			<MediaTypePlaceholder
				icon={MusicNote03Icon}
				label="音频"
				duration={item.duration}
				variant="bordered"
			/>
		);
	}

	return (
		<MediaTypePlaceholder icon={Image02Icon} label="未知" variant="muted" />
	);
}

function MediaActions({
	mediaViewMode,
	setMediaViewMode,
	isProcessing,
	sortBy,
	sortOrder,
	onSort,
	onImport,
	setTool,
}: {
	setTool: (tool: "search" | "settings") => void;
	mediaViewMode: MediaViewMode;
	setMediaViewMode: (mode: MediaViewMode) => void;
	isProcessing: boolean;
	sortBy: MediaSortKey;
	sortOrder: MediaSortOrder;
	onSort: ({ key }: { key: MediaSortKey }) => void;
	onImport: (category?: UploadCategory) => void;
}) {
	return (
		<div className="flex items-center gap-0.5">
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button size="icon" variant="ghost" aria-label="更多媒体操作">
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem onSelect={() => onImport("操作演示")}>
						上传操作演示
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onImport("产品展示")}>
						上传产品展示
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setTool("search")}>
						查找片段
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setTool("settings")}>
						解析设置
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<TooltipProvider>
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							size="icon"
							variant="ghost"
							aria-label={
								mediaViewMode === "grid" ? "切换为列表视图" : "切换为网格视图"
							}
							onClick={() =>
								setMediaViewMode(mediaViewMode === "grid" ? "list" : "grid")
							}
							disabled={isProcessing}
							className="items-center justify-center"
						>
							{mediaViewMode === "grid" ? (
								<HugeiconsIcon icon={LeftToRightListDashIcon} />
							) : (
								<HugeiconsIcon icon={GridViewIcon} />
							)}
						</Button>
					</TooltipTrigger>
					<TooltipContent>
						<p>
							{mediaViewMode === "grid" ? "切换为列表视图" : "切换为网格视图"}
						</p>
					</TooltipContent>
				</Tooltip>
				<Tooltip>
					<DropdownMenu>
						<TooltipTrigger asChild>
							<DropdownMenuTrigger asChild>
								<Button
									size="icon"
									variant="ghost"
									aria-label="排序方式"
									disabled={isProcessing}
									className="items-center justify-center"
								>
									<HugeiconsIcon icon={SortingOneNineIcon} />
								</Button>
							</DropdownMenuTrigger>
						</TooltipTrigger>
						<DropdownMenuContent align="end">
							<SortMenuItem
								label="名称"
								sortKey="name"
								currentSortBy={sortBy}
								currentSortOrder={sortOrder}
								onSort={onSort}
							/>
							<SortMenuItem
								label="类型"
								sortKey="type"
								currentSortBy={sortBy}
								currentSortOrder={sortOrder}
								onSort={onSort}
							/>
							<SortMenuItem
								label="时长"
								sortKey="duration"
								currentSortBy={sortBy}
								currentSortOrder={sortOrder}
								onSort={onSort}
							/>
							<SortMenuItem
								label="文件大小"
								sortKey="size"
								currentSortBy={sortBy}
								currentSortOrder={sortOrder}
								onSort={onSort}
							/>
						</DropdownMenuContent>
					</DropdownMenu>
					<TooltipContent>
						<p>
							排序方式：
							{
								{
									name: "名称",
									duration: "时长",
									size: "文件大小",
									type: "类型",
								}[sortBy]
							}
							（{sortOrder === "asc" ? "升序" : "降序"}）
						</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
			<Button
				variant="outline"
				onClick={() => onImport()}
				disabled={isProcessing}
				size="sm"
				className="items-center justify-center gap-1.5"
			>
				<HugeiconsIcon icon={CloudUploadIcon} />
				导入
			</Button>
		</div>
	);
}

function SortMenuItem({
	label,
	sortKey,
	currentSortBy,
	currentSortOrder,
	onSort,
}: {
	label: string;
	sortKey: MediaSortKey;
	currentSortBy: MediaSortKey;
	currentSortOrder: MediaSortOrder;
	onSort: ({ key }: { key: MediaSortKey }) => void;
}) {
	const isActive = currentSortBy === sortKey;
	const arrow = isActive ? (currentSortOrder === "asc" ? "↑" : "↓") : "";

	return (
		<DropdownMenuItem onClick={() => onSort({ key: sortKey })}>
			{label} {arrow}
		</DropdownMenuItem>
	);
}
